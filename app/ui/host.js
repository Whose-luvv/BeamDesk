// The side that is being viewed: accepts sessions, streams the screen, applies input.
import { Lockout, deriveKey, fingerprints, proof, randomHex, randomPassword, sameProof } from './shared/auth.js';
import { captures } from './capture.js';
import { Feed, QUALITY } from './broadcast.js';
import { ClipboardAssembler, Serial, sendClipboard, tuneOffer } from './shared/rtc.js';
import { FileLink } from './shared/transfer.js';

const native = window.native;
const MAX_SESSIONS = 16;
const AUTH_TIMEOUT = 180_000;
const LOST_TIMEOUT = 60_000;

async function systemAudio() {
  const how = await native.prepareAudio();
  if (!how) throw new Error('This computer cannot share its sound');
  if (how.error) throw new Error(how.error);
  if (how.loopback) {
    const s = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    s.getVideoTracks().forEach((t) => t.stop());
    return s.getAudioTracks()[0];
  }
  const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };
  for (let i = 0; i < 10; i++) { // the new device needs a moment to show up
    const dev = (await navigator.mediaDevices.enumerateDevices()).find((d) => d.kind === 'audioinput' && d.label.includes(how.label));
    if (dev) return (await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev.deviceId }, ...raw } })).getAudioTracks()[0];
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('This computer cannot share its sound');
}

function shapeToCss({ css, w, h, hx, hy, rgba }) {
  if (css) return { css };
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return { url: c.toDataURL('image/png'), hx, hy };
}

export class Host extends EventTarget {
  constructor(getConfig) {
    super();
    this.cfg = getConfig; this.sessions = new Map(); this.lockout = new Lockout();
    this.displays = []; this.shape = { css: 'default' }; this.lastClip = null;
    native.onCursor((c) => {
      if (c.shape) { this.shape = shapeToCss(c.shape); this.each((s) => s.send({ t: 'cursor', ...this.shape })); }
      this.each((s) => s.sendPointer(c));
    });
    native.onDisplays((d) => {
      const before = new Map(this.displays.map((x) => [x.id, JSON.stringify(x.rect)]));
      this.displays = d; captures.setDisplays(d);
      for (const x of d) if (before.has(x.id) && before.get(x.id) !== JSON.stringify(x.rect)) captures.invalidate(x.id);
      this.each((s) => s.displaysChanged());
    });
    native.onEndAll(() => this.endAll());
    setInterval(() => this.pollClipboard(), 400);
    setInterval(() => this.each((s) => s.watchInput()), 500);
  }
  async init() { this.displays = await native.displays(); captures.setDisplays(this.displays); await this.newPassword(); }
  each(fn) { for (const s of this.sessions.values()) if (s.authed) fn(s); }
  changed() {
    const active = [...this.sessions.values()].some((s) => s.authed);
    if (active !== this.active) { this.active = active; native.setActive(active); if (active) this.lastClip = undefined; }
    this.dispatchEvent(new Event('change'));
  }
  async newPassword() {
    this.password = randomPassword(8);
    const key = deriveKey(this.password, this.cfg().salt);
    this.tempKey = key;
    this.dispatchEvent(new Event('password'));
    await key;
  }
  attach(signaling) {
    this.signaling = signaling;
    signaling.on('incoming', (m) => {
      if (this.sessions.size >= MAX_SESSIONS) { signaling.send({ t: 'end', sid: m.sid, reason: 'full', max: MAX_SESSIONS }); return; }
      this.sessions.set(m.sid, new HostSession(this, m.sid, m.ice));
    });
    signaling.on('signal', (m) => this.sessions.get(m.sid)?.onSignal(m.data));
    signaling.on('ended', (m) => { const s = this.sessions.get(m.sid); if (s && (m.reason === 'closed' || s.pc.connectionState !== 'connected')) s.close(); });
  }
  endAll() { for (const s of [...this.sessions.values()]) s.close('The other side ended the session'); }
  async pollClipboard() {
    if (!this.active || !this.cfg().allowClipboard) return;
    const text = await native.readClipboard();
    if (this.lastClip === undefined) { this.lastClip = text; return; } // only share what is copied from now on
    if (text && text !== this.lastClip) { this.lastClip = text; this.each((s) => sendClipboard(s.control, text)); }
  }
}

class HostSession {
  constructor(host, sid, ice) {
    this.host = host; this.sid = sid; this.authed = false; this.name = ''; this.since = null; this.chat = [];
    this.quality = 'balanced'; this.codec = 'auto'; this.lastPing = 0; this.held = false; this.moveSeq = 0; this.lastMove = 0;
    this.serial = new Serial(); this.media = new Serial(); this.clips = new ClipboardAssembler(); this.offers = new Map(); this.early = [];
    const pc = this.pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle', encodedInsertableStreams: true });
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ cand: e.candidate }); };
    pc.ondatachannel = (e) => this.onChannel(e.channel);
    pc.onconnectionstatechange = () => {
      clearTimeout(this.lost);
      if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        native.input('release');
        this.lost = setTimeout(() => this.close(), LOST_TIMEOUT);
      }
    };
    this.authTimer = setTimeout(() => this.close('Timed out waiting for the password'), AUTH_TIMEOUT);
  }
  get allowed() { const c = this.host.cfg(); return { control: c.allowControl && !c.inputError, clipboard: c.allowClipboard, files: c.allowFiles, audio: c.allowAudio }; }
  signal(data) { this.host.signaling.send({ t: 'signal', sid: this.sid, data }); }
  send(m) { if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m)); }

  onSignal(data) {
    this.serial.run(async () => {
      const pc = this.pc;
      if (data?.sdp) {
        await pc.setRemoteDescription({ type: 'offer', sdp: tuneOffer(data.sdp) });
        for (const t of pc.getTransceivers()) {
          t.direction = 'sendonly';
          if (t.receiver.track.kind === 'video') this.feed ??= new Feed(pc, t.sender);
          else if (!this.audio) { this.audio = t.sender; const s = t.sender.createEncodedStreams(); s.readable.pipeTo(s.writable).catch(() => {}); }
        }
        await pc.setLocalDescription(await pc.createAnswer());
        this.signal({ sdp: pc.localDescription.sdp });
        for (const c of this.early.splice(0)) await pc.addIceCandidate(c).catch(() => {});
      } else if (data?.cand) {
        if (pc.remoteDescription) await pc.addIceCandidate(data.cand).catch(() => {});
        else this.early.push(data.cand);
      }
    }).catch((e) => { console.error('Session setup failed:', e); this.close(); });
  }

  onChannel(dc) {
    if (dc.label === 'control') {
      this.control = dc;
      dc.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this.onMessage(m); };
      dc.onclose = () => this.close();
      const hello = () => {
        this.nonceH = randomHex(16);
        const c = this.host.cfg();
        this.send({ t: 'hello', v: 1, salt: c.salt, nonce: this.nonceH, locked: this.host.lockout.remaining() });
      };
      if (dc.readyState === 'open') hello(); else dc.onopen = hello;
    } else if (dc.label === 'move') {
      dc.binaryType = 'arraybuffer';
      dc.onmessage = (e) => {
        if (!this.authed || !this.allowed.control || !(e.data instanceof ArrayBuffer) || e.data.byteLength !== 12) return;
        const v = new DataView(e.data);
        this.move(v.getUint32(0), v.getFloat32(4), v.getFloat32(8));
      };
    } else if (dc.label === 'files') {
      this.files = new FileLink(dc, { firstId: 2, onRequest: (m) => this.onFileRequest(m) });
    }
  }

  async onMessage(m) {
    if (!this.authed) {
      if (m.t === 'auth') await this.authenticate(m);
      else if (m.t === 'code') this.onCode?.(String(m.code || '').slice(0, 20));
      return;
    }
    const ok = this.allowed;
    switch (m.t) {
      case 'ping':
        this.lastPing = performance.now();
        if (m.rtt >= 0) { this.files?.pacer.sample(m.rtt); this.feed?.capacity.addRtt(m.rtt); }
        this.send({ t: 'pong', ts: m.ts }); break;
      case 'button': if (ok.control) { this.move(m.s, m.x, m.y); this.held = true; native.input('button', m.b, m.d); } break;
      case 'wheel': if (ok.control) { this.move(m.s, m.x, m.y); native.input('wheel', m.dx, m.dy); } break;
      case 'key': if (ok.control) { this.held = true; native.input('key', m.c, m.d); } break;
      case 'text': if (ok.control) native.input('text', m.s); break;
      case 'release': native.input('release'); this.held = false; break;
      case 'display': this.show(m.id); break;
      case 'quality': if (Object.hasOwn(QUALITY, m.q)) { this.quality = m.q; this.show(this.displayId); } break;
      case 'codec': this.codec = String(m.c); this.show(this.displayId); break;
      case 'audio': this.setAudio(!!m.on); break;
      case 'clip': {
        const text = this.clips.add(m);
        if (text && ok.clipboard) { this.host.lastClip = text; native.writeClipboard(text); }
        break;
      }
      case 'chat': if (typeof m.text === 'string') { this.chat.push({ me: false, text: m.text.slice(0, 4000) }); native.notify(`Message from ${this.name}`, m.text.slice(0, 200)); this.host.changed(); } break;
      case 'bye': this.close(); break;
    }
  }

  /** Asks the viewer for a two-factor code until one is right; false when
   *  the session ended or too many were wrong. */
  async askCode() {
    const { lockout } = this.host;
    let why = '';
    for (;;) {
      if (lockout.remaining()) { this.send({ t: 'code-fail', locked: lockout.remaining() }); return false; }
      this.send(why ? { t: 'code-fail', locked: 0, why } : { t: 'need-code', locked: 0 });
      const code = await new Promise((resolve) => { this.onCode = resolve; this.codeClosed = () => resolve(null); });
      this.onCode = null;
      if (code === null || this.closed) return false;
      const r = await native.checkCode(code);
      if (r === 'ok' || r === true) return true;
      why = r === 'used' ? 'used' : 'wrong';
      if (why === 'wrong') lockout.fail(); // a code seen in use is no guess
    }
  }

  async authenticate(m) {
    if (this.checking) return;
    this.checking = true;
    try {
      const { lockout, tempKey } = this.host; const cfg = this.host.cfg();
      const refuse = (extra) => { this.nonceH = randomHex(16); this.send({ t: 'auth-fail', nonce: this.nonceH, locked: lockout.remaining(), ...extra }); };
      if (lockout.remaining()) return refuse();
      const ctx = { nonceH: this.nonceH, nonceV: String(m.nonce).slice(0, 64), fpH: fingerprints(this.pc.localDescription.sdp), fpV: fingerprints(this.pc.remoteDescription.sdp) };
      const keys = [await tempKey];
      if (cfg.accessKey) keys.push(Uint8Array.from(cfg.accessKey.match(/../g), (h) => parseInt(h, 16)));
      const key = keys.find((k) => sameProof(proof(k, 'viewer', ctx), m.proof));
      if (!key) { lockout.fail(); return refuse(); }
      this.name = String(m.name || 'Someone').slice(0, 60);
      // Two-factor authentication: a code from the authenticator app (or a
      // backup code) too. Wrong codes count like wrong passwords.
      if (cfg.twoFactor && !(await this.askCode())) return;
      lockout.success();
      if (cfg.askBeforeConnect) {
        clearTimeout(this.authTimer);
        this.send({ t: 'waiting' });
        const yes = await new Promise((resolve) => {
          this.answer = resolve;
          setTimeout(() => resolve(false), 60_000);
          this.host.dispatchEvent(new CustomEvent('approve', { detail: this }));
        });
        if (!yes) return this.close('The other side declined the connection');
      }
      if (this.closed) return;
      clearTimeout(this.authTimer);
      this.authed = true; this.since = Date.now(); this.lastPing = performance.now();
      this.host.displays = await native.displays();
      const first = this.host.displays.find((d) => d.primary) || this.host.displays[0];
      this.send({ t: 'welcome', proof: proof(key, 'host', ctx), name: cfg.name, platform: cfg.platform, allowed: this.allowed, inputError: cfg.inputError, displays: this.displayList(), cursor: this.host.shape });
      this.host.changed();
      native.notify('BeamDesk', `${this.name} is now connected to this computer`);
      if (first) await this.show(first.id);
    } finally { this.checking = false; }
  }

  displayList() { return this.host.displays.map(({ id, name, primary, rect }) => ({ id, name, primary, w: rect.width, h: rect.height })); }
  displaysChanged() {
    this.send({ t: 'displays', displays: this.displayList() });
    const list = this.host.displays;
    if (!list.some((d) => d.id === this.displayId) && list.length) this.show((list.find((d) => d.primary) || list[0]).id);
  }
  permissionsChanged() { this.send({ t: 'allowed', allowed: this.allowed }); if (!this.allowed.audio) this.setAudio(false); if (!this.allowed.control) native.input('release'); }

  show(id) {
    return this.media.run(async () => {
      if (this.closed || !this.host.displays.some((d) => d.id === id)) return;
      this.displayId = id;
      await this.feed.configure();
      await this.feed.watch(id, this.quality, this.codec);
      this.send({ t: 'showing', id });
    }).catch((e) => { console.error('Capture failed:', e); this.send({ t: 'notice', text: `Cannot capture the screen: ${e.message}` }); });
  }
  setAudio(on) {
    return this.media.run(async () => {
      if (on === !!this.audioTrack || this.closed) return;
      if (on) {
        if (!this.allowed.audio) throw new Error('Sound is turned off on the other side');
        this.audioTrack = await systemAudio();
        await this.audio.replaceTrack(this.audioTrack);
      } else { this.audioTrack.stop(); this.audioTrack = null; await this.audio.replaceTrack(null); }
    }).catch((e) => { this.send({ t: 'notice', text: e.message }); this.send({ t: 'audio-off' }); });
  }

  // Pointer moves use an unordered channel; the shared sequence number stops a
  // late move from dragging the pointer back after a click.
  move(seq, x, y) {
    if (!(seq > this.moveSeq)) return;
    this.moveSeq = seq; this.lastMove = performance.now();
    native.input('move', this.displayId, x, y);
  }
  /** Shows the viewer pointer movement that it did not cause itself. */
  sendPointer(c) {
    const r = this.host.displays.find((d) => d.id === this.displayId)?.rect;
    if (!r || performance.now() - this.lastMove < 400) return;
    this.send({ t: 'pointer', x: (c.x - r.x) / r.width, y: (c.y - r.y) / r.height });
  }
  /** Keys must not stay down when the connection stalls. */
  watchInput() { if (this.held && performance.now() - this.lastPing > 1500) { this.held = false; native.input('release'); } }

  async onFileRequest(m) {
    const link = this.files; const { rid } = m; const fs = native.files;
    if (!this.authed) return;
    if (m.op === 'decline') { this.offers.delete(m.offer); return; }
    if (!this.allowed.files && !(m.op === 'get' && m.offer)) { link.fail(rid, 'File transfer is turned off on the other side'); return; }
    try {
      if (m.op === 'list') {
        const r = await fs.list(m.path);
        const PAGE = 300;
        for (let i = 0; ; i += PAGE) {
          const more = i + PAGE < r.entries.length;
          link.reply(rid, { path: r.path, parent: r.parent, entries: r.entries.slice(i, i + PAGE), more });
          if (!more) break;
        }
      } else if (m.op === 'get') {
        const offered = m.offer ? this.offers.get(m.offer) : null;
        if (m.offer && !offered) throw new Error('This file is no longer offered');
        if (offered) {
          this.offers.delete(m.offer);
          link.reply(rid, { name: offered.name, size: offered.size });
          await link.stream(rid, { size: offered.size, read: async (o, n) => new Uint8Array(await offered.slice(o, o + n).arrayBuffer()) });
        } else {
          const f = await fs.openRead(m.path);
          try {
            link.reply(rid, { name: f.name, size: f.size });
            await link.stream(rid, { size: f.size, read: (o, n) => fs.read(f.h, o, n) });
          } finally { fs.close(f.h); }
        }
      } else if (m.op === 'put') {
        if (!(Number.isSafeInteger(m.size) && m.size >= 0)) throw new Error('Bad file size');
        const f = await fs.openWrite(m.dir, m.name);
        const done = link.receive(rid, m.size, { write: (d) => fs.write(f.h, d), close: (ok) => fs.close(f.h, ok) });
        link.reply(rid, {});
        await done;
        link.send({ op: 'saved', rid, path: f.path });
      }
    } catch (e) { link.fail(rid, String(e.message).replace(/^Error invoking remote method '[^']*': (Error: )?/, '')); }
  }
  offerFile(file) {
    const offer = randomHex(8);
    this.offers.set(offer, file);
    this.files?.send({ op: 'offer', offer, name: file.name, size: file.size });
  }
  say(text) { this.chat.push({ me: true, text }); this.send({ t: 'chat', text }); this.host.changed(); }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.authTimer); clearTimeout(this.lost);
    this.answer?.(false); this.codeClosed?.();
    this.send({ t: 'bye', reason });
    native.input('release');
    const wasAuthed = this.authed; this.authed = false;
    this.feed?.close(); this.audioTrack?.stop();
    setTimeout(() => this.pc.close(), 150); // let the goodbye leave first
    this.host.signaling.send({ t: 'end', sid: this.sid });
    this.host.sessions.delete(this.sid);
    if (wasAuthed) {
      native.notify('BeamDesk', `${this.name} disconnected`);
      this.host.newPassword(); // one-time password: valid for one session
    }
    this.host.changed();
  }
}
