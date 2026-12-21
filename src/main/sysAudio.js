'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * "Computer sound" for the operator without Z Admin's own sound (the operator's voice played here,
 * the app's sounds). Chromium's desktop audio takes everything the speakers play, so the operator
 * heard themselves when voice chat and computer sound were on together.
 *
 * vendor/audio/zaudiocap.exe (audiocap/, Rust) asks Windows 10 2004+ for "every process except
 * this one and its children" and writes 48 kHz stereo float PCM to stdout; it goes to the window
 * in small chunks. Older Windows or no helper: the caller falls back to Chromium's capture.
 */

const HEADER = Buffer.from('ZAC1');
const CHUNK_BYTES = 48000 * 8 * 0.02; // 20 ms of 48 kHz stereo float

function exePath() {
  return path.join(__dirname, '..', '..', 'vendor', 'audio', 'zaudiocap.exe').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

// process loopback exists since Windows 10 2004 (build 19041)
function supported() {
  if (process.platform !== 'win32') return false;
  const [maj, , build] = os.release().split('.').map(Number);
  return maj > 10 || (maj === 10 && build >= 19041);
}

let current = null; // { id, proc }
let nextId = 1;

/** Starts the capture; `send(buffer)` gets PCM chunks. Resolves { ok, id } or { ok: false, error }. */
function start(send, log = () => {}) {
  stop();
  if (!supported()) return Promise.resolve({ ok: false, error: 'нужна Windows 10 версии 2004 или новее' });
  const exe = exePath();
  if (!fs.existsSync(exe)) return Promise.resolve({ ok: false, error: 'нет помощника захвата звука' });
  let proc;
  try {
    proc = spawn(exe, [String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (err) {
    return Promise.resolve({ ok: false, error: err.message });
  }
  const id = nextId++;
  current = { id, proc };
  return new Promise((resolve) => {
    let started = false;
    let pending = Buffer.alloc(0);
    let errText = '';
    const done = (r) => { if (started) return; started = true; clearTimeout(timer); resolve(r); };
    const timer = setTimeout(() => { done({ ok: false, error: 'помощник захвата звука не ответил' }); stop(id); }, 3000);
    proc.stderr.on('data', (d) => { errText = (errText + d).slice(-300); });
    proc.on('error', (err) => { done({ ok: false, error: err.message }); });
    proc.on('exit', (code) => {
      if (current && current.id === id) current = null;
      if (!started) done({ ok: false, error: errText.trim() || `помощник захвата звука завершился (${code})` });
      else if (code) log('Захват звука компьютера остановился: ' + (errText.trim() || code));
    });
    proc.stdout.on('data', (d) => {
      pending = pending.length ? Buffer.concat([pending, d]) : d;
      if (!started) {
        if (pending.length < HEADER.length) return;
        if (!pending.subarray(0, HEADER.length).equals(HEADER)) { done({ ok: false, error: 'помощник захвата звука ответил не то' }); stop(id); return; }
        pending = pending.subarray(HEADER.length);
        done({ ok: true, id });
      }
      // whole frames only (8 bytes: two float samples), in ~20 ms pieces
      if (pending.length < CHUNK_BYTES) return;
      const whole = pending.length - (pending.length % 8);
      send(Buffer.from(pending.subarray(0, whole)));
      pending = pending.subarray(whole);
    });
  });
}

/** Stops the capture (only the given one, when an id is passed: a newer one keeps running). */
function stop(id) {
  const c = current;
  if (!c || (id && c.id !== id)) return;
  current = null;
  try { c.proc.stdin.end(); } catch { /* gone */ }
  setTimeout(() => { try { c.proc.kill(); } catch { /* gone */ } }, 1000);
}

module.exports = { start, stop, supported };
