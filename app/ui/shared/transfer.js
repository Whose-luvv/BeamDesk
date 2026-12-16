// File transfer over one data channel. Control messages are JSON, file data is
// binary: [uint32 transfer id][bytes].
const CHUNK = 32 * 1024;
const WINDOW = 16 * 1024 * 1024; // at most this much sent but not yet on disk
const ACK_EVERY = 1024 * 1024;
const QUEUE = 256 * 1024; // what may wait inside the channel

/** Sending speed that backs off as soon as the round trip grows, so that a
 *  big copy never makes the mouse feel slow. */
export class Pacer {
  constructor(now = () => performance.now()) { this.now = now; this.rate = 3e6; this.base = Infinity; this.budget = 0; this.last = now(); this.tuned = now(); }
  sample(rtt) {
    if (!(rtt >= 0)) return;
    this.base = Math.min(this.base * 1.0005, rtt);
    const t = this.now();
    if (t - this.tuned < 200) return;
    this.tuned = t;
    const extra = rtt - this.base;
    if (extra > 30) this.rate = Math.max(100e3, this.rate * 0.65);
    else if (extra < 12) this.rate = Math.min(400e6, this.rate * 1.25);
  }
  /** Milliseconds to wait before `bytes` may go out. */
  take(bytes) {
    const t = this.now();
    this.budget = Math.min(this.rate * 0.02 + CHUNK, this.budget + (t - this.last) * this.rate / 1000);
    this.last = t;
    if (this.budget >= bytes) { this.budget -= bytes; return 0; }
    return Math.max(1, (bytes - this.budget) * 1000 / this.rate);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class FileLink {
  /** firstId keeps the ids of both ends apart (viewer odd, host even). */
  constructor(dc, { firstId, onRequest }) {
    this.dc = dc; this.next = firstId; this.onRequest = onRequest;
    this.pending = new Map(); this.out = new Map(); this.in = new Map();
    this.pacer = new Pacer();
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = QUEUE / 2;
    dc.addEventListener('message', (e) => (typeof e.data === 'string' ? this.control(JSON.parse(e.data)) : this.data(e.data)));
    dc.addEventListener('close', () => this.abortAll('Connection closed'));
  }
  get active() { return this.out.size + this.in.size > 0; }
  id() { const i = this.next; this.next += 2; return i; }
  send(m) { if (this.dc.readyState === 'open') this.dc.send(JSON.stringify(m)); }
  request(msg, rid = this.id()) {
    if (this.dc.readyState !== 'open') return Promise.reject(new Error('Not connected'));
    return new Promise((resolve, reject) => { this.pending.set(rid, { resolve, reject, pages: null }); this.send({ ...msg, rid }); });
  }
  reply(rid, value) { this.send({ op: 'ok', rid, ...value }); }
  fail(rid, e) { this.send({ op: 'error', rid, message: String(e?.message || e).slice(0, 300) }); }

  control(m) {
    const p = this.pending.get(m.rid); const o = this.out.get(m.rid); const i = this.in.get(m.rid);
    switch (m.op) {
      case 'ok':
        if (!p) break;
        if (m.entries) { p.pages = (p.pages || []).concat(m.entries); if (m.more) break; m.entries = p.pages; }
        this.pending.delete(m.rid); p.resolve(m); break;
      case 'error':
        if (p) { this.pending.delete(m.rid); p.reject(new Error(m.message)); }
        if (o) o.stop(new Error(m.message));
        if (i) this.finish(m.rid, new Error(m.message));
        break;
      case 'ack': if (o) { o.acked = m.n; o.wake?.(); } break;
      case 'end': if (i) i.chain = i.chain.then(() => this.finish(m.rid, i.got === i.size ? null : new Error('File is incomplete'))); break;
      default: this.onRequest(m);
    }
  }

  /** Receive transfer `rid` into sink {write(u8), close(ok)}. Resolves when stored. */
  receive(rid, size, sink, onProgress = () => {}) {
    return new Promise((resolve, reject) => {
      this.in.set(rid, { size, sink, onProgress, got: 0, acked: 0, chain: Promise.resolve(), resolve, reject });
    });
  }
  data(buf) {
    const rid = new DataView(buf).getUint32(0); const t = this.in.get(rid);
    if (!t) return;
    const bytes = new Uint8Array(buf, 4);
    t.chain = t.chain.then(async () => {
      if (!this.in.has(rid)) return;
      if (t.got + bytes.length > t.size) throw new Error('More data than announced');
      await t.sink.write(bytes);
      t.got += bytes.length;
      if (t.got - t.acked >= ACK_EVERY) { t.acked = t.got; this.send({ op: 'ack', rid, n: t.got }); }
      t.onProgress(t.got, t.size);
    }).catch((e) => { this.fail(rid, e); return this.finish(rid, e); });
  }
  async finish(rid, error) {
    const t = this.in.get(rid);
    if (!t) return;
    this.in.delete(rid);
    try { await t.sink.close(!error); } catch (e) { error ||= e; }
    if (error) t.reject(error); else t.resolve();
  }

  /** Send source {size, read(offset, length)} as transfer `rid`. */
  async stream(rid, source, onProgress = () => {}) {
    const t = { acked: 0, error: null, wake: null, stop(e) { this.error = e; this.wake?.(); } };
    this.out.set(rid, t);
    const block = 1024 * 1024;
    try {
      for (let pos = 0; pos < source.size;) {
        const data = await source.read(pos, Math.min(block, source.size - pos));
        if (!data.length) throw new Error('File changed while it was being sent');
        for (let off = 0; off < data.length; off += CHUNK) {
          const part = data.subarray(off, off + CHUNK);
          for (;;) {
            if (t.error) throw t.error;
            if (this.dc.readyState !== 'open') throw new Error('Connection closed');
            if (pos + off - t.acked > WINDOW) { await new Promise((r) => { t.wake = r; }); t.wake = null; continue; }
            if (this.dc.bufferedAmount > QUEUE) { await new Promise((r) => { t.wake = r; this.dc.addEventListener('bufferedamountlow', r, { once: true }); }); t.wake = null; continue; }
            const wait = this.pacer.take(part.length);
            if (!wait) break;
            await sleep(wait);
          }
          const frame = new Uint8Array(part.length + 4);
          new DataView(frame.buffer).setUint32(0, rid);
          frame.set(part, 4);
          this.dc.send(frame);
        }
        pos += data.length;
        onProgress(pos, source.size);
      }
      if (t.error) throw t.error;
      this.send({ op: 'end', rid });
    } finally { this.out.delete(rid); }
  }
  cancel(rid) {
    const e = new Error('Cancelled');
    this.fail(rid, e);
    const p = this.pending.get(rid);
    if (p) { this.pending.delete(rid); p.reject(e); }
    this.out.get(rid)?.stop(e);
    this.finish(rid, e);
  }
  abortAll(reason) {
    const e = new Error(reason);
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    for (const o of this.out.values()) o.stop(e);
    for (const rid of [...this.in.keys()]) this.finish(rid, e);
  }
}
