import P from '../shared/protocol.js';

const BUTTON_NAMES = ['left', 'middle', 'right', 'back', 'forward'];
// keys the operator's own Windows would react to - never forwarded (Win key is excluded on purpose)
const NEVER_SEND = new Set(['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight']);

/**
 * Captures the operator's mouse/keyboard over the remote video and sends
 * raw events. Keys are sent as KeyboardEvent.code (physical key), and the
 * host turns them into scan codes - so held W/A/S/D/Shift behave like
 * physically held keys in games. "Game mode" uses Pointer Lock and sends
 * raw relative mouse deltas for mouse-look.
 */
export function attachInput({ videoEl, stageEl, send, isBlocked, gameMode, mouseEnabled = () => true, enterFullscreen = () => {}, sensitivity = () => 1, onLockFailed = () => {}, systemKeys = () => false, beforePaste = null, onKeyboardCapture = () => {} }) {
  const held = new Set();
  let pendingMove = null;
  let rel = { dx: 0, dy: 0 };
  let raf = 0;

  function contentRect() {
    const r = videoEl.getBoundingClientRect();
    const vw = videoEl.videoWidth || r.width;
    const vh = videoEl.videoHeight || r.height;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = vw * scale;
    const h = vh * scale;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
  }

  function flush() {
    raf = 0;
    if (pendingMove) { send({ type: P.DC_MOUSE_MOVE, ...pendingMove }); pendingMove = null; }
    // whole pixels only; keep the fraction for the next frame so slow sensitivity stays smooth
    const dx = Math.trunc(rel.dx);
    const dy = Math.trunc(rel.dy);
    if (dx || dy) { send({ type: P.DC_MOUSE_REL, dx, dy }); rel = { dx: rel.dx - dx, dy: rel.dy - dy }; }
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(flush); };
  const locked = () => document.pointerLockElement === videoEl;

  // Pointer Lock often fails on the first try: the fullscreen switch in the same click cancels it,
  // unadjustedMovement isn't supported on some PCs, or Chromium is still in its cool-down after
  // the last unlock. So keep retrying for a moment instead of giving up after one request.
  let lockWanted = 0; // deadline for retries
  let lockTimer = 0;
  function lock() {
    clearTimeout(lockTimer);
    if (locked() || !gameMode() || !mouseEnabled() || isBlocked()) { lockWanted = 0; return; }
    if (!lockWanted) lockWanted = Date.now() + 2500;
    if (Date.now() > lockWanted) {
      lockWanted = 0;
      onLockFailed();
      return;
    }
    videoEl.focus();
    let p;
    try { p = videoEl.requestPointerLock({ unadjustedMovement: true }); } catch { p = null; }
    Promise.resolve(p)
      .catch((err) => {
        if (err && err.name === 'NotSupportedError') return videoEl.requestPointerLock(); // no raw input here
        throw err;
      })
      .then(() => { if (!locked()) throw new Error('not locked'); lockWanted = 0; })
      .catch(() => { if (lockWanted) lockTimer = setTimeout(lock, 300); });
  }
  const onLockError = () => { if (lockWanted) { clearTimeout(lockTimer); lockTimer = setTimeout(lock, 300); } };
  const onFsChange = () => { if (lockWanted && !locked()) { clearTimeout(lockTimer); lockTimer = setTimeout(lock, 50); } };

  function onMove(e) {
    if (isBlocked() || !mouseEnabled()) return;
    if (locked()) {
      const k = sensitivity();
      rel.dx += e.movementX * k;
      rel.dy += e.movementY * k;
    } else {
      const c = contentRect();
      const x = (e.clientX - c.left) / c.width;
      const y = (e.clientY - c.top) / c.height;
      if (x < 0 || y < 0 || x > 1 || y > 1) return;
      pendingMove = { x, y };
    }
    schedule();
  }

  function onDown(e) {
    if (isBlocked()) return;
    e.preventDefault();
    videoEl.focus();
    if (!mouseEnabled()) return; // click only focuses (keyboard still works)
    if (gameMode() && !locked()) {
      // fullscreen + Keyboard Lock in the same click: Esc then goes to the game instead of
      // releasing the mouse. Leaving is Shift+Esc (handled in operatorUi).
      if (!document.fullscreenElement) enterFullscreen();
      lockWanted = 0;
      lock();
    }
    const b = BUTTON_NAMES[e.button];
    if (!b) return;
    flush();
    held.add('btn:' + b);
    send({ type: P.DC_MOUSE_DOWN, button: b });
  }

  function onUp(e) {
    const b = BUTTON_NAMES[e.button];
    if (!b || !held.has('btn:' + b)) return;
    e.preventDefault();
    flush();
    held.delete('btn:' + b);
    send({ type: P.DC_MOUSE_UP, button: b });
  }

  function onWheel(e) {
    if (isBlocked()) return;
    e.preventDefault();
    if (!mouseEnabled()) return;
    const k = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1.2;
    send({ type: P.DC_MOUSE_WHEEL, dx: e.deltaX * k, dy: e.deltaY * k });
  }

  function onKey(e) {
    if (isBlocked() || document.activeElement !== videoEl) return;
    // Win goes to the remote PC only when Keyboard Lock holds it (fullscreen); in a window the
    // operator's own Windows takes it, and half a combo would open the host's Start menu
    if (NEVER_SEND.has(e.code) && !systemKeys()) return;
    if (e.code === 'Escape' && e.shiftKey) return; // Shift+Esc = leave game mode / fullscreen, not sent
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'keydown') {
      if (e.repeat || held.has(e.code)) return; // host OS does auto-repeat while the key is held
      // Ctrl+V with files copied on this PC: put them into the host's clipboard first, then paste
      if (e.code === 'KeyV' && (e.ctrlKey || e.metaKey) && beforePaste) {
        const wait = beforePaste();
        if (wait) {
          wait.then((ok) => {
            if (!ok) return;
            const ctrl = held.has('ControlLeft') || held.has('ControlRight');
            if (!ctrl) send({ type: P.DC_KEY_DOWN, code: 'ControlLeft' });
            send({ type: P.DC_KEY_DOWN, code: 'KeyV' });
            send({ type: P.DC_KEY_UP, code: 'KeyV' });
            if (!ctrl) send({ type: P.DC_KEY_UP, code: 'ControlLeft' });
          });
          return;
        }
      }
      held.add(e.code);
      send({ type: P.DC_KEY_DOWN, code: e.code });
    } else {
      if (!held.has(e.code)) return;
      held.delete(e.code);
      send({ type: P.DC_KEY_UP, code: e.code });
    }
  }

  /** Win, Alt+Tab, Alt+F4... caught by the keyboard hook in the main process (see kbhook.js) */
  function systemKey(code, down) {
    if (typeof code !== 'string') return;
    if (down) {
      if (isBlocked() || held.has(code)) return;
      held.add(code);
      send({ type: P.DC_KEY_DOWN, code });
    } else if (held.delete(code)) {
      send({ type: P.DC_KEY_UP, code });
    }
  }

  // the keyboard belongs to the remote screen while it has focus in a focused window
  let captured = false;
  function updateCapture() {
    const now = document.hasFocus() && document.activeElement === videoEl && !isBlocked();
    if (now === captured) return;
    captured = now;
    onKeyboardCapture(now);
  }
  const onFocusChange = () => setTimeout(updateCapture, 0);

  function releaseAll() {
    if (!held.size) return;
    held.clear();
    send({ type: P.DC_RELEASE_ALL });
  }

  const onBlur = () => { releaseAll(); onFocusChange(); };
  const onVisibility = () => { if (document.hidden) releaseAll(); };
  const prevent = (e) => e.preventDefault();

  videoEl.tabIndex = 0;
  videoEl.addEventListener('focus', onFocusChange);
  videoEl.addEventListener('blur', onFocusChange);
  window.addEventListener('focus', onFocusChange);
  const captureTimer = setInterval(updateCapture, 500); // dialogs opening etc.
  videoEl.addEventListener('mousemove', onMove);
  videoEl.addEventListener('mousedown', onDown);
  window.addEventListener('mouseup', onUp);
  videoEl.addEventListener('wheel', onWheel, { passive: false });
  videoEl.addEventListener('contextmenu', prevent);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);
  const onLockChange = () => { if (!locked()) flush(); else lockWanted = 0; };
  document.addEventListener('pointerlockchange', onLockChange);
  document.addEventListener('pointerlockerror', onLockError);
  document.addEventListener('fullscreenchange', onFsChange);

  /** Mouse control switched off: let go of any held buttons and the pointer lock. */
  function releaseMouse() {
    for (const k of [...held]) {
      if (!k.startsWith("btn:")) continue;
      held.delete(k);
      send({ type: P.DC_MOUSE_UP, button: k.slice(4) });
    }
    pendingMove = null;
    rel = { dx: 0, dy: 0 };
    lockWanted = 0;
    clearTimeout(lockTimer);
    if (locked()) document.exitPointerLock();
  }

  return {
    releaseAll,
    releaseMouse,
    systemKey,
    detach() {
      releaseAll();
      clearInterval(captureTimer);
      if (captured) { captured = false; onKeyboardCapture(false); }
      videoEl.removeEventListener('focus', onFocusChange);
      videoEl.removeEventListener('blur', onFocusChange);
      window.removeEventListener('focus', onFocusChange);
      cancelAnimationFrame(raf);
      lockWanted = 0;
      clearTimeout(lockTimer);
      if (locked()) document.exitPointerLock();
      videoEl.removeEventListener('mousemove', onMove);
      videoEl.removeEventListener('mousedown', onDown);
      window.removeEventListener('mouseup', onUp);
      videoEl.removeEventListener('wheel', onWheel);
      videoEl.removeEventListener('contextmenu', prevent);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', onKey, true);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('pointerlockchange', onLockChange);
      document.removeEventListener('pointerlockerror', onLockError);
      document.removeEventListener('fullscreenchange', onFsChange);
    },
  };
}
