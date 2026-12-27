'use strict';
// Electron script (started by test/run.js): src/main/startMenu.js on shortcuts in a temp folder.
const { app, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = process.argv[process.argv.length - 1];
app.setPath('userData', path.join(dir, 'ud'));
const { retarget, targetOf, inCache } = require('../src/main/startMenu');
const { freeId, BASE } = require('../src/main/taskbar');

const results = [];
const check = (name, ok) => results.push({ name, ok: !!ok });
app.whenReady().then(() => {
  try {
    const link = path.join(dir, 'Z Admin.lnk');
    const gone = path.join(os.tmpdir(), 'zacache', 'old', 'Z Admin.exe'); // deleted by an update
    const exe = path.join(dir, 'Моя папка', 'ZAdmin Portable.exe');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    const ids = { appUserModelId: 'electron.app.Z Admin', toastActivatorClsid: '{4AA86938-67DC-4299-A8EE-E642AD9DD8CF}' };

    check('ярлыка нет: новый не создаётся', retarget(link, exe) === false && !fs.existsSync(link));
    shell.writeShortcutLink(link, 'create', { target: gone, ...ids });
    check('битый ярлык переводится на exe', retarget(link, exe) === true && targetOf(link).toLowerCase() === exe.toLowerCase());
    const s = shell.readShortcutLink(link);
    check('ID для уведомлений сохранились', s.appUserModelId === ids.appUserModelId && s.toastActivatorClsid === ids.toastActivatorClsid);
    check('верный ярлык не переписывается', retarget(link, exe) === false);
    check('папка распаковки отличается от обычной', inCache(gone) && inCache('C:\\Users\\LONGNA~1\\Temp\\zacache-test\\1\\a.exe') && !inCache(exe) && !inCache('D:\\Z Admin\\ZAdmin.exe'));

    // the window's own ID on the taskbar: never the one of a pinned button
    const pins = path.join(dir, 'pins');
    check('нет закреплённых: обычный ID окна', freeId(pins) === BASE);
    fs.mkdirSync(pins);
    const pin = (name, appUserModelId) => shell.writeShortcutLink(path.join(pins, name), 'create', { target: exe, appUserModelId });
    pin('Другая.lnk', 'some.other.app');
    check('чужой ярлык не мешает', freeId(pins) === BASE);
    pin('Z Admin.lnk', BASE);
    check('окно закреплено: берётся следующий ID', freeId(pins) === `${BASE}.2`);
    pin('Z Admin (2).lnk', `${BASE}.2`);
    check('закреплено дважды: ещё следующий', freeId(pins) === `${BASE}.3`);
  } catch (err) { check('ошибка: ' + err.message, false); }
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(results));
  app.exit(0);
});
