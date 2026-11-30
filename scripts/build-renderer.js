'use strict';

// Bundles the renderer and copies local assets (icon font, logo) - the app
// never loads anything from the network.
const path = require('path');
const fs = require('fs');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const dist = path.join(root, 'src/renderer/dist');
fs.mkdirSync(path.join(dist, 'fonts'), { recursive: true });

fs.copyFileSync(path.join(root, 'node_modules/material-symbols/material-symbols-rounded.woff2'), path.join(dist, 'fonts/symbols.woff2'));
fs.copyFileSync(path.join(root, 'assets/logo.svg'), path.join(dist, 'logo.svg'));

for (const [entry, out] of [['app.js', 'bundle.js'], ['popup.js', 'popup.js']]) esbuild.buildSync({
  entryPoints: [path.join(root, 'src/renderer', entry)],
  bundle: true,
  outfile: path.join(dist, out),
  format: 'esm',
  platform: 'browser',
  target: 'chrome130',
  minify: process.argv.includes('--minify'),
  legalComments: 'none',
  logLevel: 'info',
});

// Windows XP style (test version): own XP-manner icons as CSS
const xp = require('./build-xp-icons').build(path.join(dist, 'xp-icons.css'));
console.log(`  xp-icons.css  ${xp.icons} icons, ${xp.drawings} drawings, ${(xp.bytes / 1024).toFixed(0)}kb`);
