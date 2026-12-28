import { ViewerSession } from './shared/session.js';
import { serverUrl } from './shared/signaling.js';
import { View } from './view.js';
import { setupTouch } from './touch.js';
import { mountAd, AD_SLOTS } from './shared/ads.js';
import { Presence, dot, recent } from './shared/presence.js';

// Runs in the app (window.native is set) and as a plain web page from the server.
const native = window.native || null;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const stage = $('stage'); const video = $('screen');
const isMac = /Mac/.test(navigator.platform);

// Opened from the phone app (app.html): closing goes back there.
const fromApp = !native && new URLSearchParams(location.search).has('app');
const home = fromApp ? '/app.html' : '/';
const myName = (!native && localStorage.getItem('beamdesk-name')) || (window.AndroidApp ? 'Android device' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Web browser');
let params = native ? await native.params() : { id: '', password: '', server: location.origin, name: myName, label: '' };
// The Android app keeps passwords in its own private storage, as the desktop app does.
const keeper = !native && typeof window.AndroidApp?.savePassword === 'function' ? window.AndroidApp : null;
const view = new View(stage, $('canvas'), video);
let session = null; let allowed = {}; let usedPassword = null; let dir = null;
let readClip = native ? native.readClipboard : () => navigator.clipboard?.readText?.() ?? Promise.resolve('');
const writeClip = native ? native.writeClipboard : (t) => (window.AndroidApp ? window.AndroidApp.writeClipboard(t) : navigator.clipboard?.writeText?.(t));
const android = window.AndroidApp || null; // set inside the Android app
if (android) readClip = async () => android.readClipboard();
else if (navigator.userAgent.includes('Firefox')) readClip = () => Promise.resolve(''); // would show a paste prompt each time

// --- connecting ---
function cover(title, text, { id = false, password = false, code = false, go = null, cancel = native ? 'Close' : null } = {}) {
  $('cover').hidden = false;
  $('cover-title').textContent = title; $('cover-text').textContent = text;
  $('ask-id').hidden = !id; $('ask-password').hidden = !password; $('ask-code').hidden = !code; $('remember-row').hidden = !native && !keeper;
  $('cover-go').hidden = !go; $('cover-go').textContent = go || '';
  $('cover-cancel').hidden = !cancel; $('cover-cancel').textContent = cancel || '';
  $('cover-card').classList.toggle('busy', !go); // still working on it
  if (!id) hideSaved();
  if (id) $('id-input').focus(); else if (password) $('password').focus(); else if (code) $('code').focus(); else if (go) $('cover-go').focus();
}
let onGo = () => {};
$('cover-card').onsubmit = (e) => { e.preventDefault(); onGo(); };
$('cover-cancel').onclick = () => { session?.close(); if (native) native.close(); else if (fromApp) location.href = home; else askId(); };
$('cover-close').onclick = () => { session?.close(); if (native) native.close(); else location.href = home; };

function askId() {
  cover('Connect to a computer', 'Enter the ID shown in BeamDesk on the other computer.', { id: true, go: 'Connect', cancel: null });
  onGo = () => {
    const id = $('id-input').value.replace(/\D/g, '');
    if (id.length !== 9) { $('cover-text').textContent = 'An ID has 9 digits.'; return; }
    params = { ...params, id, label: recent.list().find((d) => d.id === id)?.label || id }; connect();
  };
  showSaved();
}

// --- computers this browser connected to, with online dots ---
let watcher = null;
function showSaved() {
  const list = native ? [] : recent.list();
  $('saved-box').hidden = !list.length;
  if (!list.length) { hideSaved(); return; }
  if (!watcher) {
    try { watcher = new Presence(serverUrl(params.server)); watcher.addEventListener('change', showDots); } catch { watcher = null; }
  }
  watcher?.watch(list.map((d) => d.id));
  $('saved').replaceChildren(...list.map((d) => {
    const pick = el('button', { type: 'button', className: 'pick', title: `Connect to ${d.label}` },
      dot(watcher?.state(d.id)), el('span', { className: 'name', textContent: d.label }), el('span', { className: 'num', textContent: groups(d.id) }));
    pick.onclick = () => { params = { ...params, id: d.id, label: d.label }; connect(); };
    const forget = el('button', { type: 'button', className: 'forget', textContent: 'Forget', title: `Remove ${d.label} from this list` });
    forget.onclick = () => { recent.forget(d.id); showSaved(); };
    const li = el('li', {}, pick, forget);
    li.dataset.id = d.id;
    return li;
  }));
}
function showDots() { for (const li of $('saved').children) li.querySelector('.dot').replaceWith(dot(watcher?.state(li.dataset.id))); }
function hideSaved() { $('saved-box').hidden = true; watcher?.close(); watcher = null; }
const groups = (id) => id.replace(/(\d{3})(?=\d)/g, '$1 ');
function askPassword({ wrong, locked }) {
  if (locked) {
    cover('Locked', `Too many wrong passwords. Try again in ${Math.ceil(locked / 60000)} min.`, { password: true, go: 'Try again' });
  } else if (params.password && !wrong) {
    usedPassword = params.password; params.password = ''; session.login(usedPassword); return;
  } else {
    if (wrong) { native?.badPassword(); keeper?.forgetPassword(params.id); }
    cover(params.label || params.id, wrong ? 'That password is not right. One-time passwords change after every session.' : 'Enter the password shown on the other computer.', { password: true, go: 'Connect' });
    $('password').select();
    if (wrong && !matchMedia('(prefers-reduced-motion: reduce)').matches) $('cover-card').animate({ transform: ['none', 'translateX(-9px)', 'translateX(8px)', 'translateX(-5px)', 'translateX(3px)', 'none'] }, 380);
  }
  onGo = () => { const p = $('password').value.trim(); if (p) { usedPassword = p; session.login(p); } };
}

// Two-factor authentication: after the password, a code from the app.
function askCode({ wrong, used, locked }) {
  if (locked) {
    cover('Locked', `Too many wrong attempts. Try again in ${Math.ceil(locked / 60000)} min.`, { go: 'Try again', cancel: native ? 'Close' : 'Back' });
    onGo = connect; return;
  }
  cover(params.label || params.id, used ? 'That code was just used. Wait for the next code in the app (a new one comes every 30 seconds).' : wrong ? 'That code is not right. Enter the newest code, or a backup code.' : 'This computer uses two-factor authentication. Enter the 6-digit code from your authenticator app.', { code: true, go: 'Verify' });
  $('code').value = '';
  if (wrong && !matchMedia('(prefers-reduced-motion: reduce)').matches) $('cover-card').animate({ transform: ['none', 'translateX(-9px)', 'translateX(8px)', 'translateX(-5px)', 'translateX(3px)', 'none'] }, 380);
  onGo = () => { const c = $('code').value.trim(); if (c) session.sendCode(c); };
}
$('code').oninput = (e) => {
  const d = e.target.value.replace(/\D/g, '');
  // Six digits: send at once, like phone apps do. Backup codes have letters.
  if (/^\d{6}$/.test(d) && d.length === e.target.value.replace(/\s/g, '').length) { e.target.value = `${d.slice(0, 3)} ${d.slice(3)}`; onGo(); }
};

function connect() {
  if (keeper && !params.password) params.password = keeper.password(params.id) || '';
  resetInput();
  for (const id of ['list', 'transfers', 'log']) $(id).replaceChildren();
  dir = null; $('audio').srcObject = null; $('audio').muted = true; setPressed('sound', false);
  const s = session = new ViewerSession({ server: serverUrl(params.server), id: params.id, name: params.name });
  if (new URLSearchParams(location.search).has('relay')) s.relayOnly = true;
  const mine = (fn) => (d) => { if (s === session) fn(d); };
  s.on('state', mine(({ state, text }) => {
    if (state === 'connected') { $('cover').hidden = true; stage.focus(); return; }
    if (state === 'ended') {
      $('bar').hidden = true; $('ad-box').hidden = true; showPanel(null); openMenu(null);
      leaveFullscreen();
      cover('Not connected', text, { go: 'Reconnect', cancel: native ? 'Close' : 'Back' });
      onGo = connect; return;
    }
    cover(params.label || params.id, text, { cancel: 'Cancel' });
  })).on('source', mine(() => { video.srcObject = s.videoStream; $('audio').srcObject = s.audioStream; video.play().catch(() => {}); $('audio').play().catch(() => {}); }))
    .on('need-password', mine(askPassword)).on('need-code', mine(askCode)).on('welcome', mine(welcome)).on('message', mine(onMessage))
    .on('clipboard', mine((text) => { lastClip = text; Promise.resolve(writeClip(text)).catch(() => notice('Click into the page to receive the remote clipboard.')); }))
    .on('files', mine(onFileMessage));
  cover(params.label || params.id, 'Contacting the server…', { cancel: 'Cancel' });
}

function welcome(m) {
  const label = params.label && params.label !== params.id ? params.label : m.name;
  $('bar').hidden = false; $('peer').textContent = label; document.title = `${label} - BeamDesk`;
  native?.setTitle(label);
  native?.connected({ label: m.name, password: $('remember').checked ? usedPassword : null });
  if (!native) recent.remember(params.id, recent.list().find((d) => d.id === params.id)?.label || label);
  if (keeper && $('remember').checked && usedPassword) keeper.savePassword(params.id, usedPassword);
  params.password = usedPassword; $('password').value = '';
  video.srcObject = session.videoStream; $('audio').srcObject = session.audioStream;
  video.play().catch(() => {});
  setAllowed(m.allowed); setDisplays(m.displays); setCursor(m.cursor);
  mountAd($('ad-box'), AD_SLOTS.viewer); // a real browser tab only - never the installed apps
  if (m.inputError && !m.allowed.control) notice('You can watch, but this computer does not accept remote control.');
  const q = localStorage.getItem('quality') || 'balanced';
  $('quality').value = q; session.send({ t: 'quality', q });
  const codec = localStorage.getItem('codec'); // no button for this: set it from the console to experiment
  if (codec) session.send({ t: 'codec', c: codec });
  lastClip = null; pushClipboard();
}
function setAllowed(a) {
  allowed = a;
  // A watch-only screen (shared from a browser) gets no buttons for input.
  $('keys-button').hidden = !a.control; $('sound').hidden = !a.audio; $('files-toggle').hidden = !a.files;
  $('view-only-row').hidden = !a.control;
  if (!a.control) { touch.setKeyboard(false); $('keyboard').hidden = true; }
  if (!a.files && !$('files').hidden) showPanel(null);
  applyCursor();
}
function setDisplays(list) {
  $('display').hidden = list.length < 2;
  const cur = $('display').value;
  $('display').replaceChildren(...list.map((d, i) => el('option', { value: d.id, textContent: `${i + 1}: ${d.name} (${d.w}×${d.h})` })));
  $('display').value = list.some((d) => d.id === cur) ? cur : (list.find((d) => d.primary) || list[0])?.id;
}
function onMessage(m) {
  switch (m.t) {
    case 'cursor': setCursor(m); break;
    case 'pointer': showGhost(m); break;
    case 'allowed': setAllowed(m.allowed); break;
    case 'displays': setDisplays(m.displays); break;
    case 'showing': $('display').value = m.id; break;
    case 'notice': notice(m.text); break;
    case 'audio-off': setPressed('sound', false); $('audio').muted = true; break;
    case 'chat': addChat(m.text, false); showPanel('chat', false); break;
  }
}
let noticeTimer;
function notice(text) { $('notice').textContent = text; $('notice').hidden = false; clearTimeout(noticeTimer); noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 6000); }

// --- pointer ---
// The remote pointer is left out of the video. One white pointer is drawn
// here instead, in the shape the remote one has (arrow, text, hand...): it
// follows the local mouse with no delay, and the remote pointer when that
// moves by itself or on touch screens. The local system pointer is hidden
// over the remote screen while the mouse controls it.
const svg = (body, w = 24) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${w}" viewBox="0 0 24 24" fill="#fff" stroke="#fff" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`)}`;
const dbl = 'M4 12h16M4 12l3.5-3.5M4 12l3.5 3.5M20 12l-3.5-3.5M20 12l-3.5 3.5';
const SHAPES = {
  default: [svg('<path stroke="none" d="M4.5 2.2v17.6l4.7-4.5 3.2 7 3.1-1.4-3.2-6.9h6.4z"/>'), 4.5, 2.2],
  text: [svg('<path fill="none" stroke-width="2.4" d="M8.5 3.5h7M8.5 20.5h7M12 3.5v17"/>'), 12, 12],
  pointer: [svg('<path stroke="none" d="M9.3 3.6a1.7 1.7 0 0 1 3.4 0v6.6l.3-.1a1.6 1.6 0 0 1 3 .7v.4a1.6 1.6 0 0 1 2.9.9v.5a1.5 1.5 0 0 1 2.6 1v3.7c0 3.5-2.7 5.9-6 5.9h-1.6c-2 0-3.5-.9-4.8-2.5L4.3 15a1.7 1.7 0 0 1 2.5-2.2l2.5 2.4z"/>'), 11, 2.4],
  grab: [svg('<path stroke="none" d="M7 9.5a1.6 1.6 0 0 1 3.2 0V8a1.6 1.6 0 0 1 3.2 0v.6a1.6 1.6 0 0 1 3.2.2v1a1.5 1.5 0 0 1 3 .4v5.3c0 3.6-2.7 6-6 6h-1.4c-2.2 0-3.8-1-5-2.7l-2.9-4.3a1.6 1.6 0 0 1 2.6-1.9L7 14z"/>'), 12, 12],
  wait: [svg('<circle cx="12" cy="12" r="8" fill="none" stroke-width="3" stroke-dasharray="36 14"/>'), 12, 12, true],
  crosshair: [svg('<path fill="none" stroke-width="2.2" d="M12 3v7M12 14v7M3 12h7M14 12h7"/>'), 12, 12],
  move: [svg(`<path fill="none" stroke-width="2.2" d="${dbl}M12 4v16M12 4L8.5 7.5M12 4l3.5 3.5M12 20l-3.5-3.5M12 20l3.5-3.5"/>`), 12, 12],
  'not-allowed': [svg('<circle cx="12" cy="12" r="8" fill="none" stroke-width="2.6"/><path stroke-width="2.6" d="M6.5 17.5l11-11"/>'), 12, 12],
  'ew-resize': [svg(`<path fill="none" stroke-width="2.4" d="${dbl}"/>`), 12, 12],
  'ns-resize': [svg(`<path fill="none" stroke-width="2.4" transform="rotate(90 12 12)" d="${dbl}"/>`), 12, 12],
  'nwse-resize': [svg(`<path fill="none" stroke-width="2.4" transform="rotate(45 12 12)" d="${dbl}"/>`), 12, 12],
  'nesw-resize': [svg(`<path fill="none" stroke-width="2.4" transform="rotate(-45 12 12)" d="${dbl}"/>`), 12, 12],
  help: [svg('<path stroke="none" d="M3 1.8v15.8l4.2-4 2.9 6.3 2.8-1.3-2.9-6.2h5.8z"/><path fill="none" stroke-width="2" d="M15.5 15.2a2.6 2.6 0 1 1 3.6 2.4c-.8.3-1.1.8-1.1 1.6"/><circle cx="18" cy="22" r="1.1" stroke="none"/>'), 3, 1.8],
};
const ALIAS = { progress: 'wait', grabbing: 'grab', 'all-scroll': 'move', 'col-resize': 'ew-resize', 'row-resize': 'ns-resize', 'vertical-text': 'text', cell: 'crosshair', 'context-menu': 'default', alias: 'default', copy: 'default', 'no-drop': 'not-allowed', 'e-resize': 'ew-resize', 'w-resize': 'ew-resize', 'n-resize': 'ns-resize', 's-resize': 'ns-resize', 'ne-resize': 'nesw-resize', 'sw-resize': 'nesw-resize', 'nw-resize': 'nwse-resize', 'se-resize': 'nwse-resize' };
let cursor = { css: 'default' }; let kind = ''; // '' so the first shape is always drawn
function setCursor(c) { cursor = c || { css: 'default' }; applyCursor(); }
// A cursor that came as a picture (no name: a Chrome-based app, a custom one)
// is drawn in its own outline, painted white like the others.
let pictureFor = ''; let pictureReady = '';
function whiten({ url, hx = 0, hy = 0 }) {
  if (url === pictureFor) return;
  pictureFor = url;
  const img = new Image();
  img.onload = () => {
    if (pictureFor !== url || !img.naturalWidth) return;
    const w = img.naturalWidth; const h = img.naturalHeight; const s = 24 / Math.max(w, h);
    const c = document.createElement('canvas'); c.width = 24; c.height = 24;
    const g = c.getContext('2d'); g.drawImage(img, 0, 0, w * s, h * s);
    g.globalCompositeOperation = 'source-in'; g.fillStyle = '#fff'; g.fillRect(0, 0, 24, 24);
    SHAPES.picture = [c.toDataURL('image/png'), hx * s, hy * s]; pictureReady = url;
    if (cursor.url === url) { kind = ''; applyCursor(); }
  };
  img.src = url;
}
function applyCursor() {
  const name = ALIAS[cursor.css] || cursor.css;
  if (cursor.url) whiten(cursor);
  const next = cursor.css === 'none' ? 'none'
    : cursor.url ? (pictureReady === cursor.url ? 'picture' : kind || 'default') // drawn once painted
      : SHAPES[name] ? name : 'default';
  const p = $('pointer');
  if (next !== kind) {
    kind = next;
    if (SHAPES[kind]) {
      const [url, hx, hy, spin] = SHAPES[kind];
      $('pointer-img').src = url; p.style.setProperty('--hx', `${hx}px`); p.style.setProperty('--hy', `${hy}px`);
      p.classList.toggle('spin', !!spin);
      p.classList.remove('changed'); void p.offsetWidth; p.classList.add('changed');
    }
  }
  p.dataset.kind = kind; p.style.visibility = kind === 'none' ? 'hidden' : '';
  // While the mouse drives the remote pointer, the white one is the only one.
  stage.style.cursor = allowed.control && !$('view-only').checked ? 'none' : 'default';
}
// The mouse left the remote screen: so does the pointer it was driving.
stage.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch' && performance.now() - localAt < 400) { $('pointer').hidden = true; localAt = 0; } });
$('pointer').addEventListener('animationend', (e) => { if (e.animationName === 'pointer-pop') $('pointer').classList.remove('changed'); });
let movingTimer = null; let localAt = 0;
function placePointer(x, y) {
  const p = $('pointer'); const [, hx = 4.5, hy = 2.2] = SHAPES[kind] || [];
  p.hidden = x < 0 || y < 0 || x > 1 || y > 1;
  p.style.transform = `translate(${x * view.width - hx}px, ${y * view.height - hy}px)`;
  p.classList.add('moving'); clearTimeout(movingTimer);
  movingTimer = setTimeout(() => p.classList.remove('moving'), 140);
}
// The remote pointer moved: shown unless the local mouse is driving it.
function showGhost({ x, y }) { if (performance.now() - localAt > 400) placePointer(x, y); }
const point = (e) => view.point(e.clientX, e.clientY);

const MOVE_GAP = 4; // ms; up to 250 positions a second
let moveAt = 0; let moveTimer = null; let moveNext = null;
const down = new Set(); const keys = new Map();
const canControl = () => session?.authed && session.connected && allowed.control && !$('view-only').checked;
function sendMove() { clearTimeout(moveTimer); moveTimer = null; if (moveNext && canControl()) { session.move(...moveNext); moveAt = performance.now(); } moveNext = null; }
stage.addEventListener('onpointerrawupdate' in window ? 'pointerrawupdate' : 'pointermove', (e) => {
  if (e.pointerType !== 'touch') view.follow(e.clientX, e.clientY);
  if (!canControl() || e.pointerType === 'touch') return;
  moveNext = point(e);
  localAt = performance.now(); placePointer(...moveNext);
  const wait = MOVE_GAP - (performance.now() - moveAt);
  if (wait <= 0) sendMove(); else moveTimer ??= setTimeout(sendMove, wait);
});
// A mouse is followed through mouse events, because pointer events do not report
// a second button; touch and pen go through pointer events.
function press(e) {
  e.preventDefault(); stage.focus();
  if (!canControl() || e.button > 4 || down.has(e.button)) return;
  moveNext = null; down.add(e.button); session.button(e.button, 1, ...point(e));
}
function lift(e) { if (!down.delete(e.button)) return; moveNext = null; session?.button(e.button, 0, ...point(e)); }
stage.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') return; if (e.isTrusted) stage.setPointerCapture(e.pointerId); if (e.pointerType !== 'mouse') press(e); });
stage.addEventListener('pointerup', (e) => { if (e.pointerType === 'pen') lift(e); });
stage.addEventListener('mousedown', press);
window.addEventListener('mouseup', lift);
stage.addEventListener('pointercancel', releaseAll);
stage.addEventListener('contextmenu', (e) => e.preventDefault());
stage.addEventListener('auxclick', (e) => e.preventDefault());
stage.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!canControl()) return;
  const k = [1, 100 / 3, 800][e.deltaMode];
  session.wheel(e.deltaX * k, e.deltaY * k, ...point(e));
}, { passive: false });

// --- keyboard ---
const LOCAL = {
  KeyF: () => toggleFullscreen(), Digit0: () => setView('fit'), Digit1: () => setView(1),
  Equal: () => zoomBy(1), NumpadAdd: () => zoomBy(1), Minus: () => zoomBy(-1), NumpadSubtract: () => zoomBy(-1),
  KeyV: () => $('view-only').click(),
};
stage.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.altKey && LOCAL[e.code]) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) { releaseAll(); LOCAL[e.code](); } return; }
  e.preventDefault(); e.stopPropagation();
  if (!canControl() || !e.code) return;
  // Windows reports AltGr as Ctrl + Alt; only the AltGr part is real.
  if (e.code === 'AltRight' && keys.has('ControlLeft') && e.timeStamp - keys.get('ControlLeft') < 3) { keys.delete('ControlLeft'); session.key('ControlLeft', 0); }
  if (!keys.has(e.code)) keys.set(e.code, e.timeStamp);
  session.key(e.code, 1);
});
stage.addEventListener('keyup', (e) => {
  e.preventDefault();
  if (keys.delete(e.code)) session?.key(e.code, 0);
  // macOS never reports keys released while Command is held.
  if (isMac && e.code.startsWith('Meta')) releaseAll();
});
function releaseAll() { if (keys.size || down.size) session?.send({ t: 'release' }); resetInput(); }
function resetInput() { keys.clear(); down.clear(); moveNext = null; }
stage.addEventListener('blur', releaseAll);
window.addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
const COMBOS = {
  'Ctrl+Alt+Del': 'ControlLeft AltLeft Delete', 'Ctrl+Shift+Esc': 'ControlLeft ShiftLeft Escape', 'Alt+Tab': 'AltLeft Tab', 'Alt+F4': 'AltLeft F4',
  'Super / Win': 'MetaLeft', 'Win+D desktop': 'MetaLeft KeyD', 'Win+L lock': 'MetaLeft KeyL', 'Win+R run': 'MetaLeft KeyR', 'Win+E files': 'MetaLeft KeyE', 'Win+Tab': 'MetaLeft Tab',
  'Win+← snap': 'MetaLeft ArrowLeft', 'Win+→ snap': 'MetaLeft ArrowRight', 'Win+↑ maximise': 'MetaLeft ArrowUp', 'Win+↓ restore': 'MetaLeft ArrowDown',
  'Print Screen': 'PrintScreen', 'Alt+Print Screen': 'AltLeft PrintScreen', 'Ctrl+Alt+T terminal': 'ControlLeft AltLeft KeyT', 'Alt+F2 command': 'AltLeft F2', 'Ctrl+Esc': 'ControlLeft Escape', 'Esc': 'Escape',
  'Copy': 'ControlLeft KeyC', 'Paste': 'ControlLeft KeyV', 'Cut': 'ControlLeft KeyX', 'Select all': 'ControlLeft KeyA', 'Undo': 'ControlLeft KeyZ', 'Redo': 'ControlLeft ShiftLeft KeyZ', 'Find': 'ControlLeft KeyF', 'Save': 'ControlLeft KeyS',
  'Menu key': 'ContextMenu', 'Caps Lock': 'CapsLock', 'Num Lock': 'NumLock', 'Insert': 'Insert',
};
function pressCombo(codes) {
  if (!canControl()) return;
  for (const c of codes) session.key(c, 1);
  setTimeout(() => { for (const c of [...codes].reverse()) session.key(c, 0); }, 40); // some programs miss instant taps
}
const comboButton = (label, codes) => el('button', { textContent: label, onclick: () => { openMenu(null); pressCombo(codes.split(' ')); stage.focus(); } });
$('combos').append(...Object.entries(COMBOS).map(([l, c]) => comboButton(l, c)));
$('fkeys').append(...Array.from({ length: 12 }, (_, i) => comboButton(`F${i + 1}`, `F${i + 1}`)));
$('type-clipboard').onclick = async () => {
  openMenu(null); stage.focus();
  const text = await Promise.resolve(readClip()).catch(() => '');
  if (!text) { notice('Your clipboard has no text, or the browser did not allow reading it.'); return; }
  if (canControl()) session.send({ t: 'text', s: text.slice(0, 5000) });
};

// --- view ---
function setView(mode) {
  view.set(mode);
  localStorage.setItem('view', String(mode));
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-checked', String(b.dataset.view === String(mode)));
}
const zoomBy = (d) => setView(view.step(d));
view.onchange = () => { $('zoom').textContent = `${Math.round(view.scale * 100)}%`; };
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => { setView(Number(b.dataset.view) || b.dataset.view); stage.focus(); };
$('zoom-in').onclick = () => zoomBy(1); $('zoom-out').onclick = () => zoomBy(-1);
{ const v = localStorage.getItem('view') || 'fit'; setView(Number(v) || v); }
$('smooth').onchange = (e) => { video.style.imageRendering = e.target.checked ? 'auto' : 'pixelated'; };
$('view-only').onchange = () => { releaseAll(); applyCursor(); if ($('view-only').checked) notice('View only: your mouse and keyboard are not sent. Ctrl+Alt+V turns this off.'); };
$('screenshot').onclick = async () => {
  const c = new OffscreenCanvas(video.videoWidth, video.videoHeight); c.getContext('2d').drawImage(video, 0, 0);
  const blob = await c.convertToBlob({ type: 'image/png' });
  const sink = await openSink(`BeamDesk ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.png`);
  await sink.write(new Uint8Array(await blob.arrayBuffer())); await sink.close(true);
  notice('Screenshot saved to Downloads.');
};
// Plain menus instead of the popover API, which older phones do not have.
function openMenu(id) {
  for (const b of document.querySelectorAll('[data-menu]')) {
    const m = $(b.dataset.menu); const on = b.dataset.menu === id;
    m.hidden = !on; b.setAttribute('aria-expanded', String(on));
    if (!on) continue;
    const r = b.getBoundingClientRect();
    m.style.top = `${r.bottom + 6}px`; m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
  }
}
for (const b of document.querySelectorAll('[data-menu]')) b.onclick = () => openMenu($(b.dataset.menu).hidden ? b.dataset.menu : null);
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu, [data-menu]')) openMenu(null); }, true);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && e.target.closest('.menu, [data-menu]')) { openMenu(null); stage.focus(); } });

// --- touch ---
const touch = setupTouch({
  stage, view, canControl, mayControl: () => !!allowed.control, softkeys: $('softkeys'), softInput: $('soft-input'), keyboardButton: $('keyboard'),
  move: (x, y) => { session.move(x, y); showGhost({ x, y }); }, button: (b, d, x, y) => session.button(b, d, x, y), wheel: (dx, dy, x, y) => session.wheel(dx, dy, x, y),
  key: (c, d) => session.key(c, d), text: (s) => session.send({ t: 'text', s }), setView,
});

// A way to close the phone keyboard from any text box: many phones have no key for it.
const coarse = matchMedia('(pointer: coarse)');
const typing = (e) => e && e !== $('soft-input') && (e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && !['checkbox', 'file', 'button', 'submit'].includes(e.type)));
function placeDown() {
  const b = $('kb-down');
  b.hidden = !(coarse.matches && typing(document.activeElement));
  if (b.hidden) return;
  // Just above the text box, so it covers neither the box nor its buttons.
  const r = document.activeElement.getBoundingClientRect();
  b.style.top = `${r.top > 70 ? r.top - 58 : r.bottom + 10}px`;
}
document.addEventListener('focusin', placeDown); document.addEventListener('focusout', () => setTimeout(placeDown, 50));
window.visualViewport?.addEventListener('resize', placeDown);
$('kb-down').addEventListener('pointerdown', (e) => e.preventDefault()); // the text box keeps focus until the click
$('kb-down').onclick = () => { document.activeElement?.blur(); placeDown(); };

// --- clipboard ---
let lastClip = null;
async function pushClipboard() {
  if (!session?.authed || !allowed.clipboard || !document.hasFocus()) return;
  const text = await Promise.resolve(readClip()).catch(() => '');
  if (text && text !== lastClip) { lastClip = text; session.clipboard(text); }
}
window.addEventListener('focus', pushClipboard);
if (native || android) setInterval(pushClipboard, native ? 500 : 1500);

// --- toolbar ---
const setPressed = (id, v) => $(id).setAttribute('aria-pressed', String(v));
const pressed = (id) => $(id).getAttribute('aria-pressed') === 'true';
$('disconnect').onclick = () => {
  session.close();
  if (native) native.close();
  else if (fromApp) { leaveFullscreen(); location.href = home; } // back to the app's list of computers
  else { $('bar').hidden = true; showPanel(null); leaveFullscreen(); askId(); }
};
$('display').onchange = (e) => { session.send({ t: 'display', id: e.target.value }); stage.focus(); };
$('quality').onchange = (e) => { localStorage.setItem('quality', e.target.value); session.send({ t: 'quality', q: e.target.value }); stage.focus(); };
$('sound').onclick = () => { const on = !pressed('sound'); setPressed('sound', on); $('audio').muted = !on; session.send({ t: 'audio', on }); $('audio').play().catch(() => {}); stage.focus(); };
// Full screen. Browsers that can, go truly full screen. The Android app hides
// the status and navigation bars itself (its WebView has no full screen API),
// and the iPhone has neither: there the page only puts the toolbar away.
// Either way the toolbar then lives in a drawer that the tab at the top opens.
let pseudoFull = false;
const isFull = () => pseudoFull || !!document.fullscreenElement;
function markFull() {
  const on = isFull();
  document.documentElement.classList.toggle('full', on);
  $('fullscreen').textContent = on ? 'Exit full screen' : 'Full screen';
  drawer(false);
}
function drawer(open) {
  const bar = $('bar'); const handle = $('handle');
  bar.classList.toggle('show', open);
  handle.setAttribute('aria-expanded', String(open));
  handle.setAttribute('aria-label', open ? 'Hide the toolbar' : 'Show the toolbar');
  handle.style.top = open ? `${bar.offsetHeight}px` : '';
  if (!open) openMenu(null);
}
function leaveFullscreen() {
  if (pseudoFull) { pseudoFull = false; android?.fullscreen?.(false); markFull(); }
  if (document.fullscreenElement) { navigator.keyboard?.unlock?.(); document.exitFullscreen().catch(() => {}); }
}
async function toggleFullscreen() {
  if (isFull()) { leaveFullscreen(); return; }
  if (!android && document.fullscreenEnabled) {
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      // Alt+Tab, the Windows key and Escape then go to the remote computer too.
      await navigator.keyboard?.lock?.().catch(() => {});
      stage.focus(); return;
    } catch { /* fall through to the page's own full screen */ }
  }
  pseudoFull = true; android?.fullscreen?.(true); markFull(); stage.focus();
}
$('fullscreen').onclick = toggleFullscreen;
$('handle').onclick = () => { drawer(!$('bar').classList.contains('show')); };
document.addEventListener('fullscreenchange', markFull);
const menuOpen = () => [...document.querySelectorAll('[data-menu]')].some((b) => b.getAttribute('aria-expanded') === 'true');
document.addEventListener('mousemove', (e) => {
  if (!isFull() || menuOpen() || $('handle').getAttribute('aria-expanded') === 'true' && e.clientY < 120) return;
  const show = e.clientY < ($('bar').classList.contains('show') ? 60 : 3);
  if (show !== $('bar').classList.contains('show')) drawer(show);
});
// A touch on the remote screen puts the drawer away again.
stage.addEventListener('pointerdown', () => { if (isFull() && $('bar').classList.contains('show')) drawer(false); }, true);
function showPanel(which, focus = true) {
  for (const p of ['files', 'chat']) { $(p).hidden = p !== which; setPressed(`${p}-toggle`, p === which); }
  if (which === 'files' && !dir) browse(null);
  if (which === 'chat' && focus) $('chat-text').focus();
}
for (const p of ['files', 'chat']) $(`${p}-toggle`).onclick = () => showPanel($(p).hidden ? p : null);

$('stats-toggle').onclick = () => { $('stats').hidden = !$('stats').hidden; setPressed('stats-toggle', !$('stats').hidden); stage.focus(); };
setInterval(async () => {
  if (!session?.authed || session.closed) return;
  const s = await session.stats().catch(() => null);
  if (!s) return;
  const ms = (v) => (v == null ? '–' : `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`);
  $('ping').textContent = s.rtt == null ? '–' : `${Math.max(1, Math.round(s.rtt))} ms`;
  if ($('stats').hidden) return;
  const rows = { Path: s.path === 'relay' ? 'via relay' : s.path || '–', 'Round trip': ms(s.rtt), 'Receive + decode': ms(s.processing), Decode: ms(s.decode), 'Frame rate': `${Math.round(s.fps || 0)} fps`, Bitrate: `${(s.mbps || 0).toFixed(1)} Mbit/s`, Picture: s.width ? `${s.width}×${s.height}` : '–', Codec: s.codec || '–', 'Packets lost': s.lost ?? '–' };
  if (s.depth) rows['Passed on by'] = `${s.depth} other ${s.depth === 1 ? 'viewer' : 'viewers'}`;
  if (s.passing) rows['Passing it on to'] = `${s.passing} ${s.passing === 1 ? 'viewer' : 'viewers'}`;
  $('stats').replaceChildren(...Object.entries(rows).flatMap(([k, v]) => [el('dt', { textContent: k }), el('dd', { textContent: v })]));
}, 1000);

// --- chat ---
function addChat(text, me) { $('log').append(el('p', { className: me ? 'me' : '', textContent: text })); $('log').scrollTop = $('log').scrollHeight; }
$('chat-form').onsubmit = (e) => { e.preventDefault(); const t = $('chat-text').value.trim(); if (t) { session.send({ t: 'chat', text: t }); addChat(t, true); } $('chat-text').value = ''; };

// --- files ---
const size = (n) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1000 && i < 4) { n /= 1000; i++; } return `${i && n < 100 ? n.toFixed(1) : Math.round(n)} ${u[i]}`; };
async function browse(path) {
  try {
    const r = await session.files.request({ op: 'list', path });
    dir = r.path;
    $('path').textContent = r.path; $('path').title = r.path;
    $('up').disabled = !r.parent; $('up').onclick = () => browse(r.parent);
    $('list').replaceChildren(...r.entries.map((f) => {
      const b = el('button', { title: f.dir ? f.name : `Download ${f.name}` }, el('span', { className: `grow ellipsis${f.dir ? ' dir' : ''}`, textContent: f.dir ? `${f.name}/` : f.name }), el('span', { className: 'size', textContent: f.dir ? '' : size(f.size) }));
      b.onclick = () => (f.dir ? browse(f.path) : download({ path: f.path }, f.name));
      return el('li', {}, b);
    }));
    if (!r.entries.length) $('list').append(el('li', { className: 'soft small', textContent: 'This folder is empty.' }));
  } catch (e) { notice(e.message); }
}
$('reload').onclick = () => browse(dir);

function transferRow(name, verb) {
  const bar = el('progress', { value: 0, max: 1 }); const info = el('span', { className: 'soft', textContent: verb });
  const cancel = el('button', { className: 'quiet', textContent: 'Cancel' });
  const root = el('div', { className: 'transfer' }, el('div', { className: 'row' }, el('span', { className: 'grow ellipsis', textContent: name, title: name }), cancel), bar, info);
  $('transfers').prepend(root);
  let t0 = performance.now(); let n0 = 0;
  return {
    cancel,
    progress(n, total) {
      bar.value = total ? n / total : 1;
      const t = performance.now();
      if (t - t0 > 500) { info.textContent = `${size(n)} of ${size(total)}, ${size(((n - n0) * 1000) / (t - t0))}/s`; t0 = t; n0 = n; }
    },
    done(text, bad) { bar.remove(); info.textContent = text; info.className = bad ? 'bad' : 'soft'; cancel.textContent = 'Hide'; cancel.onclick = () => root.remove(); },
  };
}
async function openSink(name) {
  if (native) { const f = await native.downloads.open(name); return { write: (d) => native.downloads.write(f.h, d), close: (ok) => native.downloads.close(f.h, ok) }; }
  if (android) {
    const id = android.open(name);
    if (!id) throw new Error('The phone did not allow saving to Downloads');
    const check = (ok) => { if (!ok) throw new Error('Saving the file failed'); };
    return {
      write: async (d) => { let s = ''; for (let i = 0; i < d.length; i += 8192) s += String.fromCharCode(...d.subarray(i, i + 8192)); check(android.write(id, btoa(s))); },
      close: async (ok) => check(android.close(id, ok)),
    };
  }
  const parts = [];
  return {
    write: async (d) => { parts.push(d); },
    close: async (ok) => {
      if (!ok) return;
      const url = URL.createObjectURL(new Blob(parts));
      el('a', { href: url, download: name }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
  };
}
async function download(what, name) {
  showPanel('files');
  const row = transferRow(name, 'Starting…'); const link = session.files; const rid = link.id();
  row.cancel.onclick = () => link.cancel(rid);
  try {
    const sink = await openSink(name);
    // Data can follow the reply immediately, so be ready for it beforehand.
    const arrived = link.receive(rid, Infinity, sink, (n, total) => row.progress(n, total));
    arrived.catch(() => {});
    const meta = await link.request({ op: 'get', ...what }, rid).catch((e) => { link.finish(rid, e); throw e; });
    const t = link.in.get(rid); if (t) t.size = meta.size;
    await arrived;
    row.done(`Saved to Downloads (${size(meta.size)})`);
  } catch (e) { row.done(e.message, true); }
}
async function upload(file) {
  const row = transferRow(file.name, 'Starting…'); const link = session.files; const rid = link.id();
  row.cancel.onclick = () => link.cancel(rid);
  try {
    await link.request({ op: 'put', dir, name: file.name, size: file.size }, rid);
    const saved = new Promise((resolve, reject) => link.pending.set(rid, { resolve, reject }));
    saved.catch(() => {});
    await link.stream(rid, { size: file.size, read: async (o, n) => new Uint8Array(await file.slice(o, o + n).arrayBuffer()) }, row.progress);
    const r = await saved;
    row.done(`Saved as ${r.path}`);
    browse(dir);
  } catch (e) { row.done(e.message, true); }
}
async function uploadAll(files) { showPanel('files'); if (!dir) await browse(null); for (const f of files) await upload(f); }
function onFileMessage(m) {
  if (m.op === 'saved') { const p = session.files.pending.get(m.rid); session.files.pending.delete(m.rid); p?.resolve(m); return; }
  if (m.op === 'offer') {
    $('files').hidden = false; $('chat').hidden = true; setPressed('files-toggle', true); setPressed('chat-toggle', false);
    const yes = el('button', { className: 'primary', textContent: 'Accept' }); const no = el('button', { textContent: 'Decline' });
    const root = el('div', { className: 'transfer' }, el('p', { textContent: `The other side wants to send you ${m.name} (${size(m.size)}).` }), el('div', { className: 'row' }, yes, no));
    yes.onclick = () => { root.remove(); download({ offer: m.offer }, m.name); };
    no.onclick = () => { root.remove(); session.files.send({ op: 'decline', offer: m.offer }); };
    $('transfers').prepend(root);
  }
}
$('upload').onclick = () => $('upload-input').click();
$('upload-input').onchange = (e) => { uploadAll([...e.target.files]); e.target.value = ''; };
let dragDepth = 0;
const dragging = (e) => e.dataTransfer?.types.includes('Files') && session?.authed && allowed.files;
window.addEventListener('dragenter', (e) => { if (dragging(e)) { dragDepth++; $('drop').hidden = false; } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('drop').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; $('drop').hidden = true; if (dragging(e)) uploadAll([...e.dataTransfer.files]); });

window.addEventListener('pagehide', () => session?.close());
// The website links here with the ID after the #.
const linked = native ? '' : location.hash.replace(/\D/g, '');
if (linked.length === 9) params = { ...params, id: linked, label: recent.list().find((d) => d.id === linked)?.label || linked };
if (keeper) $('remember').checked = true;
if (params.id) connect(); else askId();
