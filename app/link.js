'use strict';
// The private link between the hidden BeamDesk host that the Windows service
// runs as SYSTEM, and the BeamDesk window of the person signed in.
//
// The host does everything a viewer sees: screen, input, sessions. The
// window shows the ID and password, asks before connections, and does what
// must happen as the signed-in person: their files and their clipboard.
// So no window, file dialog or file access ever runs as SYSTEM.
//
// A WebSocket on 127.0.0.1 with a random secret. The secret is in a file
// only SYSTEM, administrators and the signed-in person can read.
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { WebSocketServer, WebSocket } = require('ws');

// Bytes (file chunks) travel as base64 inside JSON.
const replacer = (k, v) => (v && v.type === 'Buffer' && Array.isArray(v.data) ? { $b: Buffer.from(v.data).toString('base64') }
  : v instanceof Uint8Array ? { $b: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') } : v);
const reviver = (k, v) => (v && typeof v === 'object' && typeof v.$b === 'string' && Object.keys(v).length === 1 ? new Uint8Array(Buffer.from(v.$b, 'base64')) : v);
const encode = (m) => JSON.stringify(m, function (k, v) { return replacer(k, this[k] instanceof Uint8Array ? this[k] : v); });

/** One end of the link: calls with answers, and events. */
class Peer extends EventEmitter {
  constructor(ws, handlers = {}) {
    super();
    this.ws = ws; this.handlers = handlers; this.n = 0; this.pending = new Map();
    ws.on('message', (raw) => {
      let m; try { m = JSON.parse(raw, reviver); } catch { return; }
      if (m.t === 'call') this.answer(m);
      else if (m.t === 'reply') { const p = this.pending.get(m.id); this.pending.delete(m.id); if (p) (m.ok ? p.resolve(m.value) : p.reject(new Error(m.error))); }
      else if (m.t === 'event') this.emit('event', m.name, m.data);
    });
    ws.on('close', () => {
      for (const p of this.pending.values()) p.reject(new Error('BeamDesk on this computer is not running'));
      this.pending.clear(); this.emit('close');
    });
    ws.on('error', () => {});
  }
  get open() { return this.ws.readyState === WebSocket.OPEN; }
  async answer({ id, name, args }) {
    const fn = Object.hasOwn(this.handlers, name) ? this.handlers[name] : null;
    try {
      if (!fn) throw new Error(`Unknown call ${name}`);
      this.send({ t: 'reply', id, ok: true, value: await fn(...(Array.isArray(args) ? args : [])) });
    } catch (e) { this.send({ t: 'reply', id, ok: false, error: String(e?.message || e) }); }
  }
  call(name, ...args) {
    if (!this.open) return Promise.reject(new Error('BeamDesk on this computer is not running'));
    const id = ++this.n;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.send({ t: 'call', id, name, args }); });
  }
  event(name, data) { this.send({ t: 'event', name, data }); }
  send(m) { if (this.open) this.ws.send(encode(m)); }
  close() { this.ws.close(); }
}

/** Host side: one person's window at a time; a new one replaces the old. */
function serve({ secret, handlers, onPeer, port = 0 }) {
  return new Promise((resolve, reject) => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port, maxPayload: 8 * 1024 * 1024 });
    let current = null;
    wss.on('connection', (ws) => {
      const timer = setTimeout(() => ws.terminate(), 5000);
      ws.once('message', (raw) => {
        clearTimeout(timer);
        let m; try { m = JSON.parse(raw); } catch { m = null; }
        const ok = m?.t === 'hello' && typeof m.secret === 'string' && m.secret.length === secret.length
          && crypto.timingSafeEqual(Buffer.from(m.secret), Buffer.from(secret));
        if (!ok) { ws.close(4001, 'wrong secret'); return; }
        current?.close();
        const peer = current = new Peer(ws, handlers);
        peer.on('close', () => { if (current === peer) current = null; });
        ws.send(encode({ t: 'welcome' }));
        onPeer(peer, m.info || {});
      });
    });
    wss.once('error', reject);
    wss.once('listening', () => resolve({ port: wss.address().port, peer: () => current, close: () => new Promise((r) => { for (const c of wss.clients) c.terminate(); wss.close(() => r()); }) }));
  });
}

/** Window side. Resolves once the host accepted the secret. */
function connect({ port, secret, info, handlers, onEvent }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 8 * 1024 * 1024 });
    const fail = (e) => { ws.terminate(); reject(e); };
    const timer = setTimeout(() => fail(new Error('No answer from the BeamDesk service')), 5000);
    ws.once('error', (e) => { clearTimeout(timer); reject(e); });
    ws.once('close', (code) => { clearTimeout(timer); reject(new Error(code === 4001 ? 'The BeamDesk service refused this window' : 'The BeamDesk service closed the link')); });
    ws.once('open', () => ws.send(JSON.stringify({ t: 'hello', secret, info })));
    ws.once('message', (raw) => {
      clearTimeout(timer);
      let m; try { m = JSON.parse(raw); } catch { m = null; }
      if (m?.t !== 'welcome') return fail(new Error('Unexpected answer from the BeamDesk service'));
      ws.removeAllListeners('close'); ws.removeAllListeners('error');
      const peer = new Peer(ws, handlers);
      if (onEvent) peer.on('event', onEvent); // before any event can arrive
      resolve(peer);
    });
  });
}

const newSecret = () => crypto.randomBytes(32).toString('hex');
module.exports = { serve, connect, newSecret, Peer };
