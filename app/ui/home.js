import { Host } from './host.js';
import { RemoteHost } from './remote-host.js';
import { Signaling, serverUrl } from './shared/signaling.js';
import { deriveKey, toHex } from './shared/auth.js';
import { Presence, dot } from './shared/presence.js';

const native = window.native;
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
// Shows a new value with a short reveal.
function swap(node, text) {
  if (node.textContent === text) return;
  node.textContent = text;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) node.animate([{ opacity: 0, transform: 'translateY(.35em)', filter: 'blur(6px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 380, easing: 'cubic-bezier(.2,.8,.2,1)' });
}
const groups = (id) => id.replace(/(\d{3})(?=\d)/g, '$1 ');

let config = await native.getConfig();
let signaling = null; let currentUrl = null; let online = false; let presence = null;
// Windows with the BeamDesk service: this window only shows the hidden host
// that the service runs (config.frontend), and that host runs this same page,
// hidden, reporting what it does (config.systemHost).
const host = config.frontend ? new RemoteHost() : new Host(() => config);

// --- server connection ---
function status(kind, text) { $('status').className = `row small soft grow ${kind}`; $('status').lastElementChild.textContent = text; publish(); }
function connectServer() {
  let url = '';
  const address = config.embeddedServer && config.embeddedRunning ? `127.0.0.1:${config.embeddedPort}` : config.server;
  try { url = serverUrl(address); } catch { status('down', 'The server address is not valid'); }
  $('setup').hidden = !!address;
  if (config.systemHost && !config.adopted) { url = ''; status('', 'Waiting for BeamDesk to be opened by someone signed in on this computer'); } // takes their ID first
  if (url === currentUrl) return;
  currentUrl = url; online = false;
  signaling?.close(); signaling = null; presence = null;
  showId(); showDots();
  if (!url) { if (!address) status('', 'No server set'); return; }
  const s = signaling = new Signaling(url);
  presence = new Presence(s);
  presence.addEventListener('change', () => { if (presence?.signaling === signaling) showDots(); });
  presence.watch(config.devices.map((d) => d.id));
  s.on('up', () => native.checkUpdate?.().catch(() => {})); // a new build may be out (app/updater.js)
  if (config.frontend) { showRemote(); return; } // the dots only: the service's host is the one registered
  status('', 'Connecting to the server…');
  s.on('up', () => s.send({ t: 'register', id: config.deviceId, token: config.token }))
    .on('registered', async (m) => {
      online = true; status('up', 'Ready for connections');
      if (m.id !== config.deviceId) config = await native.setConfig({ deviceId: m.id });
      showId();
    })
    .on('down', () => { online = false; status('down', 'Server not reachable, retrying…'); showId(); })
    .on('error', (m) => { if (m.code === 'rate-limited' && !online) status('down', 'The server refused: too many attempts'); })
    .on('replaced', () => {
      s.close();
      // This window stood in for the service, whose host has taken over again.
      if (config.standalone) { status('up', 'Reachable through the BeamDesk service'); return; }
      status('down', 'This ID is in use by another copy of BeamDesk');
      // The service's host is the one meant to be reachable: it takes the ID back.
      if (config.systemHost) setTimeout(() => { if (signaling === s) { currentUrl = null; connectServer(); } }, 30_000);
    });
  host.attach(s);
}
// FRONTEND: the service's host is online or not, and says so.
function showRemote() {
  const st = host.state || {};
  online = !st.linkDown && !!st.online;
  if (st.linkDown) status('down', (st.waited || 0) < 8 ? 'Starting the BeamDesk service…' : `The BeamDesk service is not answering (${st.why || 'no reply'}). This window will take over in a moment.`);
  else status(st.kind || '', st.status || 'Connecting to the server…');
  showId();
}
if (config.frontend) host.addEventListener('change', showRemote);
native.onWake(() => signaling?.kick());
// With the service, its ID shows while it starts too: it is the one to give out.
const showId = () => { const known = (online || config.frontend) && config.deviceId; swap($('my-id'), known ? groups(config.deviceId) : '—'); $('copy-id').disabled = !known; };

// --- this computer ---
host.addEventListener('password', () => { swap($('my-password'), host.password); });
const copy = (button, text) => { native.writeClipboard(text); const old = button.textContent; button.textContent = 'Copied'; setTimeout(() => { button.textContent = old; }, 1200); };
$('copy-id').onclick = (e) => copy(e.target, config.deviceId);
$('copy-password').onclick = (e) => copy(e.target, host.password);
$('new-password').onclick = () => host.newPassword();

// --- connect ---
$('remote-id').oninput = (e) => { const d = e.target.value.replace(/\D/g, '').slice(0, 9); e.target.value = groups(d); $('connect-error').textContent = ''; };
$('connect').onsubmit = (e) => {
  e.preventDefault();
  const id = $('remote-id').value.replace(/\D/g, '');
  const err = id.length !== 9 ? 'An ID has 9 digits.' : id === config.deviceId ? 'That is this computer.' : !currentUrl ? 'Choose a connection server first.' : '';
  $('connect-error').textContent = err;
  if (!err) native.openViewer({ id });
};
// Only the dots change, so a rename in progress is not lost.
function showDots() { for (const li of $('devices').children) li.firstChild.replaceWith(dot(presence?.state(li.dataset.id))); }
function showDevices() {
  $('recent').hidden = !config.devices.length;
  presence?.watch(config.devices.map((d) => d.id));
  $('devices').replaceChildren(...config.devices.map((d) => {
    const name = el('span', { className: 'grow ellipsis', textContent: d.label, title: d.label });
    const rename = el('button', { className: 'quiet', textContent: 'Rename' });
    rename.onclick = () => {
      const input = el('input', { value: d.label, maxLength: 60 });
      input.setAttribute('aria-label', 'Name');
      let done = false;
      const finish = (save) => { if (done) return; done = true; if (save && input.value.trim() && input.value !== d.label) native.renameDevice(d.id, input.value.trim()); else showDevices(); };
      input.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
      input.onblur = () => finish(true);
      name.replaceChildren(input); input.select();
    };
    const li = el('li', {}, dot(presence?.state(d.id)), name, el('span', { className: 'num soft', textContent: groups(d.id) }),
      el('span', { className: 'small soft', textContent: d.hasPassword ? 'password saved' : '' }), rename,
      el('button', { className: 'quiet', textContent: 'Forget', onclick: () => native.forgetDevice(d.id) }),
      el('button', { textContent: 'Connect', onclick: () => native.openViewer({ id: d.id }) }));
    li.dataset.id = d.id;
    return li;
  }));
}

// --- active sessions ---
const cards = new Map();
host.addEventListener('change', () => {
  for (const [s, c] of cards) if (!host.sessions.has(s.sid)) { c.root.remove(); cards.delete(s); }
  for (const s of host.sessions.values()) {
    if (!s.authed) continue;
    let c = cards.get(s);
    if (!c) {
      const picker = el('input', { type: 'file', multiple: true, hidden: true });
      picker.onchange = () => { for (const f of picker.files) s.offerFile(f); picker.value = ''; };
      const log = el('div', { className: 'chat' });
      const text = el('input', { placeholder: 'Write a message', maxLength: 4000 });
      text.setAttribute('aria-label', `Message to ${s.name}`);
      const form = el('form', {}, text, el('button', { textContent: 'Send' }));
      form.onsubmit = (e) => { e.preventDefault(); if (text.value.trim()) s.say(text.value.trim()); text.value = ''; };
      const root = el('section', { className: 'session' },
        el('div', { className: 'row' }, el('div', { className: 'grow' }, el('h2', { textContent: `${s.name} is connected` }),
          el('p', { className: 'small soft', textContent: `Since ${new Date(s.since).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. They can see this screen.` })),
        picker, s.offerFile ? el('button', { textContent: 'Send file', onclick: () => picker.click() }) : '',
        el('button', { className: 'danger', textContent: 'Disconnect', onclick: () => s.close('The other side ended the session') })), log, form);
      c = { root, log, shown: 0 };
      cards.set(s, c); $('sessions').append(root);
    }
    for (; c.shown < s.chat.length; c.shown++) c.log.append(el('p', { className: s.chat[c.shown].me ? 'me' : '', textContent: s.chat[c.shown].text }));
    c.log.scrollTop = c.log.scrollHeight;
  }
});

const asking = [];
// --- updates: a newer BeamDesk must be installed to go on (app/updater.js) ---
function offerUpdate(u) {
  if (!u) return;
  const mb = u.size >= 1e6 ? ` (${Math.round(u.size / 1e6)} MB)` : '';
  $('update-text').textContent = `Version ${u.version} of BeamDesk is ready${mb}. Update to keep using BeamDesk. You have version ${config.version}.`;
  if (!$('update').open) $('update').showModal();
}
$('update').addEventListener('cancel', (e) => e.preventDefault()); // Escape does not skip it
$('update-go').onclick = async () => {
  const go = $('update-go'); go.disabled = true; go.textContent = 'Downloading…';
  $('update-error').hidden = true; $('update-progress').hidden = false; $('update-progress').value = 0;
  const error = await native.installUpdate().catch((e) => e.message);
  if (error) { $('update-error').textContent = error; $('update-error').hidden = false; go.disabled = false; go.textContent = 'Try again'; $('update-progress').hidden = true; return; }
  go.textContent = 'Installing… BeamDesk starts again by itself';
};
native.onUpdateProgress((f) => { $('update-progress').value = f; if (f >= 1) $('update-go').textContent = 'Installing…'; });
native.onUpdate(offerUpdate);
native.getUpdate().then(offerUpdate);

host.addEventListener('approve', (e) => { asking.push(e.detail); native.attention(); askNext(); publish(); });
host.addEventListener('change', () => { if (asking[0]?.closed) { $('approve').close(); asking.shift(); askNext(); } });
function askNext() { if (!$('approve').open && asking.length) { $('approve-name').textContent = asking[0].name; $('approve').showModal(); } }
const answer = (yes) => { $('approve').close(); asking.shift()?.answer(yes); askNext(); };
$('approve-yes').onclick = () => answer(true);
$('approve-no').onclick = () => answer(false);
$('approve').oncancel = (e) => { e.preventDefault(); answer(false); };

// --- SYSTEM host: report to the signed-in person's window, take its orders ---
function publish() {
  if (!config?.systemHost) return;
  clearTimeout(publish.t);
  publish.t = setTimeout(() => native.mirror({
    online, kind: $('status').className.split(' ').pop(), status: $('status').lastElementChild.textContent, password: host.password,
    sessions: [...host.sessions.values()].filter((x) => x.authed).map((x) => ({ sid: x.sid, name: x.name, since: x.since, chat: x.chat.slice(-200) })),
    asking: asking.filter((a) => !a.closed).map((a) => ({ sid: a.sid, name: a.name })),
  }), 30);
}
if (config.systemHost) {
  host.addEventListener('change', publish); host.addEventListener('password', publish);
  native.onCommand(({ op, sid, text, yes, reason }) => {
    const s = host.sessions.get(sid);
    if (op === 'newPassword') host.newPassword();
    else if (op === 'say' && typeof text === 'string') s?.say(text.slice(0, 4000));
    else if (op === 'close') s?.close(String(reason || 'The other side ended the session'));
    else if (op === 'endAll') host.endAll();
    else if (op === 'permissions') host.each((x) => x.permissionsChanged());
    else if (op === 'answer') {
      const i = asking.findIndex((a) => a.sid === sid);
      if (i >= 0) { const [a] = asking.splice(i, 1); if (i === 0) $('approve').close(); a.answer(!!yes); askNext(); }
    }
    publish();
  });
}

// --- settings ---
const TOGGLES = ['startAtLogin', 'askBeforeConnect', 'allowControl', 'allowClipboard', 'allowFiles', 'allowAudio'];
async function set(patch) { config = await native.setConfig(patch); render(); }
function render() {
  connectServer(); showId(); showDevices();
  $('input-warning').hidden = !config.inputError; $('input-warning').textContent = config.inputError || '';
  $('unattended').textContent = config.accessKey ? 'Your permanent password works too, any time.' : 'Changes after every session. To connect when nobody is here, set a permanent password in Settings.';
  for (const t of TOGGLES) $(`s-${t}`).checked = config[t];
  if (document.activeElement !== $('s-server')) $('s-server').value = config.server;
  if (document.activeElement !== $('s-name')) $('s-name').value = config.name;
  $('s-server').disabled = config.embeddedServer && config.embeddedRunning;
  $('s-embedded').checked = config.embeddedServer;
  $('embedded-info').textContent = config.embeddedError ? `Could not start: ${config.embeddedError}`
    : config.embeddedRunning ? `On the other computers, enter ${config.addresses.map((a) => `${a}:${config.embeddedPort}`).join(' or ') || `this computer's address with port ${config.embeddedPort}`}`
      : 'Enough for computers on the same network.';
  $('embedded-info').className = config.embeddedError ? 'bad' : '';
  $('s-password-info').textContent = config.accessKey ? 'A permanent password is set.' : 'Not set. Only the one-time password works.';
  $('s-password-clear').hidden = !config.accessKey;
  $('s-2fa-info').textContent = config.twoFactor
    ? `On: every connection needs a code from your authenticator app after the password. ${config.backupLeft} backup ${config.backupLeft === 1 ? 'code' : 'codes'} left.`
    : 'Off. Turn it on to need a code from an authenticator app on your phone for every connection, after the password.';
  $('s-2fa-on').hidden = !!config.twoFactor; $('s-2fa-backup').hidden = $('s-2fa-off').hidden = !config.twoFactor;
  renderRestart();
}
for (const t of TOGGLES) $(`s-${t}`).onchange = async (e) => { await set({ [t]: e.target.checked }); host.each((s) => s.permissionsChanged()); };
$('s-server').onchange = (e) => set({ server: e.target.value.trim() });
$('s-name').onchange = (e) => set({ name: e.target.value.trim() });
$('s-embedded').onchange = (e) => set({ embeddedServer: e.target.checked });
$('s-password-save').onclick = async () => {
  const p = $('s-password').value;
  if (p.length < 10) { $('s-password-info').textContent = 'Use at least 10 characters.'; return; }
  await set({ accessKey: toHex(await deriveKey(p, config.salt)) });
  $('s-password').value = '';
};
$('s-password-clear').onclick = () => set({ accessKey: null });
// Two-factor authentication (app/totp.js in the main process).
const tfError = (text) => { $('tf-error').textContent = text; $('tf-error').hidden = !text; };
function showBackupCodes(codes) {
  $('tf-setup').hidden = true; $('tf-codes').hidden = false;
  $('tf-list').textContent = codes.join('\n');
  if (!$('twofactor').open) $('twofactor').showModal();
}
$('s-2fa-on').onclick = async () => {
  try {
    const r = await native.twoFactor('start');
    $('tf-qr').innerHTML = r.svg; // made by the main process from the secret
    $('tf-secret').textContent = r.secret;
    $('tf-setup').hidden = false; $('tf-codes').hidden = true; $('tf-code').value = ''; tfError('');
    $('twofactor').showModal(); $('tf-code').focus();
  } catch (e) { $('s-2fa-info').textContent = e.message; }
};
$('tf-confirm').onclick = async () => {
  const r = await native.twoFactor('enable', $('tf-code').value).catch((e) => ({ error: e.message }));
  if (r.error) { tfError(r.error); $('tf-code').select(); return; }
  config = await native.getConfig(); render();
  showBackupCodes(r.codes);
};
$('tf-code').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('tf-confirm').click(); } };
$('tf-cancel').onclick = () => $('twofactor').close();
$('tf-copy').onclick = (e) => copy(e.target, $('tf-list').textContent);
$('tf-done').onclick = () => { $('tf-list').textContent = ''; $('twofactor').close(); };
$('s-2fa-backup').onclick = async () => {
  const r = await native.twoFactor('backup').catch((e) => ({ error: e.message }));
  if (r.error) { $('s-2fa-info').textContent = r.error; return; }
  config = await native.getConfig(); render(); showBackupCodes(r.codes);
};
$('s-2fa-off').onclick = async () => {
  if (!confirm('Turn off two-factor authentication? Then the password alone lets people connect.')) return;
  await native.twoFactor('disable').catch(() => {});
  config = await native.getConfig(); render();
};
// After a restart: sign in by itself and lock the screen (Linux with GDM).
const AUTO_INFO = 'After a restart this computer signs in by itself and BeamDesk locks the screen at once: you can connect, but anyone at the computer still needs the password. Asks for the administrator password once.';
let autoError = '';
$('s-autoSignIn').onchange = async (e) => {
  e.target.disabled = true; autoError = '';
  $('autosignin-info').textContent = 'Waiting for the administrator password on this computer…';
  autoError = (await native.setAutoSignIn(e.target.checked)) || '';
  e.target.disabled = false;
  config = await native.getConfig(); render();
};
// Windows: the BeamDesk service, so that the sign-in screen after a restart,
// the Windows+L lock screen and UAC prompts can be seen and used too.
const LOGIN_INFO = config.platform === 'win32'
  ? 'The BeamDesk service keeps this computer reachable before anyone signs in, while it is locked (Windows+L) and at administrator prompts. Changing it asks for administrator approval.'
  : 'A system service keeps this computer reachable at the login screen too, before anyone signs in. The login screen then runs on Xorg (from the next restart). Asks for the administrator password.';
let loginError = '';
$('s-loginScreen').onchange = async (e) => {
  e.target.disabled = true; loginError = '';
  $('loginscreen-info').textContent = 'Waiting for administrator approval on this computer…';
  loginError = (await native.setLoginScreen(e.target.checked)) || ''; // on success BeamDesk restarts in its new role
  e.target.disabled = false;
  config = await native.getConfig(); render();
};
function renderRestart() {
  const service = typeof config.loginScreen === 'boolean';
  $('loginscreen-row').hidden = !service;
  if (service && !$('s-loginScreen').disabled) {
    $('s-loginScreen').checked = config.loginScreen;
    $('loginscreen-info').textContent = loginError || LOGIN_INFO;
    $('loginscreen-info').className = loginError ? 'bad' : '';
  }
  const can = config.autoSignIn !== null && config.autoSignIn !== undefined;
  $('autosignin-row').hidden = !can || !config.startAtLogin;
  if (can && !$('s-autoSignIn').disabled) {
    $('s-autoSignIn').checked = config.autoSignIn;
    $('autosignin-info').textContent = autoError || AUTO_INFO;
    $('autosignin-info').className = autoError ? 'bad' : '';
  }
  $('restart-hint').hidden = can || service || !config.startAtLogin;
  $('restart-hint').textContent = config.platform === 'win32'
    ? 'After a restart Windows waits at its sign-in screen, where no app can run yet, so BeamDesk starts once someone signs in. To reach it straight after a restart, turn on automatic sign-in (Microsoft\'s Autologon tool); the desktop is then open to anyone at the computer.'
    : 'After a restart BeamDesk starts once someone signs in on this computer.';
}
$('settings').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); e.target.blur(); } });
$('open-settings').onclick = () => $('settings').showModal();
$('setup-enter').onclick = () => { $('settings').showModal(); $('s-server').focus(); };
$('setup-host').onclick = async () => { await set({ embeddedServer: true }); $('settings').showModal(); };

native.onConfig((c) => { config = c; render(); });
await host.init();
render();
