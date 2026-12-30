// This is a GitHub Pages mirror of the live home page (server/site/site.js),
// kept in sync by hand on each release. It never runs the connection server
// itself - GitHub Pages only serves files - so every link that needs a live
// connection points at the real server instead of this page's own address.
import { mountAd, AD_SLOTS } from './shared/ads.js';
import { Presence, dot, recent } from './shared/presence.js';

const SERVER = 'https://beamdesk-7v2r.onrender.com';
const SERVER_WS = 'wss://beamdesk-7v2r.onrender.com/ws';

const $ = (id) => document.getElementById(id);
const groups = (d) => d.replace(/(\d{3})(?=\d)/g, '$1 ');

mountAd($('ad-box'), AD_SLOTS.home);

$('rid').oninput = (e) => { e.target.value = groups(e.target.value.replace(/\D/g, '').slice(0, 9)); $('err').textContent = ''; };
$('go').onsubmit = (e) => { e.preventDefault(); const id = $('rid').value.replace(/\D/g, ''); if (id.length === 9) location.href = `${SERVER}/viewer.html#${id}`; else $('err').textContent = 'An ID has 9 digits.'; };

// --- computers this browser connected to, green when online ---
let watcher = null;
function showSaved() {
  const list = recent.list();
  $('saved-box').hidden = !list.length;
  if (!list.length) { watcher?.close(); watcher = null; return; }
  if (!watcher) { watcher = new Presence(SERVER_WS); watcher.addEventListener('change', showDots); }
  watcher.watch(list.map((d) => d.id));
  $('saved').replaceChildren(...list.map((d) => {
    const pick = Object.assign(document.createElement('a'), { className: 'pick', href: `${SERVER}/viewer.html#${d.id}`, title: `Connect to ${d.label}` });
    pick.append(dot(watcher.state(d.id)), Object.assign(document.createElement('span'), { className: 'name', textContent: d.label }), Object.assign(document.createElement('span'), { className: 'num', textContent: groups(d.id) }));
    const forget = Object.assign(document.createElement('button'), { type: 'button', className: 'forget', textContent: 'Forget', title: `Remove ${d.label} from this list` });
    forget.onclick = () => { recent.forget(d.id); showSaved(); };
    const li = document.createElement('li');
    li.append(pick, forget); li.dataset.id = d.id;
    return li;
  }));
}
function showDots() { for (const li of $('saved').children) li.querySelector('.dot').replaceWith(dot(watcher?.state(li.dataset.id))); }
showSaved();
// Back from the viewer, the list may have changed.
addEventListener('pageshow', (e) => { if (e.persisted) showSaved(); });

// --- tabs ---
const tabs = [...document.querySelectorAll('[role=tab]')];
function select(tab, focus) {
  for (const t of tabs) { const on = t === tab; t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1; $(t.getAttribute('aria-controls')).hidden = !on; }
  if (focus) tab.focus();
}
tabs.forEach((t, i) => { t.onclick = () => select(t); t.onkeydown = (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) select(tabs[(i + d + tabs.length) % tabs.length], true); }; });
const ua = navigator.userAgent;
const touchMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
select($(/iPhone|iPad/.test(ua) || touchMac ? 'tab-iphone' : /Android/.test(ua) ? 'tab-android' : /Windows/.test(ua) ? 'tab-windows' : 'tab-ubuntu'));

// --- downloads and commands ---
const files = await fetch(`${SERVER}/downloads.json`).then((r) => r.json()).catch(() => ({}));
for (const a of document.querySelectorAll('.get')) {
  const f = files[a.dataset.kind];
  if (!f) { a.textContent = 'Not available right now'; continue; }
  a.href = `${SERVER}/downloads/${f.name}`;
  const size = document.createElement('small'); size.textContent = `${Math.max(0.1, f.size / 1e6).toFixed(f.size < 1e7 ? 1 : 0)} MB`; a.append(size);
}
const server = new URL(SERVER).host;
const deb = files.ubuntu?.name || 'beamdesk_1.3.1_amd64.deb';
const get = `wget -O /tmp/${deb} ${SERVER}/downloads/${deb}`;
const install = `sudo apt install -y /tmp/${deb}`;
const start = `(setsid beamdesk --server=${server} >/dev/null 2>&1 &)`;
const commands = {
  all: `${get}\n${install}\n${start}`,
  installed: `cp "$(xdg-user-dir DOWNLOAD)/${deb}" /tmp/\n${install}\n${start}`,
  get, install, start,
  check: files.ubuntu ? `echo "${files.ubuntu.sha256}  /tmp/${deb}" | sha256sum -c` : '',
  status: 'systemctl --user status beamdesk', address: server,
  uninstall: 'systemctl --user disable --now beamdesk.service 2>/dev/null\nsudo apt remove --purge -y beamdesk\nrm -rf ~/.config/beamdesk',
};
for (const pre of document.querySelectorAll('[data-cmd]')) {
  const text = commands[pre.dataset.cmd];
  const code = document.createElement('code'); code.textContent = text;
  const b = document.createElement('button'); b.textContent = 'Copy';
  b.onclick = async () => {
    try { await navigator.clipboard.writeText(text); } catch { // plain http pages may not use the clipboard API
      const r = document.createRange(); r.selectNodeContents(code); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.execCommand('copy');
    }
    b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500);
  };
  pre.append(code, b);
}
document.querySelector('[data-kind=ubuntu]').addEventListener('click', (e) => { if (e.currentTarget.href) $('after').hidden = false; });
