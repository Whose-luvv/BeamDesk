// Shares this browser's screen: watch only, with a short-lived ID and password.
//
// The ID and password are new each time the page opens and every 10 minutes
// while nobody is connected. They are only kept in this page, so closing the
// tab ends them.
import { Signaling, serverUrl } from '/shared/signaling.js';
import { Lockout, deriveKey, fingerprints, proof, randomHex, randomPassword, sameProof } from '/shared/auth.js';
import { Serial, tuneOffer } from '/shared/rtc.js';
import { FileLink } from '/shared/transfer.js';
import { mountAd, AD_SLOTS } from '/shared/ads.js';

mountAd(document.getElementById('ad-box'), AD_SLOTS.share);

const ROTATE_MS = 10 * 60_000;
const LOST_AFTER = 3_000; // no sign of life from a viewer for this long: shown as lost
const DROP_AFTER = 20_000; // and for this long: disconnected
const AUTH_TIMEOUT = 180_000;
const MAX_PEOPLE = 150;
// This browser sends the picture itself to a few viewers only. Every viewer on a
// computer passes it on to a few more, so many people can watch while this
// browser encodes and uploads only a few copies. Phones only watch.
const DIRECT = 4;
const OLD_DIRECT = 8; // older viewers cannot receive it from another viewer: they get it directly, up to this many in all
const FANOUT = 3;
const QUALITY = { speed: { bitrate: 4e6, height: 900 }, balanced: { bitrate: 12e6 }, sharp: { bitrate: 25e6 } };

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const groups = (id) => id.replace(/(\d{3})(?=\d)/g, '$1 ');
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function swap(node, text) {
  if (node.textContent === text) return;
  node.textContent = text;
  if (!still()) node.animate([{ opacity: 0, transform: 'translateY(.35em)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
async function copy(button, text) {
  try { await navigator.clipboard.writeText(text); } catch { return; }
  const old = button.textContent; button.textContent = 'Copied'; setTimeout(() => { button.textContent = old; }, 1200);
}

let screen = null; let sig = null; let id = null; let online = false; let problem = '';
let token = ''; let salt = ''; let password = ''; let key = null; let rotateAt = 0;
const sessions = new Map(); const lockout = new Lockout();
const chat = [];

const watching = () => [...sessions.values()].filter((s) => s.authed);
const direct = () => watching().filter((v) => v.parent === 'host');

/**
 * The picture is sent in the first format the viewer offers. H.264 goes first
 * when this browser can make it: most computers encode it in hardware, which
 * matters when several copies are made.
 */
function h264First(sdp) {
  const can = RTCRtpSender.getCapabilities?.('video')?.codecs.some((c) => /h264/i.test(c.mimeType));
  if (!can) return sdp;
  return sdp.split(/(?=^m=)/m).map((section) => {
    if (!section.startsWith('m=video')) return section;
    const h264 = [...section.matchAll(/^a=rtpmap:(\d+) H264\//gim)].map((m) => m[1])
      .filter((pt) => new RegExp(`^a=fmtp:${pt} .*packetization-mode=1`, 'm').test(section));
    if (!h264.length) return section;
    return section.replace(/^(m=video \S+ \S+)((?: \d+)+)/m, (_, head, pts) => {
      const list = pts.trim().split(' ');
      return `${head} ${[...h264, ...list.filter((p) => !h264.includes(p))].join(' ')}`;
    });
  }).join('');
}

// --- who gets the picture from whom ---
/** The viewers between v and this browser, or -1 if v is not connected to it at all. */
function depthOf(v) {
  let d = 0; let p = v.parent;
  for (; p && p !== 'host'; p = p.parent) d++;
  return p === 'host' ? d : -1;
}
const within = (r, v) => { for (let p = r; p && p !== 'host'; p = p.parent) if (p === v) return true; return false; };
function tellFeed(v) {
  v.send({ t: 'feed', from: v.parent === 'host' ? 'host' : 'viewer', depth: depthOf(v) });
  for (const k of v.kids) tellFeed(k);
}
function giveDirect(v) {
  v.parent = 'host';
  sig?.send({ t: 'unlink', child: v.sid });
  v.video?.replaceTrack(videoTrack()).catch(() => {});
  if (v.links || v.soundOn) v.audio?.replaceTrack(audioTrack()).catch(() => {});
  tellFeed(v);
}
function linkTo(r, v) {
  v.parent = r; r.kids.add(v);
  v.video?.replaceTrack(null).catch(() => {}); v.audio?.replaceTrack(null).catch(() => {});
  sig?.send({ t: 'link', parent: r.sid, child: v.sid });
  tellFeed(v);
}
function place(v) {
  if (v.parent || !v.authed || v.closed || v.lost) return false;
  const n = direct().length;
  if (!v.links) { if (n >= OLD_DIRECT) return false; giveDirect(v); return true; }
  if (n < DIRECT) { giveDirect(v); return true; }
  let best = null; let bestDepth = Infinity;
  for (const r of watching()) {
    if (!r.relay || r.lost || r.kids.size >= FANOUT || within(r, v)) continue;
    const d = depthOf(r);
    if (d < 0) continue;
    if (d < bestDepth || (d === bestDepth && r.kids.size < best.kids.size)) { best = r; bestDepth = d; }
  }
  if (!best) return false;
  linkTo(best, v);
  return true;
}
/**
 * Takes v out of the tree. Those it passed the picture to are not hung lower
 * down (that would make the tree deeper each time): a viewer from the bottom,
 * who passes it to nobody, takes v's place, and they get it from that viewer.
 */
function takeOut(v) {
  const up = v.parent; const orphans = [...v.kids];
  detach(v); v.kids.clear();
  for (const k of orphans) k.parent = null;
  if (!orphans.length || !up) return;
  let best = null; let bestDepth = -1;
  for (const r of watching()) {
    if (r === v || !r.relay || r.lost || r.kids.size || r.parent === 'host' && up !== 'host') continue;
    const d = depthOf(r);
    if (d > bestDepth && !orphans.some((k) => within(r, k))) { best = r; bestDepth = d; }
  }
  if (!best || (up !== 'host' && (up.closed || within(up, v)))) return;
  detach(best);
  if (up === 'host') giveDirect(best); else linkTo(up, best);
  for (const k of orphans.slice(0, FANOUT)) linkTo(best, k);
}
function detach(v) {
  if (v.parent === 'host') { v.video?.replaceTrack(null).catch(() => {}); v.audio?.replaceTrack(null).catch(() => {}); }
  else v.parent?.kids.delete(v);
  v.parent = null;
}
/** Finds a place for everyone who has none, then sets the picture size for those served directly. */
function placeAll() {
  for (let moved = true; moved;) { moved = false; for (const v of watching()) if (!v.parent && place(v)) moved = true; }
  for (const v of watching()) {
    if (v.parent || v.lost) { v.waiting = false; continue; }
    if (!v.waiting) { v.waiting = true; v.send({ t: 'notice', text: 'So many people are watching that there is no free place to receive the picture. It starts when someone leaves.' }); }
  }
  for (const v of direct()) v.setQuality();
}

const videoTrack = () => screen?.getVideoTracks()[0] || null;
const audioTrack = () => screen?.getAudioTracks()[0] || null;

function newPassword() {
  password = randomPassword(8);
  key = deriveKey(password, salt);
  key.catch(() => {});
  swap($('my-password'), password);
}
function restartClock() { rotateAt = Date.now() + ROTATE_MS; }
/** A new ID and password, when nobody is connected or about to be. */
function rotate() {
  newPassword(); restartClock();
  id = null; render();
  sig?.send({ t: 'share', token }); // without the old ID: the server gives a new one and forgets the old
}

// --- start and stop ---
if (!navigator.mediaDevices?.getDisplayMedia) {
  $('start').disabled = true;
  $('start-error').textContent = 'This browser cannot share its screen. Phones and tablets cannot do it from a browser: use a computer with Chrome, Edge, Firefox or Safari.';
}
$('start').onclick = async () => {
  $('start-error').textContent = '';
  try {
    screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 30, max: 60 } }, audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' });
  } catch (e) {
    if (e.name !== 'NotAllowedError' && e.name !== 'AbortError') $('start-error').textContent = `Could not share the screen: ${e.message}`;
    return;
  }
  const v = videoTrack();
  v.contentHint = 'detail';
  v.onended = () => stop(); // the browser's own "Stop sharing" button
  $('preview').srcObject = new MediaStream([v]);
  token = randomHex(32); salt = randomHex(16); id = null; problem = '';
  newPassword(); restartClock();
  $('idle').hidden = true; $('sharing').hidden = false;
  connectServer();
  render();
};
$('stop').onclick = () => stop();

function stop() {
  if (!screen) return;
  for (const s of [...sessions.values()]) s.close('The other side stopped sharing');
  sig?.send({ t: 'unshare' });
  const old = sig; sig = null; setTimeout(() => old?.close(), 200);
  for (const t of screen.getTracks()) t.stop();
  screen = null; id = null; online = false; chat.length = 0;
  $('preview').srcObject = null; $('log').replaceChildren();
  $('sharing').hidden = true; $('idle').hidden = false;
  $('my-id').textContent = '—'; $('my-password').textContent = '—';
}
window.addEventListener('pagehide', () => {
  for (const s of sessions.values()) s.send({ t: 'bye', reason: 'The other side closed the page' });
  sig?.send({ t: 'unshare' });
});

// --- server ---
function connectServer() {
  const s = sig = new Signaling(serverUrl(location.origin));
  s.on('up', () => s.send(id ? { t: 'share', token, id } : { t: 'share', token }))
    .on('shared', (m) => { online = true; problem = ''; id = m.id; render(); })
    .on('down', () => { online = false; render(); })
    .on('error', (m) => {
      if (m.code === 'rate-limited') { problem = 'The server refused: too many new IDs from this network. Wait a few minutes.'; render(); }
    })
    .on('replaced', () => { online = false; problem = 'This ID was taken over by another tab.'; render(); })
    .on('incoming', (m) => {
      if (!screen) { s.send({ t: 'end', sid: m.sid }); return; }
      if (sessions.size >= MAX_PEOPLE) { s.send({ t: 'end', sid: m.sid, reason: 'full', max: MAX_PEOPLE }); return; }
      sessions.set(m.sid, new Viewer(m.sid, m.ice));
      render();
    })
    .on('signal', (m) => sessions.get(m.sid)?.onSignal(m.data))
    .on('ended', (m) => { const v = sessions.get(m.sid); if (v && (m.reason === 'closed' || v.pc.connectionState !== 'connected')) v.close(); });
}

// --- one person watching ---
class Viewer {
  constructor(sid, ice) {
    Object.assign(this, { sid, authed: false, name: '', since: 0, lastSeen: Date.now(), lost: false, serial: new Serial(), early: [], offers: new Map() });
    Object.assign(this, { parent: null, kids: new Set(), q: 'balanced', links: false, relay: false, soundOn: false, waiting: false });
    const pc = this.pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' });
    pc.onicecandidate = (e) => { if (e.candidate) this.signal({ cand: e.candidate }); };
    pc.ondatachannel = (e) => this.onChannel(e.channel);
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'closed') this.close(); };
    this.authTimer = setTimeout(() => this.close('Timed out waiting for the password'), AUTH_TIMEOUT);
  }
  signal(data) { sig?.send({ t: 'signal', sid: this.sid, data }); }
  send(m) { if (this.control?.readyState === 'open') this.control.send(JSON.stringify(m)); }

  onSignal(data) {
    this.serial.run(async () => {
      const { pc } = this;
      if (data?.sdp) {
        await pc.setRemoteDescription({ type: 'offer', sdp: h264First(tuneOffer(data.sdp)) });
        for (const t of pc.getTransceivers()) {
          t.direction = 'sendonly';
          if (t.receiver.track.kind === 'video') this.video ??= t.sender;
          else this.audio ??= t.sender;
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
      dc.onclose = () => this.close(); // the other tab was closed: shown at once
      const hello = () => { this.nonceH = randomHex(16); this.send({ t: 'hello', v: 1, salt, nonce: this.nonceH, locked: lockout.remaining() }); };
      if (dc.readyState === 'open') hello(); else dc.onopen = hello;
    } else if (dc.label === 'files') {
      this.files = new FileLink(dc, { firstId: 2, onRequest: (m) => this.onFileRequest(m) });
    }
  }

  async onMessage(m) {
    this.lastSeen = Date.now();
    if (!this.authed) { if (m.t === 'auth') await this.authenticate(m); return; }
    switch (m.t) {
      case 'ping':
        if (this.lost) { this.lost = false; render(); }
        if (m.rtt >= 0) this.files?.pacer.sample(m.rtt);
        this.send({ t: 'pong', ts: m.ts }); break;
      case 'quality': if (Object.hasOwn(QUALITY, m.q)) { this.q = m.q; this.setQuality(); } break;
      case 'display': this.send({ t: 'showing', id: 'screen' }); break;
      case 'audio': this.setAudio(!!m.on); break;
      case 'chat':
        if (typeof m.text === 'string') { addChat(this.name, m.text.slice(0, 4000)); if (document.hidden) notify(`Message from ${this.name}`, m.text.slice(0, 200)); }
        break;
      case 'bye': this.close(); break;
      // mouse, keyboard and clipboard: a web page cannot use them for others
    }
  }

  async authenticate(m) {
    if (this.checking) return;
    this.checking = true;
    try {
      const refuse = () => { this.nonceH = randomHex(16); this.send({ t: 'auth-fail', nonce: this.nonceH, locked: lockout.remaining() }); };
      if (lockout.remaining()) return refuse();
      const ctx = { nonceH: this.nonceH, nonceV: String(m.nonce).slice(0, 64), fpH: fingerprints(this.pc.localDescription.sdp), fpV: fingerprints(this.pc.remoteDescription.sdp) };
      const k = await key;
      if (!sameProof(proof(k, 'viewer', ctx), m.proof)) { lockout.fail(); return refuse(); }
      lockout.success();
      if (this.closed || !screen) return;
      clearTimeout(this.authTimer);
      this.authed = true; this.since = Date.now(); this.lastSeen = Date.now();
      this.name = String(m.name || 'Someone').slice(0, 60);
      this.links = m.links === true; this.relay = this.links && m.relay === true;
      const s = videoTrack().getSettings();
      this.send({
        t: 'welcome', proof: proof(k, 'host', ctx), name: 'Shared screen', platform: 'web',
        allowed: { control: false, clipboard: false, files: false, audio: !!audioTrack() },
        inputError: 'This screen is shared from a web browser: you can watch, but not control it.',
        displays: [{ id: 'screen', name: 'Shared screen', primary: true, w: s.width || 0, h: s.height || 0 }], cursor: { css: 'default' },
      });
      placeAll(); // nothing is sent before the password is right
      this.send({ t: 'showing', id: 'screen' });
      notify('BeamDesk', `${this.name} is now watching your screen`);
      render();
    } finally { this.checking = false; }
  }

  /**
   * Picture size and bitrate for a viewer this browser serves itself. Each one
   * costs a separate encode, so with many of them each gets a smaller picture
   * and the whole stays smooth. A viewer that passes it on gets the balanced
   * setting, whatever it asked for, since others see what it receives.
   */
  async setQuality() {
    if (!this.video || this.parent !== 'host') return;
    const crowd = direct().length > DIRECT ? { bitrate: 6e6, height: 720 } : { bitrate: 25e6, height: 1080 };
    const own = QUALITY[this.kids.size ? 'balanced' : this.q];
    const bitrate = Math.min(own.bitrate, crowd.bitrate); const height = Math.min(own.height || Infinity, crowd.height);
    const p = this.video.getParameters();
    if (!p.encodings?.length) return;
    const h = videoTrack()?.getSettings().height || 0;
    p.degradationPreference = 'maintain-resolution';
    Object.assign(p.encodings[0], { maxBitrate: bitrate, maxFramerate: 60, scaleResolutionDownBy: h > height ? h / height : 1 });
    await this.video.setParameters(p).catch(() => {});
  }
  async setAudio(on) {
    const t = audioTrack();
    if (on && !t) { this.send({ t: 'notice', text: 'No sound is shared. Share a tab or the whole screen with "Share audio" ticked.' }); this.send({ t: 'audio-off' }); return; }
    this.soundOn = on;
    // Newer viewers mute it themselves, and others may hear it through them: always sent.
    if (!this.links && this.parent === 'host') await this.audio?.replaceTrack(on ? t : null).catch(() => {});
  }

  async onFileRequest(m) {
    const link = this.files; const { rid } = m;
    if (!this.authed) return;
    if (m.op === 'decline') { this.offers.delete(m.offer); return; }
    const offered = m.op === 'get' && m.offer ? this.offers.get(m.offer) : null;
    if (!offered) { link.fail(rid, m.op === 'get' && m.offer ? 'This file is no longer offered' : 'Files cannot be browsed on a screen shared from a browser'); return; }
    this.offers.delete(m.offer);
    try {
      link.reply(rid, { name: offered.name, size: offered.size });
      await link.stream(rid, { size: offered.size, read: async (o, n) => new Uint8Array(await offered.slice(o, o + n).arrayBuffer()) });
    } catch (e) { link.fail(rid, e.message); }
  }
  offerFile(file) {
    const offer = randomHex(8);
    this.offers.set(offer, file);
    this.files?.send({ op: 'offer', offer, name: file.name, size: file.size });
  }

  /** Called every second: a viewer that went quiet is marked, then dropped. */
  check(now) {
    if (!this.authed) return;
    const quiet = now - this.lastSeen;
    if (quiet > DROP_AFTER) { this.close('The connection was lost'); return; }
    const lost = quiet > LOST_AFTER;
    if (lost !== this.lost) {
      this.lost = lost;
      // Those who get the picture through a viewer that went quiet get it from someone else.
      if (lost && this.parent) takeOut(this); // and back in when it is heard from again
      placeAll();
      render();
    }
  }

  close(reason) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.authTimer);
    this.send({ t: 'bye', reason });
    setTimeout(() => this.pc.close(), 150); // let the goodbye leave first
    sig?.send({ t: 'end', sid: this.sid });
    sessions.delete(this.sid);
    takeOut(this);
    placeAll();
    if (this.authed) {
      this.authed = false;
      addChat(null, `${this.name} disconnected`);
      notify('BeamDesk', `${this.name} stopped watching`);
      if (screen && !watching().length) { newPassword(); restartClock(); } // the password was for that visit only
    }
    render();
  }
}

// --- messages and notifications ---
function addChat(from, text) {
  chat.push({ from, text });
  $('log').append(el('p', { className: from === '' ? 'me' : from === null ? 'note' : '', textContent: from ? `${from}: ${text}` : text }));
  $('log').scrollTop = $('log').scrollHeight;
}
$('say').onsubmit = (e) => {
  e.preventDefault();
  const text = $('say-text').value.trim();
  if (!text) return;
  for (const v of watching()) v.send({ t: 'chat', text });
  addChat('', text); $('say-text').value = '';
};
$('send-file').onclick = () => $('file-input').click();
$('file-input').onchange = (e) => { for (const f of e.target.files) for (const v of watching()) v.offerFile(f); e.target.value = ''; };
let asked = false;
function notify(title, body) {
  if (!document.hidden || !('Notification' in window)) return;
  if (Notification.permission === 'granted') new Notification(title, { body, icon: '/icon.png' });
}
function askToNotify() { if (!asked && 'Notification' in window && Notification.permission === 'default') { asked = true; Notification.requestPermission().catch(() => {}); } }

// --- screen ---
$('copy-id').onclick = (e) => id && copy(e.target, id);
$('copy-password').onclick = (e) => copy(e.target, password);
$('copy-link').onclick = (e) => id && copy(e.target, `${location.origin}/viewer.html#${id}`);

const mmss = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
let shownPeople = '';
function render() {
  if (!screen) return;
  const people = watching(); const joining = sessions.size - people.length;
  const lost = people.filter((v) => v.lost).length;
  const [kind, text] = problem ? ['down', problem]
    : !online ? ['down', 'Server not reachable, retrying…']
      : !id ? ['', 'Getting an ID…']
        : people.length ? ['live', `${people.length === 1 ? '1 person is' : `${people.length} people are`} watching${lost ? `, ${lost} with a lost connection` : ''}`]
          : joining ? ['up', 'Someone is connecting…'] : ['up', 'Ready: waiting for someone to connect'];
  $('state').className = `state ${kind}`; $('state').lastElementChild.textContent = text;
  swap($('my-id'), id ? groups(id) : '—');
  $('copy-id').disabled = $('copy-link').disabled = !id;
  $('clock').textContent = sessions.size ? 'Kept while someone is connected. A new password comes when they leave.' : `New ID and password in ${mmss(rotateAt - Date.now())}`;
  $('talk').hidden = !people.length; $('nobody').hidden = sessions.size > 0;
  // People: rebuilt only when something about them changed.
  const shape = [...sessions.values()].map((v) => `${v.sid}|${v.authed}|${v.lost}`).join(',');
  if (shape === shownPeople) return;
  shownPeople = shape;
  $('people').replaceChildren(...[...sessions.values()].map((v) => {
    const what = !v.authed ? 'Entering the password…' : v.lost ? 'Connection lost, waiting for it to come back…' : `Watching since ${new Date(v.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    return el('li', { className: v.lost ? 'lost' : v.authed ? 'on' : '' }, el('i'),
      el('div', { className: 'grow' }, el('b', { textContent: v.authed ? v.name : 'Someone' }), el('span', { className: 'small soft', textContent: what })),
      el('button', { className: 'danger', textContent: 'Disconnect', onclick: () => v.close('The other side ended the session') }));
  }));
  if (people.length) askToNotify();
}
setInterval(() => {
  if (!screen) return;
  const now = Date.now();
  for (const v of [...sessions.values()]) v.check(now);
  if (sessions.size) restartClock(); // kept while someone is connected or entering the password
  else if (now >= rotateAt && online) rotate();
  render();
}, 1000);
