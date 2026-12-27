'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('banner', {
  end: () => ipcRenderer.invoke('banner:end'),
  collapse: (collapsed) => ipcRenderer.invoke('banner:collapse', !!collapsed),
  chat: () => ipcRenderer.invoke('banner:chat'),
  pen: () => ipcRenderer.invoke('banner:pen'),
  voice: (what) => ipcRenderer.invoke('banner:voice', what),
  onState: (cb) => ipcRenderer.on('banner:state', (_e, d) => cb(d)),
  onInfo: (cb) => ipcRenderer.on('banner:info', (_e, d) => cb(d)),
});
