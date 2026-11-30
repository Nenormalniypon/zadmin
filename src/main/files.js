'use strict';

const fs = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { app, shell } = require('electron');

const CHUNK = 64 * 1024;
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** A single path component that is safe to create on Windows/Linux. */
function safeName(name) {
  if (typeof name !== 'string') throw new Error('Некорректное имя');
  const n = name.normalize('NFC');
  // also no invisible direction marks: "photo‮gpj.exe" shows up as "photoexe.jpg"
  if (!n || n.length > 255 || n === '.' || n === '..' || /[<>:"/\\|?*\x00-\x1f]/.test(n) || /[‎‏‪-‮⁦-⁩]/.test(n) || /[. ]$/.test(n) || RESERVED.test(n)) {
    throw new Error(`Недопустимое имя файла: ${n.slice(0, 80)}`);
  }
  return n;
}

function absPath(p) {
  if (typeof p !== 'string' || p.length > 4096 || p.includes('\0') || !path.isAbsolute(p)) throw new Error('Некорректный путь');
  return path.resolve(p);
}

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 0; i < 1000; i++) {
    const candidate = path.join(dir, i === 0 ? name : `${base} (${i})${ext}`);
    try { await fs.lstat(candidate); } catch { return candidate; }
  }
  throw new Error('Не удалось подобрать имя файла');
}

/**
 * Filesystem operations with open-handle bookkeeping. Used by:
 *  - the host (remote side, wrapped by per-operation authorization tokens),
 *  - the operator (its own "My computer" pane).
 */
class FileStore {
  constructor() {
    this.handles = new Map(); // id -> { fh, mode, size, tmp?, final? }
  }

  async roots() {
    const roots = [];
    const special = [['Рабочий стол', 'desktop'], ['Документы', 'documents'], ['Загрузки', 'downloads']];
    if (process.platform === 'win32') {
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZAB') {
        const p = `${letter}:\\`;
        try { await fs.access(p); roots.push({ name: p, path: p, isDir: true, kind: 'drive' }); } catch { /* no drive */ }
      }
    } else {
      roots.push({ name: '/', path: '/', isDir: true, kind: 'drive' });
    }
    for (const [label, key] of special) {
      try { roots.push({ name: label, path: app.getPath(key), isDir: true, kind: key }); } catch { /* ignore */ }
    }
    roots.push({ name: 'Домашняя папка', path: os.homedir(), isDir: true, kind: 'home' });
    return roots;
  }

  async list(dirPath) {
    const dir = absPath(dirPath);
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const items = await Promise.all(entries.slice(0, 10000).map(async (e) => {
      const full = path.join(dir, e.name);
      let size = 0;
      let mtime = 0;
      try {
        const st = await fs.lstat(full);
        size = st.isFile() ? st.size : 0;
        mtime = st.mtimeMs;
      } catch { /* permission errors */ }
      return { name: e.name, path: full, isDir: e.isDirectory(), isLink: e.isSymbolicLink(), size, mtime };
    }));
    items.sort((a, b) => (b.isDir - a.isDir) || a.name.localeCompare(b.name, 'ru', { numeric: true }));
    return { path: dir, parent: path.dirname(dir) === dir ? null : path.dirname(dir), items };
  }

  async stat(p) {
    const st = await fs.lstat(absPath(p));
    return { isDir: st.isDirectory(), isFile: st.isFile(), size: st.size };
  }

  async openRead(filePath) {
    const p = absPath(filePath);
    const st = await fs.lstat(p);
    if (!st.isFile()) throw new Error('Это не обычный файл');
    const fh = await fs.open(p, 'r');
    const id = crypto.randomBytes(8).toString('hex');
    this.handles.set(id, { fh, mode: 'r', size: st.size });
    return { hid: id, size: st.size };
  }

  async read(hid, offset) {
    const h = this.handles.get(hid);
    if (!h || h.mode !== 'r' || !Number.isSafeInteger(offset) || offset < 0 || offset > h.size) throw new Error('Некорректный запрос чтения');
    const buf = Buffer.alloc(Math.min(CHUNK, h.size - offset));
    const { bytesRead } = await h.fh.read(buf, 0, buf.length, offset);
    return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead);
  }

  async openWrite(dirPath, name, size) {
    const dir = absPath(dirPath);
    const clean = safeName(name);
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Некорректный размер');
    const st = await fs.stat(dir);
    if (!st.isDirectory()) throw new Error('Папка назначения не найдена');
    const final = await uniquePath(dir, clean);
    const tmp = path.join(dir, `.${path.basename(final)}.${crypto.randomBytes(4).toString('hex')}.zadmin-part`);
    const fh = await fs.open(tmp, 'wx');
    const id = crypto.randomBytes(8).toString('hex');
    this.handles.set(id, { fh, mode: 'w', size, tmp, final, written: 0 });
    return { hid: id, name: path.basename(final) };
  }

  async write(hid, offset, bytes) {
    const h = this.handles.get(hid);
    if (!h || h.mode !== 'w' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Некорректный запрос записи');
    const buf = Buffer.from(bytes.buffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes);
    if (buf.length > CHUNK || offset + buf.length > h.size) throw new Error('Запись за пределами файла');
    await h.fh.write(buf, 0, buf.length, offset);
    h.written += buf.length;
    return { ok: true };
  }

  async finishWrite(hid) {
    const h = this.handles.get(hid);
    if (!h || h.mode !== 'w') throw new Error('Некорректный запрос');
    this.handles.delete(hid);
    await h.fh.close();
    if (h.written !== h.size) {
      await fs.rm(h.tmp, { force: true });
      throw new Error('Файл получен не полностью');
    }
    const final = await uniquePath(path.dirname(h.final), path.basename(h.final));
    await fs.rename(h.tmp, final);
    return { path: final, name: path.basename(final) };
  }

  async close(hid) {
    const h = this.handles.get(hid);
    if (!h) return { ok: true };
    this.handles.delete(hid);
    await h.fh.close().catch(() => {});
    if (h.mode === 'w') await fs.rm(h.tmp, { force: true }).catch(() => {});
    return { ok: true };
  }

  async mkdir(dirPath, name) {
    const full = path.join(absPath(dirPath), safeName(name));
    await fs.mkdir(full);
    return { path: full };
  }

  async rename(p, newName) {
    const from = absPath(p);
    const to = path.join(path.dirname(from), safeName(newName));
    try { await fs.lstat(to); throw new Error('Файл с таким именем уже существует'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    await fs.rename(from, to);
    return { path: to };
  }

  async trash(p) {
    const full = absPath(p);
    if (path.dirname(full) === full) throw new Error('Нельзя удалить корень диска');
    await shell.trashItem(full);
    return { ok: true };
  }

  async closeAll() {
    for (const id of [...this.handles.keys()]) await this.close(id);
  }
}

module.exports = { FileStore, absPath, isInside, safeName };
