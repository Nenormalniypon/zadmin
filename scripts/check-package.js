'use strict';

// After `electron-builder`: start the packaged Electron in node mode and make sure the
// native input module (koffi + SendInput) actually loads from inside app.asar.
const { execFileSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const exe = path.join(root, 'release', 'win-unpacked', 'Z Admin.exe');
if (!fs.existsSync(exe)) {
  console.error('check-package: не найден ' + exe);
  process.exit(1);
}

const probe = `
const path = require('path');
const asar = path.join(path.dirname(process.execPath), 'resources', 'app.asar');
const { InputInjector } = require(path.join(asar, 'src', 'main', 'inputInjector.js'));
const api = new InputInjector()._lib();
if (api.size !== 40) throw new Error('unexpected INPUT size ' + api.size);
require(path.join(asar, 'node_modules', 'ws'));
console.log('ok');
`;

try {
  const out = execFileSync(exe, ['-e', probe], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30000 });
  if (!out.includes('ok')) throw new Error(out);
  console.log('check-package: модули ввода в собранном exe работают');
} catch (err) {
  console.error('check-package: ОШИБКА, в собранном exe не загружается модуль ввода:\n' + (err.stderr || err.message));
  process.exit(1);
}
