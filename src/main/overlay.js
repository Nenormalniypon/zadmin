'use strict';

const { BrowserWindow, ipcMain } = require('electron');
const path = require('path');


// same validation as the renderers (tools, shapes, undo): one rule set for both sides
require('../renderer/ink.js');
function cleanStroke(m) {
  return globalThis.ZInk.clean(m, '#ff3b6b');
}

/**
 * Transparent always-on-top window over the shared monitor on the HOST.
 * Click-through, and excluded from screen capture (setContentProtection),
 * so the operator doesn't get the drawing twice (they draw on their own layer).
 */
function createOverlay({ preloadDir, rendererDir, lockDown, onHostStroke, onHostClear, onPenChange }) {
  let win = null;
  let bounds = null;
  let pen = false;
  const points = new Set(); // small windows for pointer rings: { win, freeAt, timer, ready }
  let ghostWin = null;  // the operator's blue cursor
  let ghostReady = null;
  let ghostAt = null;   // where to put it once its page is loaded

  const fromOverlay = (evt) => win && !win.isDestroyed() && evt.sender === win.webContents;

  ipcMain.handle('overlay:stroke', (evt, m) => {
    if (!fromOverlay(evt) || !pen) return false;
    const s = cleanStroke(m);
    if (s) onHostStroke(s);
    return !!s;
  });
  ipcMain.handle('overlay:clear', (evt) => {
    if (!fromOverlay(evt) || !pen) return false;
    onHostClear();
    return true;
  });
  ipcMain.handle('overlay:pen-off', (evt) => {
    if (!fromOverlay(evt)) return false;
    setPen(false);
    return true;
  });

  function ensure() {
    if (win && !win.isDestroyed()) return win;
    const b = bounds;
    win = new BrowserWindow({
      x: b ? b.x : 0, y: b ? b.y : 0, width: b ? b.width : 800, height: b ? b.height : 600,
      transparent: true, frame: false, resizable: false, movable: false, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, hasShadow: false, focusable: false, show: false,
      backgroundColor: '#00000000',
      webPreferences: { preload: path.join(preloadDir, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    lockDown(win.webContents);
    win.setAlwaysOnTop(true, 'pop-up-menu'); // below the red banner ('screen-saver')
    win.setIgnoreMouseEvents(true);
    win.setContentProtection(true);
    // Windows clamps a NEW window to the work area (no taskbar): 1600x860 instead of 1600x900, so the
    // operator's strokes landed higher, the lower the more. setBounds after creation is not clamped.
    if (b) win.setBounds(b);
    win.loadFile(path.join(rendererDir, 'overlay.html'));
    win.once('ready-to-show', () => {
      if (!win || win.isDestroyed()) return;
      if (bounds) win.setBounds(bounds);
      win.showInactive();
    });
    win.on('closed', () => { win = null; pen = false; });
    return win;
  }

  function send(ch, data) {
    const w = ensure();
    if (w.webContents.isLoading()) w.webContents.once('did-finish-load', () => !w.isDestroyed() && w.webContents.send(ch, data));
    else w.webContents.send(ch, data);
  }

  function setPen(on) {
    pen = !!on;
    if (!win || win.isDestroyed()) { if (!pen) return; ensure(); }
    win.setIgnoreMouseEvents(!pen);
    win.setFocusable(pen);
    if (pen) { win.showInactive(); win.focus(); }
    send('overlay:pen', pen);
    onPenChange(pen);
  }

  return {
    cleanStroke,
    /** DIP bounds of the monitor being shared. */
    setBounds(b) {
      bounds = b;
      if (win && !win.isDestroyed() && b) win.setBounds(b);
    },
    draw(m) { const s = cleanStroke(m); if (s) send('overlay:draw', s); return s; },
    clear() { if (win && !win.isDestroyed()) send('overlay:clear', null); },
    point(x, y) { send('overlay:point', { x, y }); },
    /**
     * The pointer ring in its own small window centred on a DIP point. The big drawing layer
     * spans every shared monitor in "all monitors" mode, and Windows doesn't place a window across
     * monitors (with different scaling) reliably, so the ring went missing there.
     */
    /** the operator's blue cursor: a tiny click-through window whose corner is the arrow tip */
    ghostAt(dip) {
      const S = 36;
      if (!ghostWin || ghostWin.isDestroyed()) {
        ghostWin = new BrowserWindow({
          width: S, height: S, transparent: true, frame: false, resizable: false, movable: false, minimizable: false,
          maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, focusable: false, show: false,
          backgroundColor: '#00000000',
          webPreferences: { preload: path.join(preloadDir, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
        });
        lockDown(ghostWin.webContents);
        ghostWin.setAlwaysOnTop(true, 'screen-saver');
        ghostWin.setIgnoreMouseEvents(true);
        ghostWin.setContentProtection(true); // the operator has their own cursor right there
        ghostWin.on('closed', () => { ghostWin = null; });
        const w0 = ghostWin;
        ghostReady = false;
        w0.webContents.once('did-finish-load', () => {
          ghostReady = true;
          if (w0.isDestroyed()) return;
          w0.webContents.send('overlay:ghost', true);
          if (ghostAt) { w0.setBounds(ghostAt); w0.showInactive(); }
        });
        w0.loadFile(path.join(rendererDir, 'overlay.html'));
      }
      ghostAt = { x: Math.round(dip.x) - 3, y: Math.round(dip.y) - 2, width: S, height: S };
      if (!ghostReady) return;
      ghostWin.setBounds(ghostAt);
      if (!ghostWin.isVisible()) ghostWin.showInactive();
    },
    ghostHide() {
      ghostAt = null;
      if (ghostWin && !ghostWin.isDestroyed()) ghostWin.hide();
    },
    /** each ring gets its own window, so several can be on screen at once (like on the operator's side) */
    pointAt(dip) {
      const S = 220;
      const now = Date.now();
      for (const p of points) if (p.win.isDestroyed()) points.delete(p);
      let slot = [...points].find((p) => p.freeAt <= now);
      if (!slot && points.size >= 12) slot = [...points].sort((a, b) => a.freeAt - b.freeAt)[0]; // the oldest ring makes room
      if (!slot) {
        const w = new BrowserWindow({
          width: S, height: S, transparent: true, frame: false, resizable: false, movable: false, minimizable: false,
          maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, focusable: false, show: false,
          backgroundColor: '#00000000',
          webPreferences: { preload: path.join(preloadDir, 'overlay-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
        });
        lockDown(w.webContents);
        w.setAlwaysOnTop(true, 'screen-saver');
        w.setIgnoreMouseEvents(true);
        w.setContentProtection(true); // the operator draws the same ring on their side
        slot = { win: w, freeAt: 0, timer: 0, ready: new Promise((r) => w.webContents.once('did-finish-load', r)) };
        points.add(slot);
        w.loadFile(path.join(rendererDir, 'overlay.html'));
      }
      const p = slot;
      p.freeAt = now + 1800;
      clearTimeout(p.timer);
      p.ready.then(() => {
        if (p.win.isDestroyed()) return;
        p.win.setBounds({ x: Math.round(dip.x - S / 2), y: Math.round(dip.y - S / 2), width: S, height: S });
        p.win.showInactive();
        p.win.webContents.send('overlay:point', { x: 0.5, y: 0.5 });
        clearTimeout(p.timer);
        p.timer = setTimeout(() => { if (!p.win.isDestroyed()) p.win.hide(); }, 1700);
      });
    },
    setPen,
    get pen() { return pen; },
    isWindow: (w) => !!win && w === win,
    destroy() {
      pen = false;
      for (const p of points) { clearTimeout(p.timer); if (!p.win.isDestroyed()) p.win.destroy(); }
      points.clear();
      if (ghostWin && !ghostWin.isDestroyed()) ghostWin.destroy();
      ghostWin = null;
      ghostAt = null;
      const w = win;
      win = null;
      if (w && !w.isDestroyed()) w.destroy();
    },
  };
}

module.exports = { createOverlay, cleanStroke };
