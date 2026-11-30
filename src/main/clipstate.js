'use strict';

// What is in the clipboard right now (text, image or files), read only when it changed.
const fs = require('fs');
const path = require('path');
const { clipboard, ClipboardItem } = require('electron');
const winclip = require('./winclip');

const MAX_IMAGE = 8 * 1024 * 1024;

async function clipState(lastSeq) {
  const seq = winclip.sequence();
  if (seq && seq === lastSeq) return { seq };
  const files = await winclip.readFiles().catch(() => []);
  if (files.length) {
    return {
      seq, kind: 'files',
      files: files.slice(0, 200).map((p) => {
        let st = null;
        try { st = fs.statSync(p); } catch { /* gone */ }
        return { path: p, name: path.basename(p), size: st && st.isFile() ? st.size : 0, isDir: !!(st && st.isDirectory()) };
      }),
    };
  }
  const png = await readPng();
  if (png) {
    if (png.length > MAX_IMAGE) return { seq, kind: 'none', note: 'Картинка в буфере больше 8 МБ, она не передаётся' };
    return { seq, kind: 'image', image: 'data:image/png;base64,' + png.toString('base64') };
  }
  const text = String((await clipboard.readText()) || ''); // a Promise in Electron 45
  return text ? { seq, kind: 'text', text: text.slice(0, 256 * 1024) } : { seq, kind: 'none' };
}

// Electron 45 has no readImage/writeImage any more: the clipboard works like the web one
// (ClipboardItem with MIME types, everything async)
async function readPng() {
  const items = await clipboard.read();
  const item = items.find((it) => it.types.includes('image/png'));
  if (!item) return null;
  const blob = await item.getType('image/png');
  return blob && blob.size ? Buffer.from(await blob.arrayBuffer()) : null;
}

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

async function writeImage(dataUrl, max = MAX_IMAGE) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > max * 1.4) return false;
  const png = Buffer.from(dataUrl.slice('data:image/png;base64,'.length), 'base64');
  if (png.length < 64 || !png.subarray(0, 8).equals(PNG_SIG)) return false;
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  return winclip.sequence();
}

async function writeText(text) {
  if (typeof text !== 'string' || text.length > 256 * 1024) return false;
  await clipboard.writeText(text);
  return winclip.sequence();
}

/** folder for clipboard files of this session (created on first use) */
function makeClipDir(tag) {
  const dir = path.join(require('os').tmpdir(), 'zadmin-clip', tag + '-' + require('crypto').randomBytes(4).toString('hex'));
  return {
    get path() { fs.mkdirSync(dir, { recursive: true }); return dir; },
    /** only plain names inside our folder, never a path from the other side */
    resolve(names) {
      return (Array.isArray(names) ? names : []).slice(0, 200)
        .map((n) => (typeof n === 'string' ? path.basename(n) : ''))
        .filter((n) => n && n !== '.' && n !== '..')
        .map((n) => path.join(dir, n))
        .filter((p) => fs.existsSync(p));
    },
    remove() { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* in use */ } },
  };
}

module.exports = { clipState, writeImage, writeText, makeClipDir };
