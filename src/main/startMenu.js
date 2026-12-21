'use strict';

// The Start menu shortcut. Windows needs one to show notifications, so Electron writes
// "<product>.lnk" itself at the first notification of every run. It points at the running exe,
// and for the portable build that is the unpacked copy in %TEMP%\zacache, which is gone after an
// update or a cache cleanup. Here the shortcut is turned to the exe the user really has: at start
// (left over from an older version, the exe was moved or renamed) and after a notification.
// Only an existing shortcut is changed, none is created.

const fs = require('fs');
const path = require('path');
const { app, shell, Notification } = require('electron');

const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const inCache = (p) => /[\\/]zacache[^\\/]*[\\/]/i.test(p); // the launcher's unpack folder; by name, %TEMP% may be a short path (NAME~1)
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

const linkFile = () => path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', `${path.basename(process.execPath, '.exe')}.lnk`);

/** Current target of the shortcut, '' when there is no (readable) shortcut. */
function targetOf(link) {
  try { return shell.readShortcutLink(link).target || ''; } catch { return ''; }
}

/** Points an existing shortcut at exe; its notification IDs stay. true = changed. */
function retarget(link, exe) {
  const cur = targetOf(link);
  if (!cur || same(cur, exe)) return false;
  return shell.writeShortcutLink(link, 'update', { target: exe, cwd: path.dirname(exe) });
}

// automatic tests (test/run.js): no toasts, the user's real Start menu stays untouched
const TESTING = !!process.env.ZADMIN_E2E;

let wanted = ''; // the exe the shortcut should start
let log = () => {};

function fix() {
  if (!wanted) return;
  try {
    if (retarget(linkFile(), wanted)) log(`ярлык в меню «Пуск» ведёт на ${wanted}`);
  } catch (err) { log('ярлык в меню «Пуск»: ' + (err && err.message)); }
}

function initStartMenu(appLog) {
  if (process.platform !== 'win32' || !app.isPackaged || TESTING) return;
  log = appLog;
  // started not by the launcher (restart as administrator): keep what a normal start has written
  const before = targetOf(linkFile());
  const portable = process.env.PORTABLE_EXECUTABLE_FILE || (before && !inCache(before) ? before : '');
  if (portable && isFile(portable)) wanted = portable;
  fix();
}

/** All notifications go through here: Electron rewrites the shortcut when it shows the first one. */
function notify(options) {
  if (TESTING) return;
  const n = new Notification(options);
  n.on('show', fix);
  n.show();
  setTimeout(fix, 3000);
}

module.exports = { initStartMenu, notify, retarget, targetOf, inCache };
