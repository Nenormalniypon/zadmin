// Small UI sounds made with Web Audio (no sound files): a soft tick on hover,
// a short "tap" on press, and a rising / falling pair for toggles.

const INTERACTIVE = [
  'm3e-button', 'm3e-icon-button', 'm3e-menu-item', 'm3e-option',
  'm3e-checkbox', 'm3e-switch', 'm3e-select', '.swatch', '.fm-table tr.item', 'button',
].join(',');

let ctx = null;
let master = null;
let enabled = true;
let eventsOn = true;
let volume = 0.7;

function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.connect(ctx.destination);
  }
  master.gain.value = volume;
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function blip({ f0, f1, dur, gain, type = 'sine', delay = 0 }) {
  const a = audio();
  const t = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.02);
}

// a few ms of filtered noise = the "physical" part of a click
function tick(gain, freq) {
  const a = audio();
  const len = Math.floor(a.sampleRate * 0.012);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 3;
  const src = a.createBufferSource();
  src.buffer = buf;
  const bp = a.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.value = freq;
  bp.Q.value = 1.2;
  const g = a.createGain();
  g.gain.value = gain;
  src.connect(bp).connect(g).connect(master);
  src.start();
}

const vary = (f) => f * (0.97 + Math.random() * 0.06); // tiny pitch variation so it doesn't sound robotic

// ---- Windows XP style (test version): own sounds in the XP manner, nothing taken from Windows ----
const isXp = () => document.documentElement.classList.contains('style-xp');
// a soft bell: sine + a quiet inharmonic overtone, long decay
function bell(f, delay, gain = 0.11, dur = 0.7) {
  const a = audio();
  const t = a.currentTime + delay;
  for (const [mul, g0] of [[1, gain], [2.76, gain * 0.18], [5.4, gain * 0.05]]) {
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(f * mul, t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(g0, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur / mul ** 0.3);
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
}
const XP_EVENTS = {
  connected: [[622, 0], [932, 0.11], [1245, 0.22], [1568, 0.33]], // rising chime
  ended: [[1245, 0], [932, 0.13], [740, 0.26], [622, 0.39]],      // falling chime
  message: [[1175, 0], [880, 0.14]],                              // "ding-dong"
  request: [[880, 0], [1175, 0.11], [880, 0.22], [1175, 0.33]],   // attention
};

export const sounds = {
  hover() {
    if (!enabled || isXp()) return; // XP made no sound on hover
    try { blip({ f0: vary(2100), f1: 1700, dur: 0.035, gain: 0.03, type: 'triangle' }); } catch { /* no audio */ }
  },
  click() {
    if (!enabled) return;
    try {
      if (isXp()) { tick(0.3, 1800); blip({ f0: 1250, f1: 1150, dur: 0.025, gain: 0.05, type: 'square' }); return; } // dry "tk" like XP navigation
      tick(0.22, vary(2600));
      blip({ f0: vary(680), f1: 300, dur: 0.07, gain: 0.1 });
    } catch { /* no audio */ }
  },
  toggle(on) {
    if (!enabled) return;
    try {
      if (isXp()) { tick(0.3, on ? 2000 : 1500); return; }
      tick(0.16, 3000);
      blip({ f0: on ? 520 : 880, f1: on ? 880 : 520, dur: 0.06, gain: 0.07, type: 'triangle' });
    } catch { /* no audio */ }
  },
  /** session events: connected, ended, message, request (own switch, independent of the UI sounds) */
  event(name) {
    if (!eventsOn) return;
    if (isXp() && XP_EVENTS[name]) {
      try { for (const [f, d] of XP_EVENTS[name]) bell(f, d); } catch { /* no audio */ }
      return;
    }
    const notes = {
      connected: [[523, 0], [659, 0.09], [784, 0.18]],   // rising C-E-G
      ended: [[659, 0], [523, 0.1], [392, 0.2]],          // falling
      message: [[988, 0], [1319, 0.08]],                  // two soft pings
      request: [[784, 0], [784, 0.16], [1047, 0.32]],     // "attention"
    }[name];
    if (!notes) return;
    try { for (const [f, d] of notes) blip({ f0: f, f1: f * 0.98, dur: 0.16, gain: 0.12, type: 'sine', delay: d }); } catch { /* no audio */ }
  },
  setEvents(v) { eventsOn = !!v; },
  setEnabled(v) { enabled = !!v; },
  setVolume(v) { volume = Math.max(0, Math.min(1, Number(v) || 0)); if (master) master.gain.value = volume; },
};

/**
 * Hooks every interactive element through event delegation. Nothing plays over
 * the remote screen (the operator's clicks there belong to the remote PC).
 */
export function initSounds() {
  let lastHover = null;
  const target = (e) => {
    const path = e.composedPath ? e.composedPath() : [e.target];
    for (const n of path) {
      if (!(n instanceof Element)) continue;
      if (n.id === 'stage' || n.id === 'remoteVideo') return null;
      if (n.matches && n.matches(INTERACTIVE)) {
        if (n.disabled || n.hasAttribute('disabled')) return null;
        return n;
      }
    }
    return null;
  };

  document.addEventListener('pointerover', (e) => {
    const el = target(e);
    if (el && el !== lastHover) sounds.hover();
    lastHover = el;
  }, true);

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const el = target(e);
    if (!el) return;
    const isToggle = el.hasAttribute('toggle') || el.matches('m3e-switch, m3e-checkbox');
    if (el.matches('m3e-button-group > *')) {
      sounds.toggle(true); // one of a choice: it only ever switches on
    } else if (isToggle) {
      // the state flips after the click; predict it from the current one
      const on = el.matches('m3e-switch, m3e-checkbox') ? !el.checked : !el.selected;
      sounds.toggle(on);
    } else {
      sounds.click();
    }
  }, true);
}
