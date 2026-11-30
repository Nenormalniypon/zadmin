'use strict';

const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('path');

/**
 * Small host-side windows that live outside the main Z Admin window: the connection request and the
 * chat. They stay above everything, don't show up in the taskbar, and talk to the main process only
 * through 'popup:*' channels that check which popup is sending.
 */
function createPopups({ preloadDir, rendererDir, lockDown, getTheme }) {
  const wins = new Map(); // kind -> { win, payload, onMessage, onClosed }

  const fromKind = (evt) => {
    for (const [kind, p] of wins) if (!p.win.isDestroyed() && evt.sender === p.win.webContents) return kind;
    return null;
  };
  ipcMain.handle('popup:init', (evt) => {
    const kind = fromKind(evt);
    if (!kind) throw new Error('forbidden');
    return { kind, payload: wins.get(kind).payload, theme: getTheme() };
  });
  ipcMain.handle('popup:msg', (evt, type, data) => {
    const kind = fromKind(evt);
    if (!kind || typeof type !== 'string') throw new Error('forbidden');
    const p = wins.get(kind);
    return p.onMessage ? p.onMessage(type, data) : null;
  });
  ipcMain.handle('popup:close', (evt) => {
    const kind = fromKind(evt);
    if (kind) close(kind);
    return true;
  });

  function open(kind, { width, height, payload, onMessage, onClosed, resizable = false, focus = true, corner = false, at = null, closeOnBlur = false }) {
    const old = wins.get(kind);
    if (old && !old.win.isDestroyed()) {
      old.payload = payload;
      old.onMessage = onMessage;
      old.onClosed = onClosed;
      old.win.webContents.send('popup:event', { type: 'payload', data: payload });
      old.win.show();
      if (focus) old.win.focus();
      return old.win;
    }
    const { workArea } = screen.getPrimaryDisplay();
    height = Math.min(height, workArea.height - 24); // small screens: the card scrolls instead of running off the screen
    let x = corner ? workArea.x + workArea.width - width - 16 : Math.round(workArea.x + (workArea.width - width) / 2);
    let y = corner ? workArea.y + workArea.height - height - 16 : Math.round(workArea.y + (workArea.height - height) / 2);
    if (at) ({ x, y } = at);
    const t = getTheme();
    const win = new BrowserWindow({
      width, height, x, y, minWidth: kind === 'tray' ? 260 : 300, minHeight: kind === 'reply' || kind === 'tray' ? 160 : 300,
      frame: false, resizable, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, show: false,
      backgroundColor: kind === 'tray' ? '#00000000' : t && t.dark ? '#1d1b20' : '#fef7ff',
      transparent: kind === 'tray', // the menu card has round corners
      title: { permission: 'Z Admin: запрос на подключение', consent: 'Z Admin: подтверждение', chat: 'Z Admin: чат', reply: 'Z Admin: новое сообщение', tray: 'Z Admin', sas: 'Z Admin: код сверки' }[kind] || 'Z Admin',
      webPreferences: { preload: path.join(preloadDir, 'popup-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: kind === 'chat', autoplayPolicy: 'no-user-gesture-required' },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setContentProtection(true); // consent and chat windows never show up in the operator's picture
    lockDown(win.webContents);
    const entry = { win, payload, onMessage, onClosed };
    wins.set(kind, entry);
    win.loadFile(path.join(rendererDir, 'popup.html'), { hash: kind });
    win.once('ready-to-show', () => { if (!win.isDestroyed()) { if (focus) win.show(); else win.showInactive(); } });
    if (closeOnBlur) win.on('blur', () => setTimeout(() => close(kind), 60));
    win.on('closed', () => {
      if (wins.get(kind) === entry) wins.delete(kind);
      if (entry.onClosed) entry.onClosed();
    });
    return win;
  }

  function send(kind, type, data) {
    const p = wins.get(kind);
    if (p && !p.win.isDestroyed()) p.win.webContents.send('popup:event', { type, data });
  }

  function close(kind) {
    const p = wins.get(kind);
    if (!p) return;
    wins.delete(kind);
    p.onClosed = null; // closed by us, not by the user
    if (!p.win.isDestroyed()) p.win.destroy();
  }

  const isOpen = (kind) => { const p = wins.get(kind); return !!p && !p.win.isDestroyed(); };
  const focus = (kind) => { const p = wins.get(kind); if (p && !p.win.isDestroyed()) { p.win.show(); p.win.focus(); } };
  const broadcastTheme = () => { for (const kind of wins.keys()) send(kind, 'theme', getTheme()); };

  const win = (kind) => { const p = wins.get(kind); return p && !p.win.isDestroyed() ? p.win : null; };
  return { open, send, close, isOpen, focus, broadcastTheme, win };
}

module.exports = { createPopups };
