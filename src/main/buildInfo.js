'use strict';

const { app } = require('electron');
const path = require('path');
const crypto = require('crypto');

/**
 * Version and SHA-256 of this build (the whole app.asar), so two peers can tell whether they run the
 * same Z Admin. Not a protection against a deliberately modified copy (it could report any hash), but
 * it shows a mismatch between honest copies: an old version or a build from somewhere else.
 * Running from sources there is no build: 'dev' (tests may set ZADMIN_TEST_BUILD / ZADMIN_TEST_VERSION).
 */
let pending = null;

function hashAsar() {
  const file = path.join(process.resourcesPath, 'app.asar');
  // Electron's fs shows app.asar as a folder; original-fs reads the real file
  const ofs = require('original-fs');
  return new Promise((resolve) => {
    const h = crypto.createHash('sha256');
    const s = ofs.createReadStream(file);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex').toUpperCase()));
    s.on('error', () => resolve('unknown'));
  });
}

function getBuildInfo() {
  if (!pending) {
    const fake = process.env.ZADMIN_TEST_BUILD;
    pending = (fake ? Promise.resolve(fake) : app.isPackaged ? hashAsar() : Promise.resolve('dev'))
      .then((build) => ({ version: process.env.ZADMIN_TEST_VERSION || app.getVersion(), build }));
  }
  return pending;
}

module.exports = { getBuildInfo };
