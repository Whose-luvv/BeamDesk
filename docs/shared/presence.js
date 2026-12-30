// Online and offline dots for saved computers, and the list of computers a
// browser has connected to (no passwords, only the ID and a name).
import { Signaling } from './signaling.js';

/** Follows which computers are online over a server connection. Pass an
 *  existing Signaling, or a server URL to open one of its own. */
export class Presence extends EventTarget {
  constructor(signaling) {
    super();
    this.own = typeof signaling === 'string';
    this.signaling = this.own ? new Signaling(signaling) : signaling;
    this.ids = []; this.states = new Map();
    this.signaling.on('up', () => this.send())
      .on('down', () => { this.states.clear(); this.changed(); })
      .on('presence', (m) => {
        for (const [id, on] of Object.entries(m.states || {})) if (this.ids.includes(id)) this.states.set(id, !!on);
        this.changed();
      });
  }
  /** The IDs to follow; replaces the previous list. */
  watch(ids) {
    const next = [...new Set(ids)].slice(0, 100);
    if (next.join() === this.ids.join()) return;
    this.ids = next;
    for (const id of this.states.keys()) if (!next.includes(id)) this.states.delete(id);
    this.send();
  }
  send() { if (this.ids.length || this.sent) this.sent = this.signaling.send({ t: 'watch', ids: this.ids }); }
  /** true online, false offline, undefined not known yet. */
  state(id) { return this.states.get(id); }
  changed() { this.dispatchEvent(new Event('change')); }
  close() { if (this.own) this.signaling.close(); }
}

/** The dot in front of a computer's name. */
export function dot(state) {
  const text = state === true ? 'Online' : state === false ? 'Offline' : 'Checking whether it is online';
  const d = document.createElement('span');
  d.className = `dot${state === true ? ' on' : state === false ? ' off' : ''}`;
  d.title = text;
  d.setAttribute('role', 'img');
  d.setAttribute('aria-label', text);
  return d;
}

const KEY = 'beamdesk-recent';
/** Computers this browser connected to, most recent first. */
export const recent = {
  list() {
    try { const l = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(l) ? l.filter((d) => /^\d{9}$/.test(d?.id)) : []; } catch { return []; }
  },
  remember(id, label) {
    const l = [{ id, label: String(label || id).slice(0, 60), lastUsed: Date.now() }, ...recent.list().filter((d) => d.id !== id)].slice(0, 20);
    try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private mode */ }
  },
  rename(id, label) {
    const l = recent.list().map((d) => (d.id === id ? { ...d, label: String(label).slice(0, 60) } : d));
    try { localStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private mode */ }
  },
  forget(id) { try { localStorage.setItem(KEY, JSON.stringify(recent.list().filter((d) => d.id !== id))); } catch { /* private mode */ } },
};
