'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...a) => ipcRenderer.invoke(`viewer:${name}`, ...a);
contextBridge.exposeInMainWorld('native', {
  params: call('params'), setTitle: call('title'), close: call('close'),
  connected: call('connected'), badPassword: call('bad-password'),
  readClipboard: call('clipboard-read'), writeClipboard: call('clipboard-write'),
  downloads: { open: call('download-open'), write: call('download-write'), close: call('download-close'), show: call('show-downloads') },
});
