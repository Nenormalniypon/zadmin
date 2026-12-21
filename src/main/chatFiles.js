'use strict';

// Files sent through the chat ("like in a messenger"), both roles, main process side.
//
//  - Outgoing: the user picks a file (dialog) or drops one on the chat. Only those files can be read,
//    by id, in pieces: the renderer pulls them and pushes them into the 'chatfile' data channel.
//  - Incoming: the renderer pushes received pieces here; they go to a private temp folder
//    (userData/chat-in), never next to the user's files. Nothing is opened or run: the file lands on
//    disk only where the user saves it themselves («Сохранить» → save dialog).
//  - Everything is forgotten and the temp folder emptied when the session ends.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { app, dialog, shell } = require('electron');
const { safeName } = require('./files');

const MAX_SIZE = 100 * 1024 * 1024; // keep in sync with the renderer (chatFileLink.js)
const MAX_READ = 1024 * 1024;
const RISKY_EXT = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|lnk|url|reg|dll|cpl|jar|appx|msix|iso|img|vhd|vhdx|chm|inf|sys|scf|gadget)$/i;

const newId = () => crypto.randomBytes(8).toString('hex');
const isId = (id) => typeof id === 'string' && /^[0-9a-f]{16}$/.test(id);

/** A name from the other PC, made safe to show and to offer in the save dialog. */
function cleanName(name) {
  let n = String(name || '').normalize('NFC').replace(/[‎‏‪-‮⁦-⁩]/g, '');
  n = path.basename(n.replace(/\\/g, '/')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').slice(0, 200);
  try { return safeName(n); } catch { return 'файл'; }
}

function createChatFiles({ userData, log = () => {} }) {
  const inDir = path.join(userData, 'chat-in');
  const pasteDir = path.join(userData, 'chat-paste'); // things pasted with Ctrl+V that are not files on disk (a copied picture)
  const out = new Map();  // id -> { path, name, size }
  const inc = new Map();  // id -> { tmp, name, size, got, fd, done, saved }

  async function addPath(p) {
    if (typeof p !== 'string' || !path.isAbsolute(p) || p.includes('\0')) throw new Error('Некорректный путь');
    const st = await fsp.stat(p);
    if (!st.isFile()) throw new Error('В чат можно отправить только файл, не папку');
    if (st.size > MAX_SIZE) throw new Error(`Файл больше ${MAX_SIZE / 1048576} МБ. Большие файлы передавайте через менеджер файлов`);
    const id = newId();
    const meta = { id, name: cleanName(path.basename(p)), size: st.size };
    out.set(id, { ...meta, path: p });
    return meta;
  }

  /** Ctrl+V in the chat: bytes from the clipboard (a screenshot etc.) become a file for this session. */
  async function addData(name, data) {
    const buf = Buffer.isBuffer(data) ? data : data instanceof Uint8Array ? Buffer.from(data) : null;
    if (!buf || !buf.length) throw new Error('В буфере обмена пусто');
    if (buf.length > MAX_SIZE) throw new Error(`Больше ${MAX_SIZE / 1048576} МБ`);
    const dir = path.join(pasteDir, newId());
    await fsp.mkdir(dir, { recursive: true });
    const p = path.join(dir, cleanName(name) || 'файл');
    await fsp.writeFile(p, buf);
    return addPath(p);
  }

  async function pick(win) {
    const r = await dialog.showOpenDialog(win, { title: 'Отправить файл в чат', properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    return addPath(r.filePaths[0]);
  }

  async function read(id, offset, len) {
    const f = isId(id) && out.get(id);
    if (!f) throw new Error('Файл не найден');
    const n = Math.min(MAX_READ, Math.max(0, Number(len) || 0));
    const pos = Math.max(0, Number(offset) || 0);
    const fh = await fsp.open(f.path, 'r');
    try {
      const buf = Buffer.alloc(n);
      const { bytesRead } = await fh.read(buf, 0, n, pos);
      return buf.subarray(0, bytesRead);
    } finally { await fh.close(); }
  }

  async function inBegin({ name, size } = {}) {
    if (!Number.isInteger(size) || size < 0 || size > MAX_SIZE) throw new Error('Слишком большой файл');
    if (inc.size >= 50) throw new Error('Слишком много файлов за сеанс');
    await fsp.mkdir(inDir, { recursive: true });
    const id = newId();
    const tmp = path.join(inDir, id + '.part');
    const fd = await fsp.open(tmp, 'wx');
    const meta = { id, name: cleanName(name), size, risky: RISKY_EXT.test(cleanName(name)) };
    inc.set(id, { ...meta, tmp, got: 0, fd, done: false, saved: null });
    return meta;
  }

  async function inChunk(id, data) {
    const f = isId(id) && inc.get(id);
    if (!f || f.done || !f.fd) throw new Error('Файл не найден');
    const buf = Buffer.from(data instanceof Uint8Array ? data : new Uint8Array(data || 0));
    if (f.got + buf.length > f.size) throw new Error('Пришло больше данных, чем обещано');
    await f.fd.write(buf, 0, buf.length, f.got);
    f.got += buf.length;
    return f.got;
  }

  // finished files go to Загрузки\Z Admin; an existing name gets " (1)", " (2)"…
  const downloadsDir = () => path.join(app.getPath('downloads'), 'Z Admin');
  async function freeName(dir, name) {
    const ext = path.extname(name);
    const base = name.slice(0, name.length - ext.length) || 'файл';
    for (let i = 0; i < 1000; i++) {
      const p = path.join(dir, i ? `${base} (${i})${ext}` : name);
      try { await fsp.access(p); } catch { return p; }
    }
    return path.join(dir, `${base} (${newId()})${ext}`);
  }

  async function inEnd(id) {
    const f = isId(id) && inc.get(id);
    if (!f || !f.fd) throw new Error('Файл не найден');
    await f.fd.close();
    f.fd = null;
    if (f.got !== f.size) throw new Error('Файл пришёл не полностью');
    const dir = downloadsDir();
    await fsp.mkdir(dir, { recursive: true });
    const final = await freeName(dir, f.name);
    try { await fsp.rename(f.tmp, final); } catch (err) {
      if (err.code !== 'EXDEV') throw err; // Downloads on another drive
      await fsp.copyFile(f.tmp, final);
      await fsp.rm(f.tmp, { force: true });
    }
    f.tmp = final;
    f.saved = final;
    f.done = true;
    log(`Чат: файл скачан в ${final} (${f.size} Б)`);
    return { id, name: path.basename(final), size: f.size, risky: f.risky, saved: final };
  }

  async function inAbort(id) {
    const f = isId(id) && inc.get(id);
    if (!f) return false;
    if (f.fd) await f.fd.close().catch(() => {});
    f.fd = null;
    await fsp.rm(f.tmp, { force: true }).catch(() => {});
    inc.delete(id);
    return true;
  }

  /** «Сохранить в другое место»: a copy of the downloaded file */
  async function save(id, win) {
    const f = isId(id) && inc.get(id);
    if (!f || !f.done) throw new Error('Файл ещё не пришёл');
    if (!fs.existsSync(f.tmp)) throw new Error('Файл уже удалён из папки Загрузки\\Z Admin');
    const ext = path.extname(f.name).slice(1);
    const r = await dialog.showSaveDialog(win, {
      title: 'Сохранить копию файла из чата',
      defaultPath: path.join(app.getPath('documents'), path.basename(f.saved || f.name)),
      filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'Все файлы', extensions: ['*'] }] : [{ name: 'Все файлы', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fsp.copyFile(f.tmp, r.filePath);
    f.saved = r.filePath;
    log(`Чат: файл сохранён ${path.basename(r.filePath)} (${f.size} Б)`);
    return r.filePath;
  }

  function reveal(id) {
    const f = isId(id) && inc.get(id);
    if (f && f.saved && fs.existsSync(f.saved)) { shell.showItemInFolder(f.saved); return true; }
    return false;
  }

  async function clear() {
    out.clear();
    for (const f of inc.values()) if (f.fd) await f.fd.close().catch(() => {});
    inc.clear();
    await fsp.rm(inDir, { recursive: true, force: true }).catch(() => {});
    await fsp.rm(pasteDir, { recursive: true, force: true }).catch(() => {});
  }

  return { addPath, addData, pick, read, inBegin, inChunk, inEnd, inAbort, save, reveal, clear, MAX_SIZE };
}

module.exports = { createChatFiles, MAX_SIZE };
