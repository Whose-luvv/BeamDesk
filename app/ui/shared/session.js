// The viewing side of a connection, without any user interface.
// Events: state {state, text}, need-password {wrong, locked}, need-code {wrong, locked}, welcome, message, files-request,
// source (the picture now comes from somewhere else: use videoStream and audioStream again)
import { Signaling } from './signaling.js';
import { deriveKey, fingerprints, proof, randomHex, sameProof } from './auth.js';
import { ClipboardAssembler, Serial, connectionPath, sendClipboard } from './rtc.js';
import { FileLink } from './transfer.js';
import { RelayLink } from './relay.js';

const ERRORS = {
  offline: 'That ID is not online. Check the ID, and that the computer is switched on, logged in and online. An ID from a browser tab changes every 10 minutes and ends when the tab is closed.',
  'rate-limited': 'Too many attempts. Wait a minute and try again.',
  'no-session': 'The session has expired.',
};
const GIVE_UP_AFTER = 45_000;

export class ViewerSession extends EventTarget {
  constructor({ server, id, name }) {
    super();
    Object.assign(this, { id, name, seq: 0, rtt: null, authed: false, closed: false });
    // A computer with a mouse may pass the picture on to other viewers of a screen
    // shared from a browser; a phone only watches.
    this.relay = typeof matchMedia === 'function' && !matchMedia('(pointer: coarse)').matches;
    this.up = null; this.gives = new Map(); this.depth = 0; this.held = [];
    this.serial = new Serial(); this.clips = new ClipboardAssembler(); this.early = [];
    this.state('connecting', 'Contacting the server…');
    let failures = 0;
    this.sig = new Signaling(server)
      .on('up', () => { failures = 0; this.sig.send(this.sid ? { t: 'resume', sid: this.sid, key: this.resumeKey } : { t: 'connect', to: id }); })
      .on('down', () => { if (!this.sid && ++failures >= 3) this.fail('The server cannot be reached. Check the server address.'); })
      .on('session', (m) => { this.sid = m.sid; this.resumeKey = m.key; this.start(m.ice).catch((e) => this.fail(e.message)); })
      .on('resumed', () => { if (this.lostAt) this.restartIce(); })
      .on('signal', (m) => this.onSignal(m.data))
      // These come through the server, the welcome straight from the host: they may
      // arrive first, and wait for it.
      .on('link', (m) => this.later(() => this.onLink(m)))
      .on('lsignal', (m) => this.later(() => (this.up?.lid === m.lid ? this.up : this.gives.get(m.lid))?.onSignal(m.data)))
      .on('unlinked', (m) => this.later(() => { if (this.up?.lid === m.lid) { this.up.close(); this.up = null; } else this.gives.get(m.lid)?.close(); }))
      .on('ended', (m) => {
        if (m.reason === 'full') return this.fail(`This computer already has ${m.max || 'as many'} people connected${m.max ? '' : ' as it allows'}. Try again when someone leaves.`);
        if (m.reason === 'closed' || !this.connected) this.fail(this.authed ? 'The other side ended the session.' : 'The other side closed the connection.'); })
      .on('error', (m) => { if (!this.connected) this.fail(ERRORS[m.code] || `Server error: ${m.code}`); });
  }
  get connected() { return this.pc?.connectionState === 'connected'; }
  later(fn) { if (this.authed) fn(); else if (this.held.length < 200) this.held.push(fn); }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, fn) { this.addEventListener(type, (e) => fn(e.detail)); return this; }
  state(state, text) { this.current = state; this.emit('state', { state, text }); }
  signal(data) { this.sig.send({ t: 'signal', sid: this.sid, data }); }
  send(m) { if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m)); }

  async start(iceServers) {
    this.state('connecting', 'Connecting to the device…');
    const pc = this.pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle', ...(this.relayOnly ? { iceTransportPolicy: 'relay' } : {}) });
    this.control = pc.createDataChannel('control', { ordered: true, priority: 'high' });
    this.moves = pc.createDataChannel('move', { ordered: false, maxRetransmits: 0, priority: 'high' });
    this.files = new FileLink(pc.createDataChannel('files', { ordered: true, priority: 'very-low' }), { firstId: 1, onRequest: (m) => this.emit('files', m) });
    const video = pc.addTransceiver('video', { direction: 'recvonly' });
    const audio = pc.addTransceiver('audio', { direction: 'recvonly' });
    this.videoReceiver = this.hostReceiver = video.receiver;
    this.hostTracks = { video: video.receiver.track, audio: audio.receiver.track };
    // Separate streams: otherwise video would be held back to match the sound.
    this.useSource(this.hostTracks, video.receiver, false);
    try { video.receiver.jitterBufferTarget = 0; } catch { /* older browser */ }
    try { video.receiver.playoutDelayHint = 0; } catch { /* not Chromium */ }

    this.control.onmessage = (e) => this.onMessage(JSON.parse(e.data));
    this.control.onclose = () => { if (!this.closed) this.fail('The connection was closed.'); };
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ cand: e.candidate }); };
    pc.onconnectionstatechange = () => this.onConnection();
    await pc.setLocalDescription(await pc.createOffer());
    this.signal({ sdp: pc.localDescription.sdp });
    this.deadline = setTimeout(() => this.fail('No network path to the device was found. The server may need a TURN relay for this network.'), 30_000);
  }

  onSignal(data) {
    this.serial.run(async () => {
      if (data.sdp) {
        if (this.pc.signalingState !== 'have-local-offer') return;
        await this.pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
        for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
      } else if (data.cand) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(data.cand).catch(() => {});
        else this.early.push(data.cand);
      }
    }).catch((e) => this.fail(`Could not set up the connection: ${e.message}`));
  }

  onConnection() {
    const s = this.pc.connectionState;
    if (s === 'connected') {
      clearTimeout(this.deadline); clearInterval(this.restarter);
      if (this.lostAt) { this.lostAt = null; this.state('connected'); }
    } else if ((s === 'disconnected' || s === 'failed') && !this.lostAt && !this.closed && this.control.readyState === 'open') {
      this.lostAt = Date.now();
      this.state('reconnecting', 'Connection lost. Reconnecting…');
      this.restarter = setInterval(() => {
        if (Date.now() - this.lostAt > GIVE_UP_AFTER) return this.fail('The connection was lost.');
        if (this.sig.ready) this.restartIce(); else this.sig.kick();
      }, 3000);
    }
  }
  /** Finds a new network path, e.g. after switching from Wi-Fi to cable. */
  restartIce() {
    return this.serial.run(async () => {
      if (this.connected || this.closed) return;
      await this.pc.setLocalDescription(await this.pc.createOffer({ iceRestart: true }));
      this.signal({ sdp: this.pc.localDescription.sdp });
    }).catch((e) => console.error('ICE restart failed:', e));
  }

  onMessage(m) {
    switch (m.t) {
      case 'hello':
        if (m.v !== 1) return this.fail('The other side runs an incompatible version.');
        this.salt = m.salt; this.nonceH = m.nonce;
        this.emit('need-password', { wrong: false, locked: m.locked }); break;
      case 'auth-fail': this.nonceH = m.nonce; this.emit('need-password', { wrong: !m.locked, locked: m.locked }); break;
      // Two-factor authentication: the password was right, now a code.
      case 'need-code': this.emit('need-code', { wrong: false, locked: 0 }); break;
      case 'code-fail': this.emit('need-code', { wrong: !m.locked, used: m.why === 'used', locked: m.locked || 0 }); break;
      case 'waiting': this.state('waiting', 'Waiting for the other side to accept…'); break;
      case 'welcome':
        if (!this.ctx || !sameProof(proof(this.keyBytes, 'host', this.ctx), m.proof)) return this.fail('The other side could not prove its identity. Disconnected for your safety.');
        this.authed = true;
        this.pinger = setInterval(() => this.send({ t: 'ping', ts: performance.now(), rtt: this.rtt ?? -1 }), 250);
        this.state('connected'); this.emit('welcome', m);
        for (const fn of this.held.splice(0)) fn();
        break;
      case 'bye': this.fail(m.reason || 'The other side ended the session.'); break;
      case 'feed': // where the picture comes from: the sharing computer itself, or another viewer
        if (!this.authed) return;
        this.depth = Number(m.depth) || 0;
        if (m.from === 'host') { this.up?.close(); this.up = null; this.useSource(this.hostTracks, this.hostReceiver); }
        break;
      default:
        if (!this.authed) return;
        if (m.t === 'pong') { this.rtt = performance.now() - m.ts; this.files.pacer.sample(this.rtt); return; }
        if (m.t === 'clip') { const text = this.clips.add(m); if (text) this.emit('clipboard', text); return; }
        this.emit('message', m);
    }
  }
  async login(password) {
    this.state('connecting', 'Checking the password…');
    const nonceH = this.nonceH;
    this.keyBytes = await deriveKey(password, this.salt);
    this.ctx = { nonceH, nonceV: randomHex(16), fpH: fingerprints(this.pc.remoteDescription.sdp), fpV: fingerprints(this.pc.localDescription.sdp) };
    this.send({ t: 'auth', nonce: this.ctx.nonceV, proof: proof(this.keyBytes, 'viewer', this.ctx), name: this.name, links: true, relay: this.relay });
  }

  sendCode(code) {
    this.state('connecting', 'Checking the code…');
    this.send({ t: 'code', code: String(code).replace(/\s/g, '').slice(0, 20) });
  }

  // --- passing the picture on (screens shared from a browser) ---
  useSource(tracks, receiver, announce = true) {
    this.tracks = tracks; this.videoReceiver = receiver; this.prev = null;
    this.videoStream = new MediaStream([tracks.video]);
    this.audioStream = new MediaStream([tracks.audio]);
    for (const l of this.gives.values()) l.replace(tracks);
    if (announce) this.emit('source');
  }
  onLink(m) {
    if (this.closed || typeof m.lid !== 'string') return;
    const send = (data) => this.sig.send({ t: 'lsignal', lid: m.lid, data });
    if (m.give) {
      if (!this.relay) return;
      this.gives.set(m.lid, new RelayLink({ lid: m.lid, give: true, ice: m.ice || [], send, tracks: this.tracks, onGone: (l) => this.gives.delete(l.lid) }));
    } else {
      this.up?.close();
      const link = this.up = new RelayLink({
        lid: m.lid, give: false, ice: m.ice || [], send,
        onTracks: (video, audio, receiver) => { if (this.up === link) this.useSource({ video, audio }, receiver); },
        onGone: () => { if (this.up === link) this.up = null; },
      });
    }
  }

  // --- input ---
  move(x, y) {
    if (this.moves?.readyState !== 'open' || this.moves.bufferedAmount > 4096) return;
    const b = new ArrayBuffer(12); const v = new DataView(b);
    v.setUint32(0, ++this.seq); v.setFloat32(4, x); v.setFloat32(8, y);
    this.moves.send(b);
  }
  button(b, d, x, y) { this.send({ t: 'button', b, d, x, y, s: ++this.seq }); }
  wheel(dx, dy, x, y) { this.send({ t: 'wheel', dx, dy, x, y, s: ++this.seq }); }
  key(c, d) { this.send({ t: 'key', c, d }); }
  clipboard(text) { return sendClipboard(this.control, text); }

  async stats() {
    if (!this.pc) return null;
    const out = { rtt: this.rtt, path: await connectionPath(this.pc), depth: this.depth, passing: this.gives.size };
    const report = await this.videoReceiver.getStats();
    report.forEach((s) => {
      if (s.type !== 'inbound-rtp' || s.kind !== 'video') return;
      const p = this.prev; const dt = p ? (s.timestamp - p.timestamp) / 1000 : 0;
      const frames = p ? s.framesDecoded - p.framesDecoded : 0;
      const per = (k) => (frames > 0 ? ((s[k] - p[k]) / frames) * 1000 : null);
      Object.assign(out, {
        width: s.frameWidth, height: s.frameHeight, codec: (report.get(s.codecId)?.mimeType || '').replace('video/', ''),
        fps: dt ? frames / dt : 0, mbps: dt ? ((s.bytesReceived - p.bytesReceived) * 8) / dt / 1e6 : 0,
        decode: per('totalDecodeTime'), processing: per('totalProcessingDelay'), lost: s.packetsLost, freezes: s.freezeCount,
        dropped: s.framesDropped, decoder: s.decoderImplementation,
      });
      this.prev = s;
    });
    return out;
  }

  fail(text) { if (this.closed) return; this.close(); this.state('ended', text); }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.deadline); clearInterval(this.restarter); clearInterval(this.pinger);
    this.up?.close(); for (const l of [...this.gives.values()]) l.close();
    this.send({ t: 'bye' });
    if (this.sid) this.sig.send({ t: 'end', sid: this.sid });
    const { pc, sig } = this;
    setTimeout(() => { pc?.close(); sig.close(); }, 100);
  }
}
