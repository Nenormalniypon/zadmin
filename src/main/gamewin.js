'use strict';

// "Только игра" (experimental): the operator gets just one window of the host instead of the whole
// monitor. Windows refuses window capture to Chromium here (WGC CreateForWindow: access denied, and
// the GDI fallback shows games black), so the MONITOR is captured as usual and the renderer crops
// each frame to this window's rectangle (VideoFrame visibleRect, no copy). This module finds windows
// and their real on-screen rectangles.

const { desktopCapturer } = require('electron');

let api = null;
function lib() {
  if (api) return api;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const RECT = koffi.struct('ZA_RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
  api = {
    IsWindow: user32.func('__stdcall', 'IsWindow', 'bool', ['uintptr_t']),
    IsIconic: user32.func('__stdcall', 'IsIconic', 'bool', ['uintptr_t']),
    GetWindowThreadProcessId: user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['uintptr_t', koffi.out(koffi.pointer('uint32'))]),
    // DWMWA_EXTENDED_FRAME_BOUNDS = 9: the visible frame (GetWindowRect adds invisible resize borders)
    DwmGetWindowAttribute: dwm.func('__stdcall', 'DwmGetWindowAttribute', 'int32', ['uintptr_t', 'uint32', koffi.out(koffi.pointer(RECT)), 'uint32']),
  };
  return api;
}

const hwndOf = (id) => {
  const m = /^window:(\d+):/.exec(String(id || ''));
  return m ? BigInt(m[1]) : 0n;
};

/** Physical-pixel rectangle of a window, or null if it's gone / minimized. */
function windowRect(id) {
  const h = hwndOf(id);
  if (!h) return null;
  const a = lib();
  if (!a.IsWindow(h) || a.IsIconic(h)) return null;
  const r = {};
  if (a.DwmGetWindowAttribute(h, 9, r, 16) !== 0) return null;
  const width = r.right - r.left;
  const height = r.bottom - r.top;
  return width > 20 && height > 20 ? { x: r.left, y: r.top, width, height } : null;
}

/** Visible windows of other programs: [{ id, name }] */
async function listWindows() {
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 0, height: 0 } });
  const a = lib();
  const out = [];
  for (const s of sources) {
    const h = hwndOf(s.id);
    if (!h || !s.name) continue;
    const pid = [0];
    a.GetWindowThreadProcessId(h, pid);
    if (pid[0] === process.pid) continue; // never offer Z Admin itself
    const r = windowRect(s.id);
    if (!r) continue;
    out.push({ id: s.id, name: s.name.slice(0, 80), width: r.width, height: r.height });
  }
  return out.slice(0, 40);
}

module.exports = { listWindows, windowRect };
