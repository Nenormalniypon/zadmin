// Microphone and speakers chosen in ⚙ (stored in the main process settings).
// Device ids are per app origin, they survive restarts. A device that is gone falls back to the default one.

let prefs = { mic: '', speaker: '', processing: true };
// every <audio> that plays the other side (system sound and voice, both roles)
const SINK_IDS = ['remoteSystemAudio', 'remoteVoice', 'hostRemoteVoice'];
const extraSinks = new Set(); // elements made on the fly (voice above 100 %, voice.js)
export function addSinkElement(el) { extraSinks.add(el); setSink(el); }
export function removeSinkElement(el) { extraSinks.delete(el); }

export async function loadAudioPrefs() {
  try { prefs = { ...prefs, ...(await window.zadmin.app.audioGet()) }; } catch { /* defaults */ }
  applySinks();
  return prefs;
}

export const audioPrefs = () => ({ ...prefs });

export async function saveAudioPrefs(next) {
  prefs = { mic: String(next.mic || ''), speaker: String(next.speaker || ''), processing: next.processing !== false };
  try { await window.zadmin.app.audioSet(prefs); } catch { /* keep it for this run */ }
  applySinks();
  window.dispatchEvent(new CustomEvent('zadmin:audio-prefs')); // a running session switches its microphone
}

/** `raw`: no echo cancellation / noise suppression / AGC (some USB mics go silent with them in Chromium) */
export function micConstraints(raw = !prefs.processing, deviceId = prefs.mic) {
  const on = !raw;
  const c = { echoCancellation: on, noiseSuppression: on, autoGainControl: on };
  // `exact`: with `ideal` Chromium was free to open another mic, and did (a friend picked DroidCam and got the default one)
  if (deviceId) c.deviceId = { exact: deviceId };
  return c;
}

/**
 * Opens exactly the chosen mic. If it's gone (unplugged, id changed), falls back to the Windows default
 * and says so: { stream, fallback, label }.
 */
export async function openMicStream({ raw = !prefs.processing, deviceId = prefs.mic } = {}) {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(raw, deviceId), video: false });
    return { stream, fallback: false };
  } catch (err) {
    if (!deviceId || !['OverconstrainedError', 'NotFoundError', 'NotReadableError'].includes(err.name)) throw err;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints(raw, ''), video: false });
    return { stream, fallback: true, why: err.name };
  }
}

export async function setSink(el, id = prefs.speaker) {
  if (!el || typeof el.setSinkId !== 'function') return;
  try { await el.setSinkId(id || ''); } catch { try { await el.setSinkId(''); } catch { /* default */ } }
}

export function applySinks() {
  for (const id of SINK_IDS) setSink(document.getElementById(id));
  for (const el of extraSinks) setSink(el);
}

/** [{ deviceId, label }] for 'audioinput' / 'audiooutput'; the default entries come first. */
export async function listDevices(kind) {
  let all = [];
  try { all = await navigator.mediaDevices.enumerateDevices(); } catch { return []; }
  return all
    .filter((d) => d.kind === kind && d.deviceId !== 'default' && d.deviceId !== 'communications')
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || (kind === 'audioinput' ? 'Микрофон ' : 'Динамики ') + (i + 1) }));
}
