'use strict';

/**
 * Operator side: keys that Windows would take for itself (Win, Alt+Tab, Alt+F4, Alt+Space,
 * Ctrl+Esc, Ctrl+Shift+Esc, Alt+Esc) are caught with a low-level keyboard hook while the remote
 * screen has the keyboard, and handed to the page instead, so they go to the remote PC.
 * Works in a window too (Chromium's Keyboard Lock only works in fullscreen).
 * Ordinary keys are not touched: the page gets them as usual.
 */

const VK = { TAB: 0x09, ESC: 0x1b, SPACE: 0x20, F4: 0x73, LWIN: 0x5b, RWIN: 0x5c, CONTROL: 0x11 };
const CODE = { [VK.TAB]: 'Tab', [VK.ESC]: 'Escape', [VK.SPACE]: 'Space', [VK.F4]: 'F4', [VK.LWIN]: 'MetaLeft', [VK.RWIN]: 'MetaRight' };
const LLKHF_INJECTED = 0x10;
const LLKHF_ALTDOWN = 0x20;
const WM_KEYUP = 0x101;
const WM_SYSKEYUP = 0x105;

function createKbHook() {
  let api = null;
  let hook = 0;
  let cb = null;
  let win = null;
  let onKey = () => {};
  const swallowed = new Set(); // vk codes whose "down" we took, so their "up" is taken too

  function lib() {
    if (api) return api;
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    const KBD = koffi.struct('ZA_KBDLLHOOKSTRUCT', { vkCode: 'uint32', scanCode: 'uint32', flags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
    const PROC = koffi.proto('__stdcall', 'ZA_LLKBPROC', 'intptr_t', ['int', 'uintptr_t', 'void *']);
    api = {
      koffi, KBD, PROC,
      SetWindowsHookExW: user32.func('__stdcall', 'SetWindowsHookExW', 'uintptr_t', ['int', koffi.pointer(PROC), 'uintptr_t', 'uint32']),
      UnhookWindowsHookEx: user32.func('__stdcall', 'UnhookWindowsHookEx', 'bool', ['uintptr_t']),
      CallNextHookEx: user32.func('__stdcall', 'CallNextHookEx', 'intptr_t', ['uintptr_t', 'int', 'uintptr_t', 'void *']),
      GetForegroundWindow: user32.func('__stdcall', 'GetForegroundWindow', 'uintptr_t', []),
      GetAsyncKeyState: user32.func('__stdcall', 'GetAsyncKeyState', 'int16', ['int']),
      GetModuleHandleW: kernel32.func('__stdcall', 'GetModuleHandleW', 'uintptr_t', ['str16']),
    };
    return api;
  }

  const hwndOf = (w) => {
    const b = w.getNativeWindowHandle();
    return b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0));
  };

  function proc(nCode, wParam, lParam) {
    try {
      if (nCode === 0 && win && !win.isDestroyed()) {
        const k = api.koffi.decode(lParam, api.KBD);
        const up = wParam === WM_KEYUP || wParam === WM_SYSKEYUP;
        if (!(k.flags & LLKHF_INJECTED) && BigInt(api.GetForegroundWindow()) === hwndOf(win)) {
          const vk = k.vkCode;
          let take = false;
          if (up) take = swallowed.delete(vk);
          else {
            const alt = (k.flags & LLKHF_ALTDOWN) !== 0;
            const ctrl = (api.GetAsyncKeyState(VK.CONTROL) & 0x8000) !== 0;
            take = vk === VK.LWIN || vk === VK.RWIN
              || (alt && (vk === VK.TAB || vk === VK.F4 || vk === VK.SPACE || vk === VK.ESC))
              || (ctrl && vk === VK.ESC)
              || swallowed.has(vk); // auto-repeat of a key we already hold
            if (take) swallowed.add(vk);
          }
          if (take) {
            onKey({ code: CODE[vk], down: !up });
            return 1;
          }
        }
      }
    } catch { /* never break the keyboard */ }
    return api.CallNextHookEx(0, nCode, wParam, lParam);
  }

  return {
    /** on: the remote screen has the keyboard in `w`; keys go to sendKey({ code, down }) */
    set(on, w, sendKey) {
      if (process.platform !== 'win32') return false;
      if (!on) return this.stop();
      win = w;
      onKey = sendKey;
      if (hook) return true;
      try {
        const a = lib();
        cb = a.koffi.register(proc, a.koffi.pointer(a.PROC));
        hook = a.SetWindowsHookExW(13 /* WH_KEYBOARD_LL */, cb, a.GetModuleHandleW(null), 0);
        if (!hook) { a.koffi.unregister(cb); cb = null; return false; }
        return true;
      } catch (err) {
        console.log('[kbhook] не удалось:', err && err.message);
        return false;
      }
    },
    stop() {
      // keys we were holding for the page: let them go there too
      for (const vk of swallowed) { try { onKey({ code: CODE[vk], down: false }); } catch { /* ignore */ } }
      swallowed.clear();
      if (hook) { try { api.UnhookWindowsHookEx(hook); } catch { /* ignore */ } hook = 0; }
      if (cb) { try { api.koffi.unregister(cb); } catch { /* ignore */ } cb = null; }
      win = null;
      return false;
    },
  };
}

module.exports = { createKbHook };
