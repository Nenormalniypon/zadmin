'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// Host popups (connection request, chat): a narrow API, the main process checks the sender.
contextBridge.exposeInMainWorld('popup', {
  init: () => ipcRenderer.invoke('popup:init'),
  send: (type, data) => ipcRenderer.invoke('popup:msg', String(type), data),
  close: () => ipcRenderer.invoke('popup:close'),
  on: (cb) => ipcRenderer.on('popup:event', (_e, ev) => cb(ev)),
  // a file dropped on the chat window: its path on disk (the main process checks it)
  pathForFile: (f) => { try { return webUtils.getPathForFile(f) || ''; } catch { return ''; } },
});
