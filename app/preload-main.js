'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const on = (name) => (fn) => { ipcRenderer.on(name, (e, ...a) => fn(...a)); };
const call = (name) => (...a) => ipcRenderer.invoke(name, ...a);
contextBridge.exposeInMainWorld('native', {
  getConfig: call('config:get'), setConfig: call('config:set'), onConfig: on('config'),
  setAutoSignIn: call('autologin:set'), forgetDevice: call('device:forget'), renameDevice: call('device:rename'), openViewer: call('viewer:open'),
  displays: call('displays'), onDisplays: on('displays'), selectCapture: call('capture:select'), nativeCapture: call('capture:native'), prepareAudio: call('audio:prepare'),
  readClipboard: call('clipboard:read'), writeClipboard: call('clipboard:write'),
  attention: call('attention'), notify: (t, b) => ipcRenderer.send('notify', t, b),
  setActive: (v) => ipcRenderer.send('host:active', v), input: (...a) => ipcRenderer.send('input', ...a),
  onCursor: on('cursor'), onEndAll: on('end-all'), onWake: on('wake'),
  // Windows with the BeamDesk service (app/link.js).
  setLoginScreen: call('loginscreen:set'), mirror: (state) => ipcRenderer.send('mirror', state), onCommand: on('command'),
  remoteState: call('remote:state'), remoteCommand: call('remote:command'), onRemote: on('remote'),
  // Two-factor authentication (app/totp.js).
  twoFactor: call('2fa'), checkCode: call('2fa:check'),
  // Updates (app/updater.js).
  getUpdate: call('update:get'), checkUpdate: call('update:check'), installUpdate: call('update:install'), onUpdate: on('update'), onUpdateProgress: on('update-progress'),
  files: Object.fromEntries(['list', 'openRead', 'read', 'openWrite', 'write', 'close'].map((n) => [n, call(`files:${n}`)])),
});
