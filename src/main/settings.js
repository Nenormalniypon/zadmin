'use strict';

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

/**
 * Small JSON settings store in %APPDATA%/z-admin/settings.json.
 * Secrets (the identity private key) are encrypted with the OS keystore
 * (DPAPI on Windows) via Electron safeStorage when available.
 */
class Settings {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'settings.json');
    this.data = {};
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')) || {};
    } catch { this.data = {}; }
  }

  get(key, fallback) {
    return Object.prototype.hasOwnProperty.call(this.data, key) ? this.data[key] : fallback;
  }

  set(key, value) {
    this.data[key] = value;
    this.save();
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  setSecret(key, plain) {
    if (safeStorage.isEncryptionAvailable()) {
      this.set(key, { enc: 'safeStorage', data: safeStorage.encryptString(plain).toString('base64') });
    } else {
      this.set(key, { enc: 'none', data: plain });
    }
  }

  getSecret(key) {
    const v = this.get(key);
    if (!v || typeof v !== 'object') return null;
    try {
      if (v.enc === 'safeStorage') return safeStorage.decryptString(Buffer.from(v.data, 'base64'));
      if (v.enc === 'none') return v.data;
    } catch { /* keystore changed -> regenerate */ }
    return null;
  }
}

module.exports = { Settings };
