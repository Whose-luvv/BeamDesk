// Connection to the rendezvous server, with automatic reconnect.
export function serverUrl(input) {
  let s = String(input || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  s = s.replace(/^http/i, 'ws');
  if (!/^wss?:\/\//i.test(s)) {
    const host = s.split(/[/:]/)[0];
    const local = host === 'localhost' || /^\d+(\.\d+){3}$/.test(host) || !host.includes('.') || host.endsWith('.local');
    if (local) s = `ws://${s}${/:\d+/.test(s) ? '' : ':8420'}`;
    else s = `${/:(?!443\b)\d+/.test(s) ? 'ws' : 'wss'}://${s}`;
  }
  const u = new URL(s);
  if (u.pathname === '/') u.pathname = '/ws';
  return u.href;
}

export class Signaling extends EventTarget {
  constructor(url) { super(); this.url = url; this.retry = 0; this.closed = false; this.open(); this.beat = setInterval(() => this.send({ t: 'ping' }), 240_000); }
  get ready() { return this.ws?.readyState === 1; }
  open() {
    if (this.closed) return;
    let ws;
    try { ws = this.ws = new WebSocket(this.url); } catch (e) { this.emit('down', { error: e.message }); return; }
    ws.onopen = () => { this.retry = 0; this.emit('up'); };
    ws.onmessage = (e) => { const m = JSON.parse(e.data); this.emit(m.t, m); };
    ws.onclose = () => {
      if (this.closed || ws !== this.ws) return;
      this.emit('down', {});
      this.timer = setTimeout(() => this.open(), Math.min(15_000, 500 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6));
    };
  }
  /** Reconnect immediately, e.g. after the machine wakes up. */
  kick() {
    if (this.closed || this.ready || this.ws?.readyState === 0) return;
    clearTimeout(this.timer); this.retry = 0; this.open();
  }
  send(m) { if (!this.ready) return false; this.ws.send(JSON.stringify(m)); return true; }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, fn) { this.addEventListener(type, (e) => fn(e.detail)); return this; }
  close() { this.closed = true; clearInterval(this.beat); clearTimeout(this.timer); this.ws?.close(); }
}
