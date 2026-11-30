'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlay', {
  stroke: (m) => ipcRenderer.invoke('overlay:stroke', m),
  clear: () => ipcRenderer.invoke('overlay:clear'),
  penOff: () => ipcRenderer.invoke('overlay:pen-off'),
  onDraw: (cb) => ipcRenderer.on('overlay:draw', (_e, m) => cb(m)),
  onGhost: (cb) => ipcRenderer.on('overlay:ghost', (_e, on) => cb(on)),
  onPoint: (cb) => ipcRenderer.on('overlay:point', (_e, m) => cb(m)),
  onClear: (cb) => ipcRenderer.on('overlay:clear', () => cb()),
  onPen: (cb) => ipcRenderer.on('overlay:pen', (_e, on) => cb(on)),
});
