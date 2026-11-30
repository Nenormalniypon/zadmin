'use strict';

// Builds the portable exe from release/win-unpacked with our own launcher (launcher/, Rust):
//   [zlaunch.exe with the app icon and version][zstd stream of all app files][256-byte footer]
// Stream: for each file  u16 path length, UTF-8 path with '/', u64 size, bytes;  then u16 0.
// zstd level 19 with long-distance matching: ~113 MB instead of ~145 MB with NSIS/zlib,
// unpacks in about a second.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const product = pkg.build.productName;
const test = pkg.name !== 'z-admin';
const appDir = path.join(root, 'release', 'win-unpacked');
const exeName = `${product}.exe`;
const outName = (pkg.build.nsis && pkg.build.nsis.artifactName ? pkg.build.nsis.artifactName : `${product.replace(/\s+/g, '')}-Portable-\${version}.exe`).replace('${version}', pkg.version);
const out = path.join(root, 'release', outName);

function walk(dir, base = dir, list = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, list);
    else list.push({ abs: p, rel: path.relative(base, p).split(path.sep).join('/') });
  }
  return list;
}

function fixed(str, len) {
  const b = Buffer.alloc(len);
  const s = Buffer.from(String(str), 'utf8');
  if (s.length >= len) throw new Error(`pack-launcher: "${str}" is too long for ${len} bytes`);
  s.copy(b);
  return b;
}

const t0 = Date.now();
if (!fs.existsSync(path.join(appDir, exeName))) throw new Error('pack-launcher: no ' + path.join(appDir, exeName));

// 1. the launcher itself; build.rs puts the app icon and version info into it
const ver = pkg.version.replace(/-.*$/, '').split('.').concat(['0', '0', '0']).slice(0, 4).join(',');
execFileSync('cargo', ['build', '--release', '--quiet'], {
  cwd: path.join(root, 'launcher'),
  stdio: 'inherit',
  env: {
    ...process.env,
    ZL_PRODUCT: product,
    ZL_VERSION: pkg.version,
    ZL_FILEVER: ver,
    ZL_COMPANY: pkg.author || 'zkito',
    ZL_COPYRIGHT: pkg.build.copyright || '',
    ZL_FILENAME: outName,
    ZL_ICON: path.join(root, 'assets', 'icon.ico'),
  },
});
const stub = path.join(root, 'launcher', 'target', 'release', 'zlaunch.exe');

// 2. all app files in one stream
const files = walk(appDir);
const parts = [];
let raw = 0;
for (const f of files) {
  const data = fs.readFileSync(f.abs);
  const name = Buffer.from(f.rel, 'utf8');
  const head = Buffer.alloc(2 + name.length + 8);
  head.writeUInt16LE(name.length, 0);
  name.copy(head, 2);
  head.writeBigUInt64LE(BigInt(data.length), 2 + name.length);
  parts.push(head, data);
  raw += data.length;
}
parts.push(Buffer.alloc(2));
const P = zlib.constants;
const payload = zlib.zstdCompressSync(Buffer.concat(parts), {
  params: {
    [P.ZSTD_c_compressionLevel]: 19,
    [P.ZSTD_c_windowLog]: 27,
    [P.ZSTD_c_enableLongDistanceMatching]: 1,
    [P.ZSTD_c_checksumFlag]: 1,
    [P.ZSTD_c_nbWorkers]: 8,
  },
});
const hash = crypto.createHash('sha256').update(payload).digest('hex');

// 3. footer (must match launcher/src/main.rs read_footer)
const stubBuf = fs.readFileSync(stub);
const footer = Buffer.alloc(256);
Buffer.from('ZALNCH01').copy(footer, 0);
footer.writeBigUInt64LE(BigInt(stubBuf.length), 8);
footer.writeBigUInt64LE(BigInt(payload.length), 16);
footer.writeBigUInt64LE(BigInt(raw), 24);
footer.writeBigUInt64LE(BigInt(files.length), 32);
fixed(`${pkg.version}-${hash.slice(0, 12)}`, 64).copy(footer, 40);
fixed(exeName, 64).copy(footer, 104);
fixed(test ? 'zacache-test' : 'zacache', 32).copy(footer, 168);
fixed(product, 32).copy(footer, 200);
fixed(pkg.name, 24).copy(footer, 232);

fs.writeFileSync(out, Buffer.concat([stubBuf, payload, footer]));
const mb = (n) => (n / 1048576).toFixed(1);
console.log(`pack-launcher: ${outName}  ${mb(fs.statSync(out).size)} MB (app ${mb(raw)} MB, ${files.length} files, ${((Date.now() - t0) / 1000).toFixed(0)} s)`);
