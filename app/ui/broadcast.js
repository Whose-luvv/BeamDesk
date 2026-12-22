// Encode once, send to everyone.
//
// Encoding a screen is by far the most expensive step, so viewers of the same
// display at the same quality share one encoder. It runs in a "studio" peer
// connection that never sends anything; its encoded frames are handed to each
// viewer's own connection, which still does its own encryption, retransmission
// and bandwidth estimation. A viewer whose connection falls behind is sent
// fewer frames, and if that is not enough moves to a second, lower-bitrate
// encoding, so that it never slows down the others.
import { captures } from './capture.js';
import { Serial } from './shared/rtc.js';

// Only "speed" may shrink the picture; the others always keep every pixel.
export const QUALITY = {
  speed: { maxBitrate: 12e6, maxHeight: 900, hint: 'motion' },
  balanced: { maxBitrate: 30e6, maxHeight: Infinity, hint: 'motion' },
  sharp: { maxBitrate: 60e6, maxHeight: Infinity, hint: 'detail' },
};
const CONTROL_MS = 500;
const MIN_BITRATE = 200e3;
// Above these compression levels (the codec's own scale) the encoder is short
// of bits: text has visibly gone soft.
const STARVED_QP = { VP8: 40, H264: 30, VP9: 120, AV1: 120 };

const studios = new Map(); // key -> Promise<Studio>
let carrier = null;

/** A viewer's connection needs some video track to stay active. This tiny one
 *  is never shown; its encoder also tells us when a viewer lost the picture. */
function carrierTrack() {
  if (!carrier) {
    const track = new MediaStreamTrackGenerator({ kind: 'video' });
    const writer = track.writable.getWriter();
    const pixels = new Uint8Array(32 * 32 * 4);
    setInterval(() => {
      const f = new VideoFrame(pixels, { format: 'BGRX', codedWidth: 32, codedHeight: 32, timestamp: Math.round(performance.now() * 1000) });
      writer.write(f).catch(() => f.close());
    }, 100);
    carrier = track;
  }
  return carrier.clone();
}

let hardware = null;
/** H.264 where the graphics chip encodes it, else VP8, the fastest in software. */
async function bestCodec() {
  hardware ??= navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', video: { contentType: 'video/H264;level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e034', width: 1920, height: 1080, bitrate: 8e6, framerate: 60 } })
    .then((i) => i.supported && i.powerEfficient, () => false);
  return (await hardware) ? 'H264' : 'VP8';
}

/** Finds the bitrate a viewer's connection can carry.
 *
 *  WebRTC's own estimate takes every hiccup of a busy computer for a full
 *  line and then needs a minute to recover. This one needs evidence: replies
 *  coming back later than usual, lost packets, or a growing send queue.
 *
 *  It only raises the rate that is being used, or one the encoder is short of:
 *  a starved encoder skips frames and so never uses the rate it has, which
 *  would otherwise keep it starved. */
export class Capacity {
  constructor(start = 10e6, max = 60e6) { this.rate = start; this.max = max; this.base = Infinity; this.rtts = []; this.hold = 0; this.cooldown = 0; this.ceiling = Infinity; }
  addRtt(ms) { if (ms >= 0) this.rtts.push(ms); }
  /** Twice a second: what was really sent (bit/s), share lost, ms queued, and
   *  whether the encoder is short of bits. */
  update({ sent, loss, queued, starved = false }) {
    const rtt = this.rtts.length ? Math.min(...this.rtts) : null; // the smallest of a few ignores jitter
    this.rtts = [];
    if (rtt !== null) this.base = Math.min(this.base + 0.2, rtt); // slowly accept a longer path
    const late = rtt === null ? 0 : rtt - this.base;
    if (late > 45 || loss > 0.08 || queued > 100) {
      // One cut a second: the last one needs a moment to show its effect.
      if (this.cooldown > 0) this.cooldown--;
      else { this.cooldown = 1; this.ceiling = this.rate; this.rate = Math.max(150e3, Math.min(this.rate, Math.max(sent, this.rate * 0.4)) * 0.75); }
      this.hold = 4;
    } else if (this.hold > 0) { this.hold--; this.cooldown = 0; }
    else if (late < 15 && loss < 0.02 && queued < 25) {
      // Only a rate that is being used, or needed, is worth raising. A need
      // alone stops short of the rate that last overfilled the line, which
      // itself is tried again slowly: lines get faster too.
      this.ceiling *= 1.01;
      if (sent > this.rate * 0.5) this.rate = Math.min(this.max, this.rate * 1.15);
      else if (starved) this.rate = Math.max(this.rate, Math.min(this.max, this.rate * 1.15, this.ceiling * 0.85));
    }
    return this.rate;
  }
}

class Studio {
  constructor(key, displayId, quality, codec) {
    Object.assign(this, { key, displayId, q: QUALITY[quality], codec, viewers: new Set(), serial: new Serial(), bitrate: 0, keyAt: 0 });
  }
  async open() {
    const a = this.a = new RTCPeerConnection({ encodedInsertableStreams: true });
    const b = this.b = new RTCPeerConnection();
    a.onicecandidate = (e) => { if (e.candidate) b.addIceCandidate(e.candidate).catch(() => {}); };
    b.onicecandidate = (e) => { if (e.candidate) a.addIceCandidate(e.candidate).catch(() => {}); };
    const t = a.addTransceiver('video', { direction: 'sendonly', sendEncodings: [{ maxBitrate: this.q.maxBitrate, maxFramerate: 60, scalabilityMode: 'L1T3' }] });
    t.setCodecPreferences(RTCRtpSender.getCapabilities('video').codecs.filter((c) => c.mimeType.toLowerCase() === `video/${this.codec.toLowerCase()}`));
    this.sender = t.sender;
    const { readable } = t.sender.createEncodedStreams(); // its writable stays unused: nothing is sent
    this.distribute(readable.getReader());
    await this.capture();
    await a.setLocalDescription();
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription();
    // Without traffic the estimate stays where it starts: at our maximum.
    const start = `x-google-start-bitrate=${this.q.maxBitrate / 1000}`;
    const pts = [...b.localDescription.sdp.matchAll(/^a=rtpmap:(\d+) (VP8|VP9|AV1|H264)\//gm)].map((m) => m[1]);
    let { sdp } = b.localDescription;
    for (const pt of pts) {
      const fmtp = new RegExp(`^(a=fmtp:${pt} [^\\r\\n]*)`, 'm');
      sdp = fmtp.test(sdp) ? sdp.replace(fmtp, `$1;${start}`) : sdp.replace(new RegExp(`^(a=rtpmap:${pt} [^\\r\\n]*)`, 'm'), `$1\r\na=fmtp:${pt} ${start}`);
    }
    await a.setRemoteDescription({ type: 'answer', sdp });
    await this.tune(Math.min(10e6, this.q.maxBitrate));
    this.timer = setInterval(() => this.control().catch(() => {}), CONTROL_MS);
    return this;
  }
  async capture() {
    const next = await captures.acquire(this.displayId, () => {
      if (this.source !== next || this.closed) return;
      setTimeout(() => this.recapture(), 300); // the display changed or the capture died
    });
    if (this.closed) { next.release(); return; }
    next.track.contentHint = this.q.hint;
    await this.sender.replaceTrack(next.track);
    this.source?.release();
    this.source = next;
  }
  async recapture() {
    if (this.closed) return;
    try { await this.capture(); await this.tune(this.bitrate, true); this.requestKey(); } catch (e) { console.error('Capture failed, trying again:', e.message); setTimeout(() => this.recapture(), 2000); }
  }
  tune(bitrate, force) {
    return this.serial.run(async () => {
      if (this.closed || (!force && Math.abs(bitrate - this.bitrate) < this.bitrate * 0.08)) return;
      this.bitrate = bitrate;
      const p = this.sender.getParameters();
      if (!p.encodings?.length) return;
      p.degradationPreference = 'maintain-resolution';
      const height = captures.height(this.displayId);
      Object.assign(p.encodings[0], { maxBitrate: Math.round(bitrate), maxFramerate: 60, scaleResolutionDownBy: height ? Math.max(1, height / this.q.maxHeight) : 1 });
      await this.sender.setParameters(p);
    });
  }
  /** One key frame serves everybody who asks at about the same time. */
  requestKey() {
    if (this.keyTimer || this.closed) return;
    this.keyTimer = setTimeout(() => {
      this.keyTimer = null; this.keyAt = performance.now();
      this.serial.run(() => this.sender.setParameters(this.sender.getParameters(), { encodingOptions: [{ keyFrame: true }] })).catch((e) => console.error('Key frame request failed:', e.message));
    }, Math.max(0, 400 - (performance.now() - this.keyAt)));
  }
  async distribute(reader) {
    for (;;) {
      const { value: frame, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      const layer = frame.getMetadata().temporalIndex || 0;
      for (const v of this.viewers) v.deliver(frame, layer);
    }
  }
  /** Is the encoder short of bits? Heavy compression or skipped frames say so. */
  async gauge() {
    const stats = await this.sender.getStats();
    let out; stats.forEach((s) => { if (s.type === 'outbound-rtp') out = s; });
    if (!out) return;
    const offered = stats.get(out.mediaSourceId)?.frames ?? 0;
    const p = this.prev; this.prev = { out, offered };
    if (!p) return;
    const encoded = out.framesEncoded - p.out.framesEncoded; const shown = offered - p.offered;
    const qp = encoded ? (out.qpSum - p.out.qpSum) / encoded : 0;
    this.starved = shown >= 8 && (qp > STARVED_QP[this.codec] || encoded < shown * 0.6);
  }
  /** Fits the bitrate to the viewers' connections twice a second. The encoder
   *  spends only what a frame needs, so a still screen costs little anyway; a
   *  lower ceiling only blurred the first seconds of every scroll. */
  async control() {
    const list = [...this.viewers];
    await this.gauge();
    await Promise.all(list.map((v) => v.measure()));
    const known = list.filter((v) => v.estimate);
    if (!known.length) return;
    const best = Math.max(...known.map((v) => v.estimate));
    const slow = this.key.endsWith('|slow');
    // Far behind the fastest viewer for 2 s: continue in the low-bitrate studio.
    for (const v of known) {
      v.behind = !slow && v.estimate < best * 0.4 && v.estimate < 5e6 ? (v.behind || 0) + 1 : 0;
      if (v.behind >= 4) { v.behind = 0; v.onlane(true); }
      v.recovered = slow && v.estimate > 6e6 ? (v.recovered || 0) + 1 : 0;
      if (v.recovered >= 20) { v.recovered = 0; v.onlane(false); }
    }
    const fit = known.filter((v) => !v.behind);
    if (fit.length) await this.tune(Math.max(MIN_BITRATE, Math.min(this.q.maxBitrate, ...fit.map((v) => v.estimate))));
  }
  close() {
    this.closed = true;
    clearInterval(this.timer); clearTimeout(this.keyTimer);
    this.source?.release();
    this.a?.close(); this.b?.close();
  }
}

/** One viewer's end of a studio. */
export class Feed {
  /** onlane(slow) is called when the viewer should change to the other bitrate. */
  constructor(pc, sender) {
    this.pc = pc; this.sender = sender; this.needKey = true; this.maxLayer = 2; this.calm = 0; this.patience = 6; this.slow = false; this.moves = new Serial(); this.capacity = new Capacity();
    const { readable, writable } = sender.createEncodedStreams();
    this.writer = writable.getWriter();
    sender.replaceTrack(carrierTrack()).catch((e) => console.error(e));
    this.drain(readable.getReader());
    this.onlane = (slow) => { this.slow = slow; this.watch(this.displayId, this.quality, this.codec).catch((e) => console.error(e)); };
  }
  async drain(reader) {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      // The browser makes a key frame when the viewer reports a broken picture.
      if (value.type === 'key' && this.studio) { this.needKey = true; this.studio.requestKey(); }
    }
  }
  /** Prepares the connection; the bitrate limit applies to the estimate too. */
  async configure() {
    const p = this.sender.getParameters();
    if (!p.encodings?.length) return;
    Object.assign(p.encodings[0], { maxBitrate: 60e6, priority: 'high', networkPriority: 'high' });
    await this.sender.setParameters(p);
  }
  watch(displayId, quality, codec) {
    Object.assign(this, { displayId, quality, codec });
    return this.moves.run(async () => {
      if (this.closed) return;
      let name = codec === 'auto' ? await bestCodec() : codec;
      const offered = this.sender.getParameters().codecs;
      const find = (n) => offered.find((c) => c.mimeType.toLowerCase() === `video/${n.toLowerCase()}`);
      if (!find(name)) name = ['VP8', 'H264', 'VP9', 'AV1'].find(find);
      if (!name) throw new Error('The viewer supports none of our video formats');
      this.payloadType = find(name).payloadType;
      const key = [displayId, quality, name, this.slow ? 'slow' : 'main'].join('|');
      if (this.studio?.key === key) return;
      if (!studios.has(key)) {
        const s = new Studio(key, displayId, quality, name);
        const opening = s.open().catch((e) => { s.close(); studios.delete(key); throw e; });
        opening.catch(() => {});
        studios.set(key, opening);
      }
      const studio = await studios.get(key);
      const old = this.studio;
      if (this.closed) { if (!studio.viewers.size) { studio.close(); studios.delete(key); } return; }
      this.needKey = true; this.studio = studio; this.maxLayer = 2;
      studio.viewers.add(this); studio.requestKey();
      this.leave(old);
    });
  }
  leave(studio) {
    if (!studio) return;
    studio.viewers.delete(this);
    if (!studio.viewers.size) { studio.close(); studios.delete(studio.key); }
  }
  deliver(frame, layer) {
    if (this.needKey) { if (frame.type !== 'key') return; this.needKey = false; }
    if (layer > this.maxLayer) return;
    const metadata = frame.getMetadata();
    const copy = metadata.payloadType === this.payloadType ? new RTCEncodedVideoFrame(frame) : new RTCEncodedVideoFrame(frame, { metadata: { ...metadata, payloadType: this.payloadType } });
    this.writer.write(copy).catch(() => {});
  }
  async measure() {
    let out; let remote;
    (await this.pc.getStats()).forEach((s) => {
      if (s.type === 'outbound-rtp' && s.kind === 'video') out = s;
      if (s.type === 'remote-inbound-rtp' && s.kind === 'video') remote = s;
    });
    if (!out) return;
    const lost = remote?.packetsLost || 0;
    const p = this.prev; this.prev = { out, lost };
    const packets = p ? out.packetsSent - p.out.packetsSent : 0;
    if (packets < 5) return;
    const queued = ((out.totalPacketSendDelay - p.out.totalPacketSendDelay) / packets) * 1000;
    const sent = ((out.bytesSent - p.out.bytesSent) * 8000) / (out.timestamp - p.out.timestamp);
    this.estimate = this.capacity.update({ sent, queued, loss: Math.max(0, lost - p.lost) / packets, starved: !!this.studio?.starved });
    // Frames that wait here arrive late: send fewer until the queue is gone.
    if (queued > 60 && this.maxLayer > 0) { this.maxLayer--; this.calm = 0; this.patience = Math.min(16, this.patience * 2); }
    else if (queued < 15 && this.maxLayer < 2 && ++this.calm >= this.patience) { this.maxLayer++; this.calm = 0; }
    else if (queued < 15 && this.maxLayer === 2) this.patience = Math.max(6, this.patience - 0.1);
  }
  close() { this.closed = true; this.leave(this.studio); this.studio = null; this.sender.track?.stop(); }
}
