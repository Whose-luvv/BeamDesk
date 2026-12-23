// Windows with the BeamDesk service: the hidden SYSTEM host serves viewers,
// and this window shows what it does. Same shape as Host (host.js) as far as
// home.js uses it: password, sessions, chat, "ask before connecting".
const native = window.native;

class RemoteSession {
  constructor(host, sid) { this.host = host; this.sid = sid; this.authed = true; this.chat = []; this.offerFile = null; }
  say(text) { this.host.command({ op: 'say', sid: this.sid, text }); }
  close(reason) { this.host.command({ op: 'close', sid: this.sid, reason }); }
  permissionsChanged() { this.host.permissionsSoon(); }
}

export class RemoteHost extends EventTarget {
  constructor() {
    super();
    this.sessions = new Map(); this.password = ''; this.state = { linkDown: true }; this.asked = new Map();
    native.onRemote((s) => this.update(s));
  }
  async init() { this.update(await native.remoteState()); }
  attach() {} // the SYSTEM host has its own server connection
  each(fn) { for (const s of this.sessions.values()) fn(s); }
  newPassword() { this.command({ op: 'newPassword' }); }
  endAll() { this.command({ op: 'endAll' }); }
  command(cmd) { native.remoteCommand(cmd).catch(() => {}); }
  permissionsSoon() { clearTimeout(this.pt); this.pt = setTimeout(() => this.command({ op: 'permissions' }), 50); }
  update(state) {
    this.state = state || { linkDown: true };
    const st = this.state;
    if ((st.password || '') !== this.password) { this.password = st.password || ''; this.dispatchEvent(new Event('password')); }
    const live = new Set();
    for (const x of st.sessions || []) {
      live.add(x.sid);
      let s = this.sessions.get(x.sid);
      if (!s) { s = new RemoteSession(this, x.sid); this.sessions.set(x.sid, s); }
      s.name = x.name; s.since = x.since; s.chat = Array.isArray(x.chat) ? x.chat : [];
    }
    for (const sid of [...this.sessions.keys()]) if (!live.has(sid)) this.sessions.delete(sid);
    // "Ask me before each connection": the question is answered here.
    const waiting = new Set((st.asking || []).map((a) => a.sid));
    for (const [sid, q] of this.asked) if (!waiting.has(sid)) { q.closed = true; this.asked.delete(sid); }
    for (const a of st.asking || []) {
      if (this.asked.has(a.sid)) continue;
      const q = { name: a.name, closed: false, answer: (yes) => { q.closed = true; this.command({ op: 'answer', sid: a.sid, yes }); } };
      this.asked.set(a.sid, q);
      this.dispatchEvent(new CustomEvent('approve', { detail: q }));
    }
    this.dispatchEvent(new Event('change'));
  }
}
