'use strict';

// Files in the Windows clipboard (CF_HDROP): Electron can read/write text and images, not file lists.
// Copy files in Explorer → readFiles() gives their paths; writeFiles(paths) makes Ctrl+V in Explorer
// paste those files.

let api = null;
function lib() {
  if (api) return api;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const shell32 = koffi.load('shell32.dll');
  const kernel32 = koffi.load('kernel32.dll');
  api = {
    seq: user32.func('__stdcall', 'GetClipboardSequenceNumber', 'uint32', []),
    open: user32.func('__stdcall', 'OpenClipboard', 'bool', ['uintptr_t']),
    close: user32.func('__stdcall', 'CloseClipboard', 'bool', []),
    empty: user32.func('__stdcall', 'EmptyClipboard', 'bool', []),
    has: user32.func('__stdcall', 'IsClipboardFormatAvailable', 'bool', ['uint32']),
    get: user32.func('__stdcall', 'GetClipboardData', 'uintptr_t', ['uint32']),
    set: user32.func('__stdcall', 'SetClipboardData', 'uintptr_t', ['uint32', 'uintptr_t']),
    dragQuery: shell32.func('__stdcall', 'DragQueryFileW', 'uint32', ['uintptr_t', 'uint32', 'void *', 'uint32']),
    galloc: kernel32.func('__stdcall', 'GlobalAlloc', 'uintptr_t', ['uint32', 'uintptr_t']),
    glock: kernel32.func('__stdcall', 'GlobalLock', 'uintptr_t', ['uintptr_t']),
    gunlock: kernel32.func('__stdcall', 'GlobalUnlock', 'bool', ['uintptr_t']),
    gfree: kernel32.func('__stdcall', 'GlobalFree', 'uintptr_t', ['uintptr_t']),
    copy: kernel32.func('__stdcall', 'RtlMoveMemory', 'void', ['uintptr_t', 'void *', 'uintptr_t']),
  };
  return api;
}

const CF_HDROP = 15;

/** changes every time anything is copied (cheap: no need to read the clipboard to notice) */
const sequence = () => { try { return lib().seq(); } catch { return 0; } };

async function withClipboard(fn) {
  const a = lib();
  for (let i = 0; i < 10; i++) { // another program may hold it for a moment
    if (a.open(0)) { try { return fn(a); } finally { a.close(); } }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error('буфер обмена занят другой программой');
}

/** paths of files/folders copied in Explorer, or [] */
async function readFiles() {
  const a = lib();
  if (!a.has(CF_HDROP)) return [];
  return withClipboard((x) => {
    const h = x.get(CF_HDROP);
    if (!h) return [];
    const n = x.dragQuery(h, 0xffffffff, null, 0);
    const out = [];
    for (let i = 0; i < Math.min(n, 500); i++) {
      const len = x.dragQuery(h, i, null, 0);
      const buf = Buffer.alloc((len + 1) * 2);
      x.dragQuery(h, i, buf, len + 1);
      out.push(buf.toString('utf16le', 0, len * 2));
    }
    return out;
  });
}

/** put files on the clipboard as if copied in Explorer */
async function writeFiles(paths) {
  if (!Array.isArray(paths) || !paths.length) return false;
  // DROPFILES { DWORD pFiles; POINT pt; BOOL fNC; BOOL fWide } = 20 bytes, then UTF-16 paths, double NUL
  const list = Buffer.from(paths.join('\0') + '\0\0', 'utf16le');
  const head = Buffer.alloc(20);
  head.writeUInt32LE(20, 0);
  head.writeUInt32LE(1, 16); // wide chars
  const data = Buffer.concat([head, list]);
  const a = lib();
  const h = a.galloc(0x0042 /* GMEM_MOVEABLE | GMEM_ZEROINIT */, data.length);
  if (!h) throw new Error('нет памяти для буфера обмена');
  const p = a.glock(h);
  a.copy(p, data, data.length);
  a.gunlock(h);
  return withClipboard((x) => {
    x.empty();
    if (!x.set(CF_HDROP, h)) { a.gfree(h); return false; } // on success Windows owns the memory
    return true;
  });
}

module.exports = { sequence, readFiles, writeFiles };
