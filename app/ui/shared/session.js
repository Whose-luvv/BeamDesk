// The viewing side of a connection, without any user interface.
// Events: state {state, text}, need-password {wrong, locked}, welcome, message, files-request
import { Signaling } from './signaling.js';
import { deriveKey, fingerprints, proof, randomHex, sameProof } from './auth.js';
import { ClipboardAssembler, Serial, connectionPath, sendClipboard } from './rtc.js';
import { FileLink } from './transfer.js';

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
    this.serial = new Serial(); this.clips = new ClipboardAssembler(); this.early = [];
    this.state('connecting', 'Contacting the server…');
    let failures = 0;
    this.sig = new Signaling(server)
      .on('up', () => { failures = 0; this.sig.send(this.sid ? { t: 'resume', sid: this.sid, key: this.resumeKey } : { t: 'connect', to: id }); })
      .on('down', () => { if (!this.sid && ++failures >= 3) this.fail('The server cannot be reached. Check the server address.'); })
      .on('session', (m) => { this.sid = m.sid; this.resumeKey = m.key; this.start(m.ice).catch((e) => this.fail(e.message)); })
      .on('resumed', () => { if (this.lostAt) this.restartIce(); })
      .on('signal', (m) => this.onSignal(m.data))
      .on('ended', (m) => { if (m.reason === 'closed' || !this.connected) this.fail(this.authed ? 'The other side ended the session.' : 'The other side closed the connection.'); })
      .on('error', (m) => { if (!this.connected) this.fail(ERRORS[m.code] || `Server error: ${m.code}`); });
  }
  get connected() { return this.pc?.connectionState === 'connected'; }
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
    this.videoReceiver = video.receiver;
    // Separate streams: otherwise video would be held back to match the sound.
    this.videoStream = new MediaStream([video.receiver.track]);
    this.audioStream = new MediaStream([audio.receiver.track]);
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
      case 'waiting': this.state('waiting', 'Waiting for the other side to accept…'); break;
      case 'welcome':
        if (!this.ctx || !sameProof(proof(this.keyBytes, 'host', this.ctx), m.proof)) return this.fail('The other side could not prove its identity. Disconnected for your safety.');
        this.authed = true;
        this.pinger = setInterval(() => this.send({ t: 'ping', ts: performance.now(), rtt: this.rtt ?? -1 }), 250);
        this.state('connected'); this.emit('welcome', m); break;
      case 'bye': this.fail(m.reason || 'The other side ended the session.'); break;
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
    this.send({ t: 'auth', nonce: this.ctx.nonceV, proof: proof(this.keyBytes, 'viewer', this.ctx), name: this.name });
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
    const out = { rtt: this.rtt, path: await connectionPath(this.pc) };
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
    this.send({ t: 'bye' });
    if (this.sid) this.sig.send({ t: 'end', sid: this.sid });
    const { pc, sig } = this;
    setTimeout(() => { pc?.close(); sig.close(); }, 100);
  }
}
