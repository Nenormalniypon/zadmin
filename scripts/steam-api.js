'use strict';

// Copies Valve's official steam_api64.dll (Steamworks SDK redistributable, shipped inside the
// npm package steamworks.js 0.4.0, a devDependency) into vendor/steam for the Steam tunnel.
// The DLL is not kept in the repository; its SHA-256 is pinned here.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SHA256 = '1add7f151fa644870a735ae86e68d1f019f296130d8e7c0a7ed3ecc7482dccbc';
const root = path.join(__dirname, '..');
const src = path.join(root, 'node_modules', 'steamworks.js', 'dist', 'win64', 'steam_api64.dll');
const dst = path.join(root, 'vendor', 'steam', 'steam_api64.dll');

const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

if (fs.existsSync(dst) && sha(dst) === SHA256) process.exit(0);
if (!fs.existsSync(src)) {
  console.error('steam-api: нет ' + src + ' (сделайте npm install)');
  process.exit(1);
}
if (sha(src) !== SHA256) {
  console.error('steam-api: SHA-256 steam_api64.dll не совпадает, файл не скопирован');
  process.exit(1);
}
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.copyFileSync(src, dst);
console.log('steam-api: steam_api64.dll скопирован в vendor/steam');
