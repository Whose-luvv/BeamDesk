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

if (process.env.BEAMDESK_PROFILE) app.setPath('userData', path.resolve(process.env.BEAMDESK_PROFILE));

// --- Chromium tuning -------------------------------------------------------
const sw = app.commandLine;
// Show every frame the moment it is decoded instead of buffering for smoothness.
sw.appendSwitch('force-fieldtrials', 'WebRTC-ForcePlayoutDelay/min_ms:0,max_ms:0/WebRTC-ForceSendPlayoutDelay/min_ms:0,max_ms:0/WebRTC-StrictPacingAndProbing/4.0,2875,80,40,-60,3/WebRTC-Bwe-ProbingConfiguration/alr_interval:1s,alr_scale:2/');
// The host window is usually hidden; it must keep full speed there.
sw.appendSwitch('disable-renderer-backgrounding');
sw.appendSwitch('disable-background-timer-throttling');
sw.appendSwitch('disable-backgrounding-occluded-windows');
// Incoming connections start a capture with nobody clicking anything.
sw.appendSwitch('disable-features', 'GetDisplayMediaRequiresUserActivation,WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion');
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
  const { accessKey, devices, ...rest } = config.data;
  return {
    ...rest,
    name: rest.name || os.hostname(),
    accessKey: config.unseal(accessKey),
    devices: devices.map(({ password, ...d }) => ({ ...d, hasPassword: !!password })),
    inputError: input.error,
    embeddedRunning: !!embedded, embeddedError,
    addresses: localAddresses(),
    platform: process.platform, version: app.getVersion(),
    autoSignIn: autologin.state(),
  };
}
const pushConfig = () => mainWindow?.webContents.send('config', publicConfig());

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
  mainWindow.once('ready-to-show', () => { if (show) mainWindow.show(); });
  mainWindow.on('close', (e) => { if (!quitting) { e.preventDefault(); mainWindow.hide(); } });
  // If the page that serves incoming connections dies, bring it back.
  mainWindow.webContents.on('render-process-gone', () => { hostActive(false); if (!quitting) mainWindow.reload(); });
}
function showMain() {
  if (!mainWindow) return;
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
    config.data.startAtLogin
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
  config.set({ startAtLogin: false });
  try { service.setAutostart(false); } catch (e) { console.error('Autostart:', e.message); }
  quitForGood();
}
function quitForGood() { turningOff = true; quitting = true; service.stopService(); app.quit(); }

// --- While somebody is connected -------------------------------------------
function hostActive(on) {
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
  handleMain('config:set', async (patch) => {
    const p = { ...patch };
    delete p.devices;
    if ('accessKey' in p) p.accessKey = config.seal(p.accessKey);
    config.set(p);
    if ('startAtLogin' in p) { service.setAutostart(config.data.startAtLogin); updateTray(); }
    if ('embeddedServer' in p || 'embeddedPort' in p) await applyEmbeddedServer();
    pushConfig();
    return publicConfig();
  });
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
  handleMain('clipboard:read', () => clipboard.readText());
  handleMain('clipboard:write', (t) => clipboard.writeText(String(t)));
  handleMain('attention', showMain);
  for (const [name, fn] of Object.entries(files)) handleMain(`files:${name}`, fn);

  ipcMain.on('host:active', (e, on) => { if (fromMain(e)) hostActive(on); });
  ipcMain.on('notify', (e, title, body) => { if (fromMain(e) && Notification.isSupported()) new Notification({ title, body, icon: ICON }).show(); });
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

// --- Startup ---------------------------------------------------------------
async function start() {
  config = new Config(path.join(app.getPath('userData'), 'beamdesk.json'), safeStorage);
  const server = serverArg(process.argv) || config.data.server || defaults.server;
  if (server !== config.data.server) config.set({ server });
  if (app.isPackaged && config.data.startAtLogin) { try { service.setAutostart(true); } catch (e) { console.error('Autostart:', e.message); } }
  if (config.data.startAtLogin && service.handOver()) { app.exit(0); return; }
  const show = service.takeMarker() || !HIDDEN;
  if (process.env.BEAMDESK_SERVER) config.data.server = process.env.BEAMDESK_SERVER;
  input = InputController.create();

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
  await applyEmbeddedServer();
  createMain(show);
  createTray();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(ev, () => mainWindow.webContents.send('displays', refreshDisplays()));
  }
  powerMonitor.on('resume', () => mainWindow.webContents.send('wake'));
  powerMonitor.on('shutdown', () => { sessionEnding = true; });
  mainWindow.on('session-end', () => { sessionEnding = true; }); // Windows: signing out or shutting down
  if (process.platform === 'linux' && autologin.lockAfterBoot()) console.log('Signed in by itself after a restart: screen locked.');
}

app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  input.controller?.releaseAll(); audioLoopback.stop();
  // Closed, but meant to stay reachable: come back. Under systemd,
  // Restart=always does that; elsewhere start a new copy, hidden.
  if (!config || !app.isPackaged || turningOff || sessionEnding) return;
  if (!config.data.startAtLogin) { service.stopService(); return; }
  if (service.underService()) return;
  app.relaunch({ args: [...process.argv.slice(1).filter((a) => a !== '--hidden'), '--hidden'] });
});
app.on('window-all-closed', () => {});
app.on('activate', showMain);
