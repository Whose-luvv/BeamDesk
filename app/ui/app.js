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

showComputers();
tab(location.hash === '#settings' ? 'settings' : 'home');
setInterval(showComputers, 60_000); // "5 min ago" stays right
addEventListener('pageshow', (e) => { if (e.persisted) showComputers(); });
