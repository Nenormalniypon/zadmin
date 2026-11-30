'use strict';

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

/**
 * Session history in %APPDATA%/z-admin/history.json: who, when, how long, what was allowed and
 * how many files went each way. Both roles: 'op' (I connected to someone) and 'host' (someone
 * connected to me). Newest first, at most MAX entries.
 */
const MAX = 300;
let cache = null;
const file = () => path.join(app.getPath('userData'), 'history.json');

function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { cache = []; }
  if (!Array.isArray(cache)) cache = [];
  return cache;
}
function save() {
  try { fs.writeFileSync(file(), JSON.stringify(load().slice(0, MAX))); } catch { /* disk full etc. */ }
}

/** A session started. Returns the live entry; call finish() on it when it ends. */
function start({ role, peer, ip = '', rights = [], fp = '' }) {
  const e = { role, peer: String(peer || '').slice(0, 64), ip: String(ip || '').slice(0, 64), start: Date.now(), end: 0, rights: [...new Set(rights)], up: 0, down: 0, reason: '' };
  if (fp) e.fp = String(fp).slice(0, 200); // the operator's key, so "trust without asking" can be set later
  load().unshift(e);
  if (cache.length > MAX) cache.length = MAX;
  save();
  return e;
}

function addRights(e, rights) {
  if (!e) return;
  e.rights = [...new Set([...e.rights, ...rights])];
  save();
}

/** files: dir 'up' = operator -> host, 'down' = host -> operator */
function countFile(e, dir) {
  if (!e || (dir !== 'up' && dir !== 'down')) return;
  e[dir]++;
  clearTimeout(countFile.t);
  countFile.t = setTimeout(save, 2000);
}

function finish(e, reason) {
  if (!e || e.end) return;
  e.end = Date.now();
  e.reason = String(reason || '').slice(0, 200);
  save();
}

const list = () => load().slice();
function clear() { cache = []; save(); }

module.exports = { start, addRights, countFile, finish, list, clear };
