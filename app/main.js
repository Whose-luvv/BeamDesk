'use strict';
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const {
  app, BrowserWindow, Menu, Notification, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, net,
  nativeTheme, powerMonitor, powerSaveBlocker, protocol, safeStorage, screen, session, shell,
} = require('electron');
const { Config } = require('./config');
const { files } = require('./files');
const { InputController } = require('./input');
const audioLoopback = require('./audio-linux');
const service = require('./service');
const autologin = require('./autologin');
const defaults = require('./defaults.json');
const link = require('./link');
const syshost = require('./syshost');
const updater = require('./updater');
const totp = require('./totp');

if (process.env.BEAMDESK_PROFILE) app.setPath('userData', path.resolve(process.env.BEAMDESK_PROFILE));

// With the BeamDesk system service (Windows: app/winhost.js, Linux:
// app/linuxhost.js) this process is either the hidden host the service runs as
// SYSTEM or root, which viewers connect to at every screen including sign-in
// and lock, or the window of the person signed in, which is only the host's
// face (FRONTEND). Without the service: as before.
const SYSTEM_HOST = !!syshost && process.argv.includes('--system-host');
// A test profile (BEAMDESK_PROFILE) never becomes the face of this computer's
// real service: only of a test one (BEAMDESK_LINK_DIR).
const TEST_PROFILE = !!process.env.BEAMDESK_PROFILE && !process.env.BEAMDESK_LINK_DIR;
const serviceNow = syshost && !SYSTEM_HOST && !TEST_PROFILE ? syshost.serviceState() : null;
// The service is on for this computer: this window is normally its face.
const SERVICE_ON = serviceNow === 'running' || serviceNow === 'stopped';
// If the service's host does not answer, this window does not leave the
// computer unreachable: after FALLBACK_MS it serves viewers itself, as before
// the service existed, and hands back once the host answers again.
let FRONTEND = SERVICE_ON;
const FALLBACK_MS = 25_000;
if (SYSTEM_HOST) app.setPath('userData', path.join(syshost.DATA, 'host'));

// --- Chromium tuning -------------------------------------------------------
const sw = app.commandLine;
// Show every frame the moment it is decoded instead of buffering for smoothness.
sw.appendSwitch('force-fieldtrials', 'WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:0/WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/WebRTC-StrictPacingAndProbing/4.0,2875,80,40,-60,3/WebRTC-Bwe-ProbingConfiguration/alr_interval:1s,alr_scale:2/');
// The host window is usually hidden; it must keep full speed there.
sw.appendSwitch('disable-renderer-backgrounding');
sw.appendSwitch('disable-background-timer-throttling');
sw.appendSwitch('disable-backgrounding-occluded-windows');
// Incoming connections start a capture with nobody clicking anything.
// The SYSTEM host captures with the classic capturers, which follow Windows
// onto the sign-in and lock screens; Windows Graphics Capture cannot.
sw.appendSwitch('disable-features', `GetDisplayMediaRequiresUserActivation,WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion${SYSTEM_HOST ? ',AllowWgcScreenCapturer,AllowWgcWindowCapturer,AllowWgcZeroHz' : ''}`);
sw.appendSwitch('autoplay-policy', 'no-user-gesture-required');

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const HIDDEN = process.argv.includes('--hidden');
// --server=ADDRESS sets the connection server, as in the install instructions.
const serverArg = (argv) => argv.find((a) => a.startsWith('--server='))?.slice(9).trim();
const UI = path.join(__dirname, 'ui');
const NOBLE = path.dirname(require.resolve('@noble/hashes/utils.js'));
const ICON = path.join(__dirname, 'icon.png');

let config; let mainWindow; let tray; let embedded = null; let embeddedError = null;
let quitting = false; let turningOff = false; let sessionEnding = false; let captureDisplayId = null; let cursorTimer = null; let blocker = null;
let input = { controller: null, error: null };
const viewers = new Map(); // webContents id -> connection parameters
let peer = null; // the other end of the link (app/link.js)
let machine = null; // FRONTEND: the host's settings
let mirror = {}; let remoteState = { linkDown: true }; // the host's sessions, as its page reports them

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (e, argv) => {
    const server = serverArg(argv);
    if (server && config) { config.set({ server }); pushConfig(); }
    if (!argv.includes('--hidden')) showMain();
  });
  app.whenReady().then(start);
}

// --- Displays --------------------------------------------------------------
/** A display's area in the pixels that the input API uses. */
function nativeRect(d) {
  if (process.platform === 'win32') return screen.dipToScreenRect(null, d.bounds);
  if (process.platform === 'darwin') return d.bounds;
  const o = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
  return { x: o.x, y: o.y, width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) };
}
function listDisplays() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({ id: String(d.id), name: d.label || `Display ${i + 1}`, primary: d.id === primary, rect: nativeRect(d) }));
}
const rects = new Map();
const refreshDisplays = () => {
  const list = listDisplays();
  rects.clear();
  for (const d of list) rects.set(d.id, d.rect);
  return list;
};

// --- Configuration as the windows see it -----------------------------------
function localAddresses() {
  try { return Object.values(os.networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal).map((a) => a.address); } catch { return []; } // only a hint on screen
}
function publicConfig() {
  if (FRONTEND) return faceConfig();
  const { accessKey, devices, totpSecret, backupCodes, totpUsed, ...rest } = config.data;
  return {
    ...rest, ...twoFactorState(),
    name: rest.name || os.hostname(),
    accessKey: config.unseal(accessKey),
    devices: devices.map(({ password, ...d }) => ({ ...d, hasPassword: !!password })),
    inputError: input.error,
    embeddedRunning: !!embedded, embeddedError,
    addresses: localAddresses(),
    platform: process.platform, version: app.getVersion(),
    autoSignIn: SYSTEM_HOST ? null : autologin.state(),
    systemHost: SYSTEM_HOST, loginScreen: serviceNow === 'disabled' ? false : null,
    standalone: SERVICE_ON && !SYSTEM_HOST, // the service did not answer: this window serves viewers
  };
}
// The window of the person signed in shows the host's settings, with their own
// recent computers. "Always reachable" there is the BeamDesk service itself.
function faceConfig() {
  // Until the host answers, show the copy of its ID and settings kept here,
  // never an empty server.
  const own = Object.fromEntries(IDENTITY.map((k) => [k, config.data[k]]));
  return {
    ...(machine || { ...own, ...twoFactorState(), name: own.name || os.hostname() }),
    devices: config.data.devices.map(({ password, ...d }) => ({ ...d, hasPassword: !!password })),
    frontend: true, linkUp: !!peer?.open, startAtLogin: true, loginScreen: true,
    autoSignIn: null, embeddedRunning: !!machine?.embeddedRunning, platform: process.platform, version: app.getVersion(),
  };
}
const pushConfig = () => {
  const c = publicConfig();
  mainWindow?.webContents.send('config', c);
  if (SYSTEM_HOST) peer?.event('config', c); // the signed-in window shows the same
};

async function applyEmbeddedServer() {
  if (embedded) { const s = embedded; embedded = null; await s.close(); }
  embeddedError = null;
  if (!config.data.embeddedServer) return;
  try {
    const { startServer } = require('../server');
    embedded = await startServer({ port: config.data.embeddedPort, dataFile: path.join(app.getPath('userData'), 'server-devices.json') });
  } catch (e) {
    embeddedError = e.code === 'EADDRINUSE' ? `Port ${config.data.embeddedPort} is already in use` : e.message;
  }
}

/** What the capture worker needs, or null where only Chromium's capture exists. */
function nativeCapture(displayId) {
  if (input.controller?.b.backend !== 'x11' || !rects.has(displayId)) return null;
  return { module: path.join(__dirname, 'capture', 'x11.js'), rect: rects.get(displayId) };
}

// --- Windows ---------------------------------------------------------------
function secure(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}
const prefs = (preload) => ({ preload: path.join(__dirname, preload), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false });

function createMain(show) {
  mainWindow = new BrowserWindow({
    width: 900, height: 660, minWidth: 720, minHeight: 540, show: false, title: 'BeamDesk', icon: ICON,
    autoHideMenuBar: true, backgroundColor: nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff', webPreferences: {
      ...prefs('preload-main.js'),
      // Our X11 capture runs in a worker of this window and needs native calls,
      // which the sandbox forbids. The page itself still has no Node access.
      ...(input.controller?.b.backend === 'x11' ? { sandbox: false, nodeIntegrationInWorker: true } : {}),
    },
  });
  secure(mainWindow);
  mainWindow.loadURL('app://beamdesk/index.html');
  const win = mainWindow;
  win.once('ready-to-show', () => { if (show) win.show(); });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  // If the page that serves incoming connections dies, bring it back.
  win.webContents.on('render-process-gone', () => { if (win !== mainWindow || win.isDestroyed()) return; hostActive(false); if (!quitting) win.reload(); });
  win.on('session-end', () => { sessionEnding = true; }); // Windows: signing out or shutting down
}
function showMain() {
  if (!mainWindow) return;
  if (Date.now() - updateChecked > 60_000) checkUpdate();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show(); mainWindow.focus();
}
function openViewer(params) {
  const win = new BrowserWindow({
    width: 1280, height: 780, minWidth: 480, minHeight: 320, title: `${params.label || params.id} - BeamDesk`, icon: ICON,
    autoHideMenuBar: true, backgroundColor: '#000000', webPreferences: prefs('preload-viewer.js'),
  });
  secure(win);
  win.removeMenu(); // otherwise Ctrl+R, Ctrl+W, F11... act here instead of remotely
  const id = win.webContents.id;
  viewers.set(id, { ...params, server: config.data.server, name: config.data.name || os.hostname() });
  win.on('closed', () => viewers.delete(id));
  win.loadURL('app://beamdesk/viewer.html');
}

function createTray() {
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 22, height: 22 }));
    tray.setToolTip('BeamDesk');
    updateTray();
    tray.on('click', showMain);
  } catch (e) { console.error('No tray icon:', e.message); }
}
// While "Always reachable" is on, quitting only closes it until it starts
// again by itself; turning that off is the one way to stop it for good.
function updateTray() {
  tray?.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open BeamDesk', click: showMain },
    { label: 'End all sessions', click: () => mainWindow.webContents.send('end-all') },
    { type: 'separator' },
    config.data.startAtLogin || FRONTEND
      ? { label: 'Turn off remote access…', click: turnOff }
      : { label: 'Quit BeamDesk', click: quitForGood },
  ]));
}
async function turnOff() {
  const { response } = await dialog.showMessageBox({
    type: 'warning', buttons: ['Turn off', 'Cancel'], defaultId: 1, cancelId: 1, title: 'BeamDesk',
    message: 'Turn off remote access?',
    detail: 'Nobody will be able to connect to this computer until BeamDesk is opened here again. To only hide this window, close it instead.',
  });
  if (response !== 0) return;
  if (FRONTEND) { await faceSet({ startAtLogin: false }); return; } // the service: needs administrator approval
  config.set({ startAtLogin: false });
  try { service.setAutostart(false); } catch (e) { console.error('Autostart:', e.message); }
  quitForGood();
}
function quitForGood() { turningOff = true; quitting = true; service.stopService(); app.quit(); }

// --- While somebody is connected -------------------------------------------
function hostActive(on) {
  input.controller?.active?.(on); // the SYSTEM host's input helper follows the pointer only then
  if (on && !cursorTimer) {
    blocker = powerSaveBlocker.start('prevent-display-sleep');
    if (input.controller) {
      let last = { x: -1, y: -1 }; let first = true;
      cursorTimer = setInterval(() => {
        const c = input.controller.cursor(first);
        if (!c || (!c.shape && c.x === last.x && c.y === last.y)) return;
        first = false; last = c;
        mainWindow.webContents.send('cursor', c);
      }, 16);
    } else cursorTimer = setInterval(() => {}, 1e9);
  } else if (!on && cursorTimer) {
    clearInterval(cursorTimer); cursorTimer = null;
    powerSaveBlocker.stop(blocker);
    input.controller?.releaseAll();
    audioLoopback.stop();
  }
  tray?.setToolTip(on ? 'BeamDesk - someone is connected' : 'BeamDesk');
}

// --- IPC -------------------------------------------------------------------
const fromMain = (e) => mainWindow && e.sender === mainWindow.webContents;
const handleMain = (name, fn) => ipcMain.handle(name, (e, ...a) => { if (!fromMain(e)) throw new Error('Not allowed'); return fn(...a); });
const handleViewer = (name, fn) => ipcMain.handle(name, (e, ...a) => {
  if (!viewers.has(e.sender.id)) throw new Error('Not allowed');
  return fn(BrowserWindow.fromWebContents(e.sender), viewers.get(e.sender.id), ...a);
});

function setupIpc() {
  handleMain('config:get', publicConfig);
  handleMain('2fa', (op, arg) => {
    if (!['start', 'enable', 'backup', 'disable'].includes(op)) throw new Error('Not allowed');
    if (!FRONTEND) return twoFactor(op, arg);
    if (!peer?.open) throw new Error('The BeamDesk service is not running.');
    return peer.call('2fa', op, arg);
  });
  handleMain('2fa:check', (code) => checkCode(String(code || '').slice(0, 20)));
  handleMain('update:get', () => update);
  // The window reconnected to the server. A push to main redeploys the server,
  // which drops every connection: a new build is most likely just out. Look,
  // spread over a few seconds so not every computer asks at the same moment.
  handleMain('update:check', () => { if (Date.now() - updateChecked > 20_000) setTimeout(checkUpdate, 2000 + Math.random() * 18_000); });
  handleMain('update:install', () => installUpdate());
  handleMain('config:set', (patch) => (FRONTEND ? faceSet(patch) : applyConfig(patch)));
  handleMain('loginscreen:set', async (on) => {
    const error = await syshost.setService(!!on, app.getPath('userData'));
    if (!error) relaunch(); // the window changes role
    return error;
  });
  handleMain('remote:state', () => remoteState);
  handleMain('remote:command', (cmd) => peer?.call('command', cmd));
  ipcMain.on('mirror', (e, state) => { if (fromMain(e) && SYSTEM_HOST) { mirror = state; peer?.event('state', state); } });
  handleMain('autologin:set', async (on) => {
    // The keychain is open now; after an automatic sign-in it will not be.
    if (on) config.reseal(true);
    const error = await autologin.set(!!on, app.getPath('userData'));
    if (error ? on : !on) config.reseal(false);
    pushConfig();
    return error;
  });
  handleMain('device:forget', (id) => { config.set({ devices: config.data.devices.filter((d) => d.id !== id) }); pushConfig(); });
  handleMain('device:rename', (id, label) => { config.set({ devices: config.data.devices.map((d) => (d.id === id ? { ...d, label: String(label).slice(0, 60) } : d)) }); pushConfig(); });
  handleMain('viewer:open', ({ id, password }) => {
    const saved = config.data.devices.find((d) => d.id === id);
    openViewer({ id, password: password || config.unseal(saved?.password) || '', label: saved?.label });
  });
  handleMain('displays', refreshDisplays);
  handleMain('capture:select', (id) => { captureDisplayId = id; });
  handleMain('capture:native', nativeCapture);
  handleMain('audio:prepare', () => (process.platform === 'linux' ? audioLoopback.start() : process.platform === 'win32' ? { loopback: true } : null));
  // The SYSTEM host leaves files and the clipboard to the signed-in person's window.
  handleMain('clipboard:read', () => (SYSTEM_HOST ? (peer?.open ? peer.call('clipboard:read').catch(() => '') : '') : clipboard.readText()));
  handleMain('clipboard:write', (t) => (SYSTEM_HOST ? peer?.call('clipboard:write', String(t)).catch(() => {}) : clipboard.writeText(String(t))));
  handleMain('attention', () => (SYSTEM_HOST ? peer?.event('attention') : showMain()));
  for (const [name, fn] of Object.entries(files)) handleMain(`files:${name}`, SYSTEM_HOST ? (...a) => toFace(`files:${name}`, ...a) : fn);

  ipcMain.on('host:active', (e, on) => { if (fromMain(e)) hostActive(on); });
  ipcMain.on('notify', (e, title, body) => { if (fromMain(e)) (SYSTEM_HOST ? peer?.event('notify', { title, body }) : notify(title, body)); });
  ipcMain.on('input', (e, kind, a, b, c) => {
    const ctl = input.controller;
    if (!ctl || !fromMain(e)) return;
    if (kind === 'move') { const r = rects.get(a); if (r) ctl.move(r, b, c); }
    else if (kind === 'button') ctl.button(a, b);
    else if (kind === 'wheel') ctl.wheel(a, b);
    else if (kind === 'key') ctl.key(a, b);
    else if (kind === 'text') ctl.text(a);
    else if (kind === 'release') ctl.releaseAll();
  });

  handleViewer('viewer:params', (win, p) => p);
  handleViewer('viewer:title', (win, p, t) => win.setTitle(`${t} - BeamDesk`));
  handleViewer('viewer:close', (win) => win.close());
  handleViewer('viewer:connected', (win, p, { label, password }) => {
    const old = config.data.devices.find((d) => d.id === p.id);
    const entry = { id: p.id, label: old?.label || label || p.id, lastUsed: Date.now(), password: password ? config.seal(password) : old?.password || null };
    config.set({ devices: [entry, ...config.data.devices.filter((d) => d.id !== p.id)].slice(0, 50) });
    pushConfig();
  });
  // A saved password that stopped working is forgotten.
  handleViewer('viewer:bad-password', (win, p) => {
    config.set({ devices: config.data.devices.map((d) => (d.id === p.id ? { ...d, password: null } : d)) });
    pushConfig();
  });
  handleViewer('viewer:clipboard-read', () => clipboard.readText());
  handleViewer('viewer:clipboard-write', (win, p, t) => clipboard.writeText(String(t)));
  handleViewer('viewer:download-open', (win, p, name) => files.openWrite(app.getPath('downloads'), name));
  handleViewer('viewer:download-write', (win, p, h, data) => files.write(h, data));
  handleViewer('viewer:download-close', (win, p, h, ok) => files.close(h, ok));
  handleViewer('viewer:show-downloads', () => shell.openPath(app.getPath('downloads')));
}

const notify = (title, body) => { if (Notification.isSupported()) new Notification({ title, body, icon: ICON }).show(); };
async function applyConfig(patch) {
  const p = { ...patch };
  delete p.devices; delete p.adopted;
  if ('accessKey' in p) p.accessKey = config.seal(p.accessKey);
  if (SYSTEM_HOST) delete p.startAtLogin; // the service decides
  if (process.platform === 'win32' && !SYSTEM_HOST && p.startAtLogin && serviceNow === 'disabled') {
    // Turned back on where the service is installed: the service is "always reachable".
    if (!(await syshost.setService(true))) { relaunch(); return publicConfig(); }
  }
  config.set(p);
  if ('startAtLogin' in p) { service.setAutostart(config.data.startAtLogin, { keepAlive: !SERVICE_ON }); updateTray(); }
  if ('embeddedServer' in p || 'embeddedPort' in p) await applyEmbeddedServer();
  pushConfig();
  return publicConfig();
}
function relaunch() { turningOff = true; app.relaunch(); app.exit(0); }

// --- Windows: the link between the SYSTEM host and the signed-in window -----
function toFace(name, ...a) {
  if (!peer?.open) throw new Error('Files can be used once someone has signed in on this computer.');
  return peer.call(name, ...a);
}
const IDENTITY = ['deviceId', 'token', 'salt', 'name', 'server', 'askBeforeConnect', 'allowControl', 'allowClipboard', 'allowFiles', 'allowAudio'];
async function startSystemHost() {
  const secret = link.newSecret();
  const handlers = {
    'config:get': () => publicConfig(),
    // The window sets up two-factor authentication here, and keeps a copy of
    // it for when it has to stand in for this host.
    '2fa': (op, arg) => twoFactor(op, arg),
    '2fa:secrets': () => twoFactorSecrets(),
    'config:set': (p) => applyConfig(p),
    command: (cmd) => { mainWindow?.webContents.send('command', cmd); },
    state: () => mirror,
  };
  const srv = await link.serve({
    secret, handlers,
    onPeer: (p, info) => {
      peer = p;
      p.on('close', () => { if (peer === p) peer = null; });
      // The first window to connect hands over this computer's ID, so the ID
      // people already know keeps working.
      const id = info.identity;
      if (!config.data.adopted && id && typeof id.token === 'string') {
        const take = Object.fromEntries(IDENTITY.filter((k) => k in id).map((k) => [k, id[k]]));
        config.set({ ...take, accessKey: config.seal(id.accessKey || null), adopted: true });
        if (typeof id.totpSecret === 'string' && id.totpSecret) config.set({ totpSecret: config.seal(id.totpSecret), backupCodes: Array.isArray(id.backupCodes) ? id.backupCodes.filter((h) => /^[0-9a-f]{64}$/.test(h)) : [] });
        mainWindow?.reload();
      }
      p.event('config', publicConfig());
      p.event('state', mirror);
    },
  });
  let user = null; let written = 0;
  const publish = () => {
    let now = '';
    try { now = syshost.consoleUser(); } catch (e) { console.error('Console user:', e.message); }
    if (now === user && Date.now() - written < 30_000) return;
    // Written again every 30 s, or at once when someone else signs in; after
    // a failure too, not every 3 s.
    try { syshost.writeLink({ port: srv.port, secret, pid: process.pid }, now); } catch (e) { console.error('Link file:', e.message); }
    user = now; written = Date.now();
  };
  publish();
  setInterval(publish, 3000);
}
// FRONTEND: find the host, give it this window's ID once, then follow it.
// Runs whenever the service is on, also while this window stands in for it.
async function followHost() {
  const handlers = {
    'clipboard:read': () => clipboard.readText(),
    'clipboard:write': (t) => clipboard.writeText(String(t)),
    ...Object.fromEntries(Object.entries(files).map(([name, fn]) => [`files:${name}`, fn])),
  };
  let downSince = Date.now();
  for (;;) {
    const l = syshost.readLink();
    let why = l ? '' : 'it has not said where to find it yet';
    if (l) {
      try {
        const identity = { ...Object.fromEntries(IDENTITY.map((k) => [k, config.data[k]])), accessKey: config.unseal(config.data.accessKey), ...twoFactorSecrets() };
        const onEvent = (name, data) => {
          if (name === 'config') { machine = data; keepIdentity(); pushConfig(); keepTwoFactor(); }
          else if (name === 'state') { remoteState = data || {}; mainWindow?.webContents.send('remote', remoteState); }
          else if (name === 'attention') showMain();
          else if (name === 'notify') notify(String(data?.title || 'BeamDesk'), String(data?.body || ''));
        };
        const p = await link.connect({ port: l.port, secret: l.secret, info: { identity }, handlers, onEvent });
        if (!FRONTEND && cursorTimer) { p.close(); throw new Error('someone is connected here; handing back afterwards'); }
        if (!FRONTEND) { console.log('BeamDesk service answers again: handing back to it.'); switchMode(true); }
        peer = p;
        const closed = new Promise((r) => p.once('close', r));
        onEvent('config', await p.call('config:get')); onEvent('state', await p.call('state'));
        await closed;
        why = 'the connection to it closed';
      } catch (e) { why = e.message || String(e); console.error('BeamDesk service:', why); }
      if (peer) downSince = Date.now();
      peer = null;
    }
    if (FRONTEND) {
      remoteState = { linkDown: true, why, waited: Math.round((Date.now() - downSince) / 1000) };
      mainWindow?.webContents.send('remote', remoteState); pushConfig();
      if (Date.now() - downSince > FALLBACK_MS) { console.error(`BeamDesk service not answering (${why}): serving viewers from this window.`); switchMode(false); }
    }
    await new Promise((r) => setTimeout(r, FRONTEND ? 2000 : 10_000));
  }
}
// Between being the service's face and serving viewers here. The window is
// made again: its page and settings differ between the two.
function switchMode(face) {
  FRONTEND = face; machine = null;
  hostActive(false);
  input.controller?.releaseAll?.();
  input = face ? { controller: null, error: null } : InputController.create();
  if (!face) applyEmbeddedServer().catch(() => {});
  const shown = !!mainWindow?.isVisible();
  const old = mainWindow; createMain(shown); old?.destroy();
}
// Keep a copy of the host's ID and password here, so this window can take
// over with the same ID if the service is turned off.
function keepIdentity() {
  if (!machine) return;
  const patch = {};
  for (const k of IDENTITY) if (k in machine && machine[k] !== config.data[k]) patch[k] = machine[k];
  if ((machine.accessKey || null) !== config.unseal(config.data.accessKey)) patch.accessKey = config.seal(machine.accessKey || null);
  if (Object.keys(patch).length) config.set(patch);
}
async function faceSet(patch) {
  const p = { ...patch };
  delete p.devices;
  if ('startAtLogin' in p) {
    delete p.startAtLogin;
    if (!patch.startAtLogin) { const error = await syshost.setService(false, app.getPath('userData')); if (!error) { config.set({ startAtLogin: false }); relaunch(); } }
  }
  if (Object.keys(p).length) {
    if (!peer?.open) throw new Error('The BeamDesk service is not running.');
    machine = await peer.call('config:set', p); keepIdentity();
  }
  pushConfig();
  return publicConfig();
}

// --- Two-factor authentication (app/totp.js) --------------------------------
// Every connection needs a code from the authenticator app (or a backup code)
// after the password. The secret stays in this process; the page that serves
// viewers asks it to check a code. With the system service, its host keeps the
// secret and this window sets it up there and keeps a copy.
let pendingTotp = null;
const twoFactorState = () => ({ twoFactor: !!config.data.totpSecret, backupLeft: config.data.backupCodes.length });
const twoFactorSecrets = () => ({ totpSecret: config.unseal(config.data.totpSecret), backupCodes: config.data.backupCodes });
function twoFactor(op, arg) {
  if (op === 'start') {
    pendingTotp = totp.newSecret();
    const qr = require('qrcode-generator');
    const account = `${config.data.name || os.hostname()}${config.data.deviceId ? ` (${config.data.deviceId})` : ''}`;
    const uri = totp.uri(pendingTotp, account);
    const q = (qr.default || qr)(0, 'M'); q.addData(uri); q.make();
    return { secret: pendingTotp.replace(/(.{4})/g, '$1 ').trim(), svg: q.createSvgTag({ cellSize: 5, margin: 3, scalable: true }) };
  }
  if (op === 'enable') {
    if (!pendingTotp || totp.verify(pendingTotp, arg) <= 0) return { error: 'That code is not right. Enter the newest code the app shows, and check that the phone shows the right time.' };
    const b = totp.newBackupCodes();
    config.set({ totpSecret: config.seal(pendingTotp), backupCodes: b.hashes, totpUsed: totp.stepAt(Date.now()) });
    pendingTotp = null; pushConfig();
    return { codes: b.codes };
  }
  if (op === 'backup') {
    if (!config.data.totpSecret) return { error: 'Two-factor authentication is off.' };
    const b = totp.newBackupCodes(); config.set({ backupCodes: b.hashes }); pushConfig();
    return { codes: b.codes };
  }
  if (op === 'disable') { pendingTotp = null; config.set({ totpSecret: null, backupCodes: [], totpUsed: 0 }); pushConfig(); return {}; }
  throw new Error('Unknown two-factor operation');
}
/** 'ok' when `code` lets a viewer in (no two-factor authentication, a fresh
 *  authenticator code, or an unused backup code, used up now), 'used' for an
 *  authenticator code already used, else 'wrong'. */
function checkCode(code) {
  const secret = config.unseal(config.data.totpSecret);
  if (!secret) return config.data.totpSecret ? 'wrong' : 'ok'; // sealed but unreadable: refuse
  const step = totp.verify(secret, code, { lastUsed: config.data.totpUsed });
  if (step > 0) { config.set({ totpUsed: step }); return 'ok'; }
  if (step < 0) return 'used';
  const i = totp.matchBackup(config.data.backupCodes, code);
  if (i < 0) return 'wrong';
  config.set({ backupCodes: config.data.backupCodes.filter((_, j) => j !== i) }); pushConfig();
  return 'ok';
}
// FRONTEND: the copy, for when this window stands in for the host.
async function keepTwoFactor() {
  try {
    const s = await peer?.call('2fa:secrets');
    if (!s) return;
    if ((s.totpSecret || null) !== config.unseal(config.data.totpSecret) || JSON.stringify(s.backupCodes || []) !== JSON.stringify(config.data.backupCodes)) {
      config.set({ totpSecret: config.seal(s.totpSecret || null), backupCodes: Array.isArray(s.backupCodes) ? s.backupCodes : [] });
    }
  } catch (e) { console.error('Two-factor copy:', e.message); }
}

// --- Updates -----------------------------------------------------------------
// An installed copy asks to update when the server offers a newer installer.
let update = null; let updateShown = ''; let updateChecked = 0;
const canUpdate = () => !SYSTEM_HOST && (process.env.BEAMDESK_UPDATE_TEST === '1'
  || (app.isPackaged && (process.platform === 'win32' || (process.platform === 'linux' && app.getPath('exe').startsWith('/opt/BeamDesk/')))));
async function checkUpdate() {
  if (!canUpdate()) return;
  updateChecked = Date.now();
  try {
    const server = FRONTEND ? faceConfig().server : config.data.server;
    update = await updater.check({ server, current: app.getVersion() });
  } catch (e) { console.error('Update check:', e.message); return; }
  if (!update) return;
  mainWindow?.webContents.send('update', update);
  if (updateShown !== update.version) { updateShown = update.version; showMain(); } // once per version
}
async function installUpdate() {
  if (!update) return 'There is no update.';
  try {
    const file = await updater.download(update, (f) => mainWindow?.webContents.send('update-progress', f));
    if (process.env.BEAMDESK_UPDATE_DRYRUN === '1') { console.log('Update downloaded and checked:', file); return null; }
    const error = await updater.install(file);
    if (error) return error;
    // Windows: the installer closes this copy and starts the new one.
    // Linux: the package restarts the BeamDesk service; otherwise start again here.
    if (process.platform === 'win32') { turningOff = true; app.quit(); } else if (!service.underService()) relaunch();
    return null;
  } catch (e) { return e.message || String(e); }
}

// --- Startup ---------------------------------------------------------------
async function start() {
  config = new Config(path.join(app.getPath('userData'), 'beamdesk.json'), safeStorage);
  const server = serverArg(process.argv) || config.data.server || defaults.server;
  if (server !== config.data.server) config.set({ server });
  if (!SYSTEM_HOST && app.isPackaged && (config.data.startAtLogin || FRONTEND)) { try { service.setAutostart(true, { keepAlive: !SERVICE_ON }); } catch (e) { console.error('Autostart:', e.message); } }
  if (config.data.startAtLogin && service.handOver()) { app.exit(0); return; }
  const show = !SYSTEM_HOST && (service.takeMarker() || !HIDDEN);
  if (process.env.BEAMDESK_SERVER) config.data.server = process.env.BEAMDESK_SERVER;
  input = SYSTEM_HOST && syshost.deskInput ? { controller: syshost.deskInput(), error: null } : FRONTEND ? { controller: null, error: null } : InputController.create();

  protocol.handle('app', (req) => {
    const name = decodeURIComponent(new URL(req.url).pathname);
    const [root, rel] = name.startsWith('/vendor/noble/') ? [NOBLE, name.slice('/vendor/noble'.length)] : [UI, name];
    const file = path.join(root, rel);
    if (!file.startsWith(root + path.sep)) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  const ses = session.defaultSession;
  const PERMS = new Set(['media', 'display-capture', 'fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'speaker-selection']);
  const ours = (url) => String(url).startsWith('app://beamdesk');
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(ours(wc.getURL()) && PERMS.has(perm)));
  ses.setPermissionCheckHandler((wc, perm, origin) => ours(origin) && PERMS.has(perm));
  ses.setDisplayMediaRequestHandler(async (req, cb) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
      // With a single screen some platforms leave display_id empty.
      const source = sources.find((s) => s.display_id === captureDisplayId) || sources[0];
      if (!source) return cb(null);
      cb({ video: source, ...(req.audioRequested && process.platform === 'win32' ? { audio: 'loopback' } : {}) });
    } catch (e) { console.error('Capture failed:', e.message); cb(null); }
  });

  refreshDisplays();
  setupIpc();
  if (!FRONTEND) await applyEmbeddedServer();
  if (SYSTEM_HOST) await startSystemHost();
  createMain(show);
  if (!SYSTEM_HOST) createTray();
  if (FRONTEND) followHost();
  // At start, every 30 minutes, and when someone opens the window.
  setTimeout(checkUpdate, 8000); setInterval(checkUpdate, 30 * 60_000);
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(ev, () => mainWindow.webContents.send('displays', refreshDisplays()));
  }
  powerMonitor.on('resume', () => mainWindow.webContents.send('wake'));
  powerMonitor.on('shutdown', () => { sessionEnding = true; });
  if (process.platform === 'linux' && !SYSTEM_HOST && autologin.lockAfterBoot()) console.log('Signed in by itself after a restart: screen locked.');
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  input.controller?.releaseAll(); audioLoopback.stop();
  // Closed, but meant to stay reachable: come back. Under systemd,
  // Restart=always does that; elsewhere start a new copy, hidden.
  if (!config || !app.isPackaged || turningOff || sessionEnding || SYSTEM_HOST) return; // the service restarts the host
  if (!config.data.startAtLogin) { service.stopService(); return; }
  if (service.underService()) return;
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--hidden'), '--hidden'] });
});
app.on('window-all-closed', () => {});
app.on('activate', showMain);
