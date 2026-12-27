'use strict';

// The window's taskbar button. Windows draws it with the window's own icon (win.setIcon), and a new
// icon recolours the button in place, but only while nothing else gives the button an icon:
//  - no icon file in setAppDetails: Explorer reads it once per app ID and never again;
//  - no shortcut with the same app ID (Start menu, pinned): its icon would be shown instead.
// So the window has an ID of its own, other than the one Electron gives the Start menu shortcut.
// A button pinned from the open window gets the window's ID; then the window takes the next free
// one: the pinned button keeps its icon, the open window has a live button next to it.

const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

const BASE = 'dev.zkito.zadmin.window';
const pinnedDir = () => path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');

/** App IDs of the shortcuts in a folder. */
function idsIn(dir) {
  const ids = new Set();
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return ids; }
  for (const name of names) {
    if (!/\.lnk$/i.test(name)) continue;
    try { ids.add(shell.readShortcutLink(path.join(dir, name)).appUserModelId); } catch { /* not readable */ }
  }
  return ids;
}

/** The first ID no pinned shortcut has. */
function freeId(dir) {
  const taken = idsIn(dir);
  let id = BASE;
  for (let n = 2; taken.has(id); n++) id = `${BASE}.${n}`;
  return id;
}

const current = new WeakMap(); // window -> its app ID
function applyId(win) {
  const appId = freeId(pinnedDir());
  if (current.get(win) === appId) return;
  current.set(win, appId);
  win.setAppDetails({
    appId,
    // what a button pinned from this window starts: the exe the user has, not the unpacked copy
    relaunchCommand: `"${process.env.PORTABLE_EXECUTABLE_FILE || process.execPath}"`,
    relaunchDisplayName: 'Z Admin',
  });
}

/** The themed logo on the window and its taskbar button. */
function setWindowIcon(win, img, log) {
  if (process.platform === 'win32') {
    try { applyId(win); } catch (err) { log('taskbar: ' + (err && err.message)); }
  }
  win.setIcon(img);
}

module.exports = { setWindowIcon, freeId, BASE };
