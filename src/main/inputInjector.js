'use strict';

const P = require('../shared/protocol');

/**
 * Injects mouse/keyboard on the HOST via Win32 SendInput (through koffi FFI).
 *
 * Keys are sent as hardware SCAN CODES (KEYEVENTF_SCANCODE), not virtual
 * keys - games reading DirectInput / Raw Input only see scan codes, which is
 * what makes held W/A/S/D/Shift work in games. Mouse supports absolute
 * positioning (mapped onto the monitor being shared) and raw relative deltas
 * (pointer-lock "game mode" for mouse-look).
 *
 * Limits imposed by Windows (UIPI): input can't reach windows running as
 * administrator unless Z Admin itself runs elevated, and never reaches the
 * secure desktop (UAC prompt, Ctrl+Alt+Del screen).
 */

// KeyboardEvent.code -> [scanCode, extended]
const SCAN = {
  Escape: [0x01], Digit1: [0x02], Digit2: [0x03], Digit3: [0x04], Digit4: [0x05], Digit5: [0x06],
  Digit6: [0x07], Digit7: [0x08], Digit8: [0x09], Digit9: [0x0A], Digit0: [0x0B], Minus: [0x0C],
  Equal: [0x0D], Backspace: [0x0E], Tab: [0x0F], KeyQ: [0x10], KeyW: [0x11], KeyE: [0x12],
  KeyR: [0x13], KeyT: [0x14], KeyY: [0x15], KeyU: [0x16], KeyI: [0x17], KeyO: [0x18], KeyP: [0x19],
  BracketLeft: [0x1A], BracketRight: [0x1B], Enter: [0x1C], ControlLeft: [0x1D], KeyA: [0x1E],
  KeyS: [0x1F], KeyD: [0x20], KeyF: [0x21], KeyG: [0x22], KeyH: [0x23], KeyJ: [0x24], KeyK: [0x25],
  KeyL: [0x26], Semicolon: [0x27], Quote: [0x28], Backquote: [0x29], ShiftLeft: [0x2A],
  Backslash: [0x2B], KeyZ: [0x2C], KeyX: [0x2D], KeyC: [0x2E], KeyV: [0x2F], KeyB: [0x30],
  KeyN: [0x31], KeyM: [0x32], Comma: [0x33], Period: [0x34], Slash: [0x35], ShiftRight: [0x36],
  NumpadMultiply: [0x37], AltLeft: [0x38], Space: [0x39], CapsLock: [0x3A],
  F1: [0x3B], F2: [0x3C], F3: [0x3D], F4: [0x3E], F5: [0x3F], F6: [0x40], F7: [0x41], F8: [0x42],
  F9: [0x43], F10: [0x44], NumLock: [0x45, true], ScrollLock: [0x46], Numpad7: [0x47], Numpad8: [0x48],
  Numpad9: [0x49], NumpadSubtract: [0x4A], Numpad4: [0x4B], Numpad5: [0x4C], Numpad6: [0x4D],
  NumpadAdd: [0x4E], Numpad1: [0x4F], Numpad2: [0x50], Numpad3: [0x51], Numpad0: [0x52],
  NumpadDecimal: [0x53], IntlBackslash: [0x56], F11: [0x57], F12: [0x58],
  NumpadEnter: [0x1C, true], ControlRight: [0x1D, true], NumpadDivide: [0x35, true],
  PrintScreen: [0x37, true], AltRight: [0x38, true], Home: [0x47, true], ArrowUp: [0x48, true],
  PageUp: [0x49, true], ArrowLeft: [0x4B, true], ArrowRight: [0x4D, true], End: [0x4F, true],
  ArrowDown: [0x50, true], PageDown: [0x51, true], Insert: [0x52, true], Delete: [0x53, true],
  ContextMenu: [0x5D, true],
  AudioVolumeMute: [0x20, true], AudioVolumeDown: [0x2E, true], AudioVolumeUp: [0x30, true],
  MediaPlayPause: [0x22, true], MediaStop: [0x24, true], MediaTrackNext: [0x19, true], MediaTrackPrevious: [0x10, true],
  // Win key: Win+D, Win+E, Win+R... (the operator side only sends it when its own Windows doesn't take it)
  MetaLeft: [0x5b, 1], MetaRight: [0x5c, 1],
};

const MOUSE = { MOVE: 0x1, LDOWN: 0x2, LUP: 0x4, RDOWN: 0x8, RUP: 0x10, MDOWN: 0x20, MUP: 0x40, XDOWN: 0x80, XUP: 0x100, WHEEL: 0x800, HWHEEL: 0x1000, VIRTUALDESK: 0x4000, ABSOLUTE: 0x8000 };
const KEY = { EXTENDED: 0x1, UP: 0x2, SCANCODE: 0x8 };
const BUTTONS = {
  left: [MOUSE.LDOWN, MOUSE.LUP, 0],
  right: [MOUSE.RDOWN, MOUSE.RUP, 0],
  middle: [MOUSE.MDOWN, MOUSE.MUP, 0],
  back: [MOUSE.XDOWN, MOUSE.XUP, 1],
  forward: [MOUSE.XDOWN, MOUSE.XUP, 2],
};

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

class InputInjector {
  constructor() {
    this.api = null;
    this.target = null; // physical-pixel rect of the monitor being shared
    this.heldKeys = new Set();
    this.heldButtons = new Set();
    this.blockedWarned = false;
    this.onWarn = () => {};
    // "the user grabbed the mouse": operator mouse input pauses while the host moves it
    this.onTakeover = () => {};
    this.lastAbs = null;      // where we put the cursor last time (physical px)
    this.lastRelAt = 0;
    this.pausedUntil = 0;
    this.watchTimer = null;
    this.prevPos = null;
    this.getWindow = () => null; // window that receives WM_INPUT
    // Z Admin's own windows on the host are off limits to the operator: they could click "Разрешить"
    // in a consent window themselves, or press a caption button, which starts a Windows modal loop on
    // our main thread and then their own mouse-up can never be injected (control froze).
    this.ownPid = process.pid;
    this.onBlocked = () => {};
    // the host makes one of its windows let clicks through to what is under it (returns false = can't)
    this.passThrough = () => false;
    this.swallowed = new Set(); // buttons/keys whose "down" we dropped, so their "up" is dropped too
    this.rawWin = null;          // set while Raw Input watching works
  }

  get supported() { return process.platform === 'win32'; }

  _lib() {
    if (this.api) return this.api;
    if (!this.supported) throw new Error('Удалённое управление поддерживается только на Windows');
    const koffi = require('koffi');
    const user32 = koffi.load('user32.dll');
    const MOUSEINPUT = koffi.struct('ZA_MOUSEINPUT', { dx: 'long', dy: 'long', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
    const KEYBDINPUT = koffi.struct('ZA_KEYBDINPUT', { wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t' });
    const HARDWAREINPUT = koffi.struct('ZA_HARDWAREINPUT', { uMsg: 'uint32', wParamL: 'uint16', wParamH: 'uint16' });
    const INPUT = koffi.struct('ZA_INPUT', { type: 'uint32', u: koffi.union('ZA_INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT, hi: HARDWAREINPUT }) });
    this.api = {
      size: koffi.sizeof(INPUT),
      SendInput: user32.func('__stdcall', 'SendInput', 'uint32', ['uint32', koffi.pointer(INPUT), 'int']),
      GetSystemMetrics: user32.func('__stdcall', 'GetSystemMetrics', 'int', ['int']),
      GetCursorPos: user32.func('__stdcall', 'GetCursorPos', 'bool', [koffi.out(koffi.pointer(koffi.struct('ZA_POINT', { x: 'long', y: 'long' })))]),
      WindowFromPoint: user32.func('__stdcall', 'WindowFromPoint', 'uintptr_t', [koffi.struct('ZA_POINT_V', { x: 'long', y: 'long' })]),
      GetAncestor: user32.func('__stdcall', 'GetAncestor', 'uintptr_t', ['uintptr_t', 'uint32']),
      GetForegroundWindow: user32.func('__stdcall', 'GetForegroundWindow', 'uintptr_t', []),
      GetWindowThreadProcessId: user32.func('__stdcall', 'GetWindowThreadProcessId', 'uint32', ['uintptr_t', koffi.out(koffi.pointer('uint32'))]),
      RegisterRawInputDevices: user32.func('__stdcall', 'RegisterRawInputDevices', 'bool', [koffi.pointer(koffi.struct('ZA_RAWINPUTDEVICE', { usUsagePage: 'uint16', usUsage: 'uint16', dwFlags: 'uint32', hwndTarget: 'uintptr_t' })), 'uint32', 'uint32']),
      GetRawInputData: user32.func('__stdcall', 'GetRawInputData', 'uint32', ['uintptr_t', 'uint32', 'void *', koffi.inout(koffi.pointer('uint32')), 'uint32']),
    };
    return this.api;
  }

  _send(inputs) {
    const api = this._lib();
    const n = api.SendInput(inputs.length, inputs, api.size);
    if (n !== inputs.length && !this.blockedWarned) {
      this.blockedWarned = true;
      this.onWarn('Windows заблокировал ввод (активно окно с правами администратора?). Запустите Z Admin от имени администратора, если нужно управлять такими окнами.');
    }
  }

  _mouse(dx, dy, flags, data = 0) {
    this._send([{ type: 0, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }]);
  }

  _key(scan, ext, up) {
    const flags = KEY.SCANCODE | (ext ? KEY.EXTENDED : 0) | (up ? KEY.UP : 0);
    this._send([{ type: 1, u: { ki: { wVk: 0, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } }]);
  }

  /** rect in physical pixels: { x, y, width, height } */
  setTarget(rect) { this.target = rect; }

  cursorPos() {
    const p = {};
    return this._lib().GetCursorPos(p) ? { x: p.x, y: p.y } : null;
  }

  /** The host user touched the physical mouse: operator mouse waits 1.5 s. */
  _userMoved() {
    const now = Date.now();
    const wasPaused = now < this.pausedUntil;
    this.pausedUntil = now + 1500;
    this.lastAbs = null;
    if (!wasPaused) {
      for (const name of this.heldButtons) { const b = BUTTONS[name]; try { this._mouse(0, 0, b[1], b[2]); } catch { /* ignore */ } }
      this.heldButtons.clear();
      this.onTakeover();
    }
  }

  /**
   * Raw Input tells a real mouse from SendInput (injected events come with no device handle),
   * so games or programs that move the cursor themselves don't look like the host user grabbing it.
   */
  _startRawWatch() {
    const win = this.getWindow();
    if (!win || win.isDestroyed() || typeof win.hookWindowMessage !== 'function') return false;
    const api = this._lib();
    const hwndBuf = win.getNativeWindowHandle();
    const hwnd = hwndBuf.length >= 8 ? hwndBuf.readBigUInt64LE(0) : BigInt(hwndBuf.readUInt32LE(0));
    const RIDEV_INPUTSINK = 0x100;
    if (!api.RegisterRawInputDevices([{ usUsagePage: 1, usUsage: 2, dwFlags: RIDEV_INPUTSINK, hwndTarget: hwnd }], 1, 16)) return false;
    const WM_INPUT = 0x00FF;
    const RID_INPUT = 0x10000003;
    const buf = Buffer.alloc(64);
    win.hookWindowMessage(WM_INPUT, (_wParam, lParam) => {
      try {
        const h = lParam.length >= 8 ? lParam.readBigUInt64LE(0) : BigInt(lParam.readUInt32LE(0));
        const size = [buf.length];
        if (api.GetRawInputData(h, RID_INPUT, buf, size, 24) === 0xffffffff) return;
        // RAWINPUTHEADER: dwType(4) dwSize(4) hDevice(8) wParam(8); RAWMOUSE from 24: usFlags(2) pad(2) usButtonFlags(2) usButtonData(2) ulRawButtons(4) lLastX(4) lLastY(4)
        if (buf.readUInt32LE(0) !== 0 /* RIM_TYPEMOUSE */) return;
        this.rawSeen = (this.rawSeen || 0) + 1; // diagnostics
        if (buf.readBigUInt64LE(8) === 0n) return; // injected (SendInput): that's us or another program
        const moved = buf.readInt32LE(36) !== 0 || buf.readInt32LE(40) !== 0;
        const buttons = buf.readUInt16LE(28) !== 0;
        if (moved || buttons) this._userMoved();
      } catch { /* ignore one bad message */ }
    });
    this.rawWin = win;
    return true;
  }

  _stopRawWatch() {
    const win = this.rawWin;
    this.rawWin = null;
    if (!win || win.isDestroyed()) return;
    try { win.unhookWindowMessage(0x00FF); } catch { /* ignore */ }
    try { this._lib().RegisterRawInputDevices([{ usUsagePage: 1, usUsage: 2, dwFlags: 0x1 /* RIDEV_REMOVE */, hwndTarget: 0 }], 1, 16); } catch { /* ignore */ }
  }

  /** Watches for the host user using their own mouse (Raw Input; cursor position as a fallback). */
  startWatch() {
    if (this.watchTimer || this.rawWin || !this.supported) return;
    try { if (this._startRawWatch()) return; } catch { /* fall back to the cursor check */ }
    this.watchTimer = setInterval(() => {
      let pos;
      try { pos = this.cursorPos(); } catch { return; }
      if (!pos) return;
      const prev = this.prevPos;
      this.prevPos = pos;
      if (!prev || (Math.abs(pos.x - prev.x) + Math.abs(pos.y - prev.y)) <= 2) return;
      const now = Date.now();
      if (now - this.lastRelAt < 500) return; // game mode moves the cursor relatively, can't tell apart
      if (this.lastAbs && Math.abs(pos.x - this.lastAbs.x) <= 3 && Math.abs(pos.y - this.lastAbs.y) <= 3) return; // our own move
      this._userMoved();
    }, 50);
  }

  stopWatch() {
    this._stopRawWatch();
    clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.prevPos = null;
  }

  _pidOf(hwnd) {
    if (!hwnd) return 0;
    const pid = [0];
    this._lib().GetWindowThreadProcessId(hwnd, pid);
    return pid[0];
  }

  /** The Z Admin window under the cursor (top-level handle), or 0 */
  _ownWindowAt(pos) {
    try {
      const api = this._lib();
      const p = pos || this.cursorPos();
      if (!p) return 0;
      const h = api.WindowFromPoint({ x: p.x, y: p.y });
      const root = h ? api.GetAncestor(h, 2 /* GA_ROOT */) || h : 0;
      return this._pidOf(root) === this.ownPid ? root : 0;
    } catch { return 0; }
  }

  /**
   * The operator can't see Z Admin windows (hidden from capture), so a click there should land on
   * what they DO see under it: such windows are made click-through for a moment. Never a click
   * INTO Z Admin. Returns true when nothing of ours is under the cursor any more.
   */
  _clearOwnAt(pos) {
    for (let i = 0; i < 5; i++) {
      const h = this._ownWindowAt(pos);
      if (!h) return true;
      if (!this.passThrough(h)) return false;
    }
    return !this._ownWindowAt(pos);
  }

  _ownForeground() {
    try { return this._pidOf(this._lib().GetForegroundWindow()) === this.ownPid; } catch { return false; }
  }

  handle(msg) {
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    // Z Admin's own windows: no clicks, wheel or keys from the operator
    if (msg.type === P.DC_MOUSE_DOWN || msg.type === P.DC_MOUSE_WHEEL) {
      // right after an absolute move GetCursorPos can lag behind, so use where we just put the cursor
      const at = this.lastAbs && Date.now() - this.lastRelAt > 500 ? this.lastAbs : null;
      if (!this._clearOwnAt(at)) {
        if (msg.type === P.DC_MOUSE_DOWN) this.swallowed.add('btn:' + msg.button);
        return this.onBlocked();
      }
    }
    if (msg.type === P.DC_MOUSE_UP && this.swallowed.delete('btn:' + msg.button)) return;
    if (msg.type === P.DC_KEY_DOWN && this._ownForeground()) { this.swallowed.add(msg.code); return this.onBlocked(); }
    if (msg.type === P.DC_KEY_UP && this.swallowed.delete(msg.code)) return;
    // while the host user moves their own mouse, the operator's mouse waits
    if (msg.type.startsWith('mouse_') && Date.now() < this.pausedUntil) return;
    switch (msg.type) {
      case P.DC_MOUSE_MOVE: {
        if (!finite(msg.x) || !finite(msg.y) || !this.target) return;
        const api = this._lib();
        const vx = api.GetSystemMetrics(76), vy = api.GetSystemMetrics(77);
        const vw = api.GetSystemMetrics(78), vh = api.GetSystemMetrics(79);
        const t = this.target;
        const px = t.x + clamp(msg.x, 0, 1) * (t.width - 1);
        const py = t.y + clamp(msg.y, 0, 1) * (t.height - 1);
        const nx = Math.round(((px - vx) * 65535) / Math.max(1, vw - 1));
        const ny = Math.round(((py - vy) * 65535) / Math.max(1, vh - 1));
        this.lastAbs = { x: Math.round(px), y: Math.round(py) };
        this.prevPos = this.lastAbs;
        return this._mouse(nx, ny, MOUSE.MOVE | MOUSE.ABSOLUTE | MOUSE.VIRTUALDESK);
      }
      case P.DC_MOUSE_REL: {
        if (!finite(msg.dx) || !finite(msg.dy)) return;
        this.lastRelAt = Date.now();
        return this._mouse(Math.round(clamp(msg.dx, -2000, 2000)), Math.round(clamp(msg.dy, -2000, 2000)), MOUSE.MOVE);
      }
      case P.DC_MOUSE_DOWN:
      case P.DC_MOUSE_UP: {
        const b = BUTTONS[msg.button];
        if (!b) return;
        const down = msg.type === P.DC_MOUSE_DOWN;
        if (down) this.heldButtons.add(msg.button); else this.heldButtons.delete(msg.button);
        return this._mouse(0, 0, down ? b[0] : b[1], b[2]);
      }
      case P.DC_MOUSE_WHEEL: {
        if (!finite(msg.dx) || !finite(msg.dy)) return;
        if (msg.dy) this._mouse(0, 0, MOUSE.WHEEL, Math.round(clamp(-msg.dy, -1200, 1200)));
        if (msg.dx) this._mouse(0, 0, MOUSE.HWHEEL, Math.round(clamp(msg.dx, -1200, 1200)));
        return;
      }
      case P.DC_KEY_DOWN:
      case P.DC_KEY_UP: {
        if (typeof msg.code !== 'string' || !Object.prototype.hasOwnProperty.call(SCAN, msg.code)) return;
        const [scan, ext] = SCAN[msg.code];
        const down = msg.type === P.DC_KEY_DOWN;
        if (down) this.heldKeys.add(msg.code); else this.heldKeys.delete(msg.code);
        return this._key(scan, !!ext, !down);
      }
      case P.DC_RELEASE_ALL:
        return this.releaseAll();
    }
  }

  /** Releases everything the operator still holds (focus loss, session end). */
  releaseAll() {
    if (!this.api) return;
    for (const code of this.heldKeys) {
      const [scan, ext] = SCAN[code];
      try { this._key(scan, !!ext, true); } catch { /* ignore */ }
    }
    for (const name of this.heldButtons) {
      const b = BUTTONS[name];
      try { this._mouse(0, 0, b[1], b[2]); } catch { /* ignore */ }
    }
    this.heldKeys.clear();
    this.heldButtons.clear();
  }

  reset() {
    this.swallowed.clear();
    this.stopWatch();
    this.pausedUntil = 0;
    this.lastAbs = null;
    this.releaseAll();
    this.target = null;
    this.blockedWarned = false;
  }
}

module.exports = { InputInjector };
