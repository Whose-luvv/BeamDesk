// The BeamDesk app on phones and tablets: the Android app and the iPhone
// home-screen app open this page. Like the desktop app's home: connect by
// ID, the computers you used before with online dots, and settings.
import { Presence, dot, recent } from './shared/presence.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const groups = (id) => id.replace(/(\d{3})(?=\d)/g, '$1 ');
const android = window.AndroidApp || null;
const has = (fn) => !!android && typeof android[fn] === 'function';
const store = { get: (k, d) => localStorage.getItem(k) ?? d, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const ago = (t) => {
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};
const open = (id) => { location.href = `/viewer.html?app#${id}`; };

// --- server connection and online dots ---
const presence = new Presence(`${location.origin.replace(/^http/, 'ws')}/ws`);
function status(kind, text) { $('status').className = `small ${kind}`; $('status').lastElementChild.textContent = text; }
presence.signaling.on('up', () => status('up', 'Online')).on('down', () => status('down', 'No connection'));
presence.addEventListener('change', showDots);

// --- your computers ---
function showComputers() {
  const list = recent.list();
  presence.watch(list.map((d) => d.id));
  $('empty').hidden = !!list.length;
  $('count').textContent = list.length ? String(list.length) : '';
  $('computers').replaceChildren(...list.map((d) => {
    const saved = has('hasPassword') && android.hasPassword(d.id);
    const pick = el('button', { className: 'pick', type: 'button' }, dot(presence.state(d.id)),
      el('span', { className: 'text' }, el('span', { className: 'name', textContent: d.label }),
        el('span', { className: 'meta', textContent: [groups(d.id), saved ? 'password saved' : '', ago(d.lastUsed)].filter(Boolean).join(' · ') })));
    pick.onclick = () => open(d.id);
    const more = el('button', { className: 'more', type: 'button', textContent: '⋯', title: `More for ${d.label}` });
    more.setAttribute('aria-label', `More for ${d.label}`);
    more.onclick = () => menu(d);
    const li = el('li', {}, pick, more);
    li.dataset.id = d.id;
    return li;
  }));
  $('s-saved').textContent = list.length ? `${list.length} computer${list.length === 1 ? '' : 's'} on this device.` : 'None yet.';
  $('s-clear').disabled = !list.length;
}
function showDots() { for (const li of $('computers').children) li.querySelector('.dot').replaceWith(dot(presence.state(li.dataset.id))); }

function menu(d) {
  $('menu-title').textContent = d.label; $('menu-id').textContent = groups(d.id);
  $('menu-password').hidden = !(has('hasPassword') && android.hasPassword(d.id));
  $('menu').onclose = () => {
    const v = $('menu').returnValue;
    if (v === 'connect') open(d.id);
    else if (v === 'rename') rename(d);
    else if (v === 'password') { android.forgetPassword(d.id); showComputers(); }
    else if (v === 'forget') { recent.forget(d.id); if (has('forgetPassword')) android.forgetPassword(d.id); showComputers(); }
  };
  $('menu').returnValue = ''; $('menu').showModal();
}
function rename(d) {
  $('rename-input').value = d.label;
  $('rename').onclose = () => {
    const name = $('rename-input').value.trim();
    if ($('rename').returnValue === 'save' && name) { recent.rename(d.id, name); showComputers(); }
  };
  $('rename').returnValue = ''; $('rename').showModal(); $('rename-input').select();
}

// --- connect by ID ---
$('remote-id').oninput = (e) => { e.target.value = groups(e.target.value.replace(/\D/g, '').slice(0, 9)); $('connect-error').textContent = ''; };
$('connect').onsubmit = (e) => {
  e.preventDefault();
  const id = $('remote-id').value.replace(/\D/g, '');
  if (id.length !== 9) { $('connect-error').textContent = 'An ID has 9 digits.'; return; }
  open(id);
};

// --- tabs ---
function tab(name) {
  for (const b of document.querySelectorAll('.tabs button')) b.toggleAttribute('aria-current', b.dataset.tab === name);
  if (document.querySelector('.tabs button[aria-current]')) document.querySelector('.tabs button[aria-current]').setAttribute('aria-current', 'page');
  $('tab-home').hidden = name !== 'home'; $('tab-settings').hidden = name !== 'settings';
  history.replaceState(null, '', name === 'home' ? location.pathname : '#settings');
  window.scrollTo(0, 0);
}
for (const b of document.querySelectorAll('.tabs button')) b.onclick = () => tab(b.dataset.tab);
window.beamdeskBack = () => { if (!$('tab-settings').hidden) { tab('home'); return true; } return false; }; // Android's Back key

// --- settings ---
const defaultName = android ? 'Android device' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Phone';
$('s-name').value = store.get('beamdesk-name', '');
$('s-name').placeholder = defaultName;
$('s-name').onchange = (e) => store.set('beamdesk-name', e.target.value.trim().slice(0, 60));
$('s-quality').value = store.get('quality', 'balanced');
$('s-quality').onchange = (e) => store.set('quality', e.target.value);
$('s-view').value = store.get('view', 'fit') === '1' ? '1' : 'fit';
$('s-view').onchange = (e) => store.set('view', e.target.value);
$('s-server').textContent = has('server') ? android.server() : location.origin;
$('s-server-change').hidden = !has('changeServer');
$('s-server-change').onclick = () => android.changeServer();
$('s-clear').onclick = () => { for (const d of recent.list()) { recent.forget(d.id); if (has('forgetPassword')) android.forgetPassword(d.id); } showComputers(); };
$('s-about').textContent = `BeamDesk${has('version') ? ` ${android.version()}` : ''} for ${android ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone and iPad' : 'phones and tablets'}. Free, no account.`;

// --- updates (Android): a newer app on the server must be installed to go on ---
const versionOf = (name) => (/^beamdesk_(\d+)\.(\d+)\.(\d+)\.apk$/.exec(String(name || '')) || []).slice(1).map(Number);
const newer = (a, b) => { for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0); return false; };
async function checkUpdate() {
  if (!android || $('update').open) return; // already offered, maybe installing
  const file = await fetch('/downloads.json', { cache: 'no-store' }).then((r) => r.json()).then((d) => d.android).catch(() => null);
  const latest = versionOf(file?.name);
  // Apps before 1.1.0 cannot say their version: they are older than any offered.
  const mine = has('version') ? android.version().split('.').map(Number) : [0, 0, 0];
  if (latest.length !== 3 || !newer(latest, mine)) return;
  $('update-text').textContent = `Version ${latest.join('.')} is ready. Update to keep using BeamDesk.${has('version') ? ` You have version ${android.version()}.` : ''}`;
  $('update-go').onclick = () => startUpdate(file);
  if (!$('update').open) $('update').showModal();
}
function updateFailed(error) {
  $('update-error').textContent = error; $('update-error').hidden = false;
  $('update-go').disabled = false; $('update-go').textContent = 'Try again';
}
window.beamdeskUpdateDone = (error) => {
  if (error) { updateFailed(error); return; }
  // Android installs it now (confirming once, the first time) and BeamDesk opens again.
  $('update-go').textContent = 'Installing…';
  $('update-note').textContent = 'BeamDesk closes for a moment and opens again in the new version. If Android asks, tap Update.';
};
async function startUpdate(file) {
  $('update-error').hidden = true; $('update-go').disabled = true; $('update-go').textContent = 'Downloading…';
  if (has('installUpdate')) { android.installUpdate(file.name, file.sha256); return; }
  // Apps before this one: save the new app to Downloads, to open from there.
  try {
    if (!has('open')) throw new Error('no save');
    const bytes = new Uint8Array(await (await fetch(`/downloads/${encodeURIComponent(file.name)}`, { cache: 'no-store' })).arrayBuffer());
    const h = android.open(file.name);
    if (!h) throw new Error('no save');
    for (let i = 0; i < bytes.length; i += 48 * 1024) {
      let bin = ''; for (const b of bytes.subarray(i, i + 48 * 1024)) bin += String.fromCharCode(b);
      if (!android.write(h, btoa(bin))) { android.close(h, false); throw new Error('no save'); }
    }
    android.close(h, true);
    $('update-go').disabled = false; $('update-go').textContent = 'Saved to Downloads';
    $('update-note').textContent = `This older app cannot install by itself: open ${file.name} from your Downloads (or the notification) and tap Install, once. From then on, updates take one tap.`;
  } catch {
    $('update-go').disabled = false; $('update-go').textContent = 'Try again';
    $('update-note').textContent = `Download ${location.origin}/downloads/${file.name} in your browser and open it to install.`;
  }
}
$('update').addEventListener('cancel', (e) => e.preventDefault()); // Back does not skip it
// At start, when the app comes back to the front, and when it reconnects to
// the server (a deploy restarts the server: a new build is likely out).
let lastCheck = 0;
const checkSoon = () => { if (Date.now() - lastCheck > 20_000) { lastCheck = Date.now(); checkUpdate(); } };
checkSoon();
presence.signaling.on('up', checkSoon);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkSoon(); });

showComputers();
tab(location.hash === '#settings' ? 'settings' : 'home');
setInterval(showComputers, 60_000); // "5 min ago" stays right
addEventListener('pageshow', (e) => { if (e.persisted) showComputers(); });
