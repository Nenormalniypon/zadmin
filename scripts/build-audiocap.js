'use strict';
// Builds audiocap/ (Rust) into vendor/audio/zaudiocap.exe: the computer sound without Z Admin's own
// sound (src/main/sysAudio.js). Without cargo an already built helper is kept; without both the app
// still works and takes the computer sound the old way.
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const out = path.join(root, 'vendor', 'audio', 'zaudiocap.exe');
const built = path.join(root, 'audiocap', 'target', 'release', 'zaudiocap.exe');

const r = spawnSync('cargo', ['build', '--release', '--manifest-path', path.join(root, 'audiocap', 'Cargo.toml')], { stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status === 0 && fs.existsSync(built)) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.copyFileSync(built, out);
  console.log(`build-audiocap: ${path.relative(root, out)} ${(fs.statSync(out).size / 1024).toFixed(0)} KB`);
} else if (fs.existsSync(out)) {
  console.warn('build-audiocap: cargo failed, the helper built before is kept');
} else {
  console.warn('build-audiocap: no cargo and no helper: the computer sound will include Z Admin\'s own sound');
}
