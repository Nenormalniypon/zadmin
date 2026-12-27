// Voice of both sides: volume up to 200 % and a microphone that comes back by itself.
import { openMicStream, audioPrefs, addSinkElement, removeSinkElement } from './audioDevices.js';

// the clock of these graphs doesn't depend on the speakers: they may be unplugged too
const newContext = () => new AudioContext({ latencyHint: 'interactive', sinkId: { type: 'none' } });

/** Volume with a limiter behind it: above 100 % loud words are held back instead of crackling. */
function volumeNode(ctx, out) {
  const gain = ctx.createGain();
  const limit = ctx.createDynamicsCompressor();
  limit.threshold.value = -3;
  limit.knee.value = 0;
  limit.ratio.value = 20;
  limit.attack.value = 0.002;
  limit.release.value = 0.12;
  const trim = ctx.createGain();
  trim.gain.value = 0.8; // the compressor adds its own make-up gain (about +1.7 dB)
  limit.connect(trim).connect(out);
  let loud = null;
  return {
    input: gain,
    set(v) {
      gain.gain.value = v;
      if ((v > 1) === loud) return;
      loud = v > 1;
      gain.disconnect();
      gain.connect(loud ? limit : out); // up to 100 % nothing touches the sound
    },
  };
}

/**
 * The other side's voice in an <audio> element, 0…2. An element can't be louder than 1, so above
 * that the sound goes through a graph into a second element, and the first one stays silent.
 */
export function voiceOutput(el) {
  let stream = null;
  let volume = 1;
  let muted = false;
  let boost = null;

  function dropBoost() {
    if (!boost) return;
    removeSinkElement(boost.el);
    boost.el.pause();
    boost.el.srcObject = null;
    boost.ctx.close().catch(() => {});
    boost = null;
  }
  function makeBoost() {
    const ctx = newContext();
    const dest = ctx.createMediaStreamDestination();
    const vol = volumeNode(ctx, dest);
    ctx.createMediaStreamSource(stream).connect(vol.input);
    const out = new Audio();
    out.srcObject = dest.stream;
    boost = { ctx, vol, el: out, stream };
    addSinkElement(out);
    ctx.resume().catch(() => {});
    out.play().catch(() => {});
  }
  function apply() {
    if (el.srcObject !== stream) el.srcObject = stream;
    const loud = volume > 1 && !!stream && stream.getAudioTracks().length > 0;
    if (boost && (!loud || boost.stream !== stream)) dropBoost();
    if (loud && !boost) {
      try { makeBoost(); } catch (err) { console.log('[rtc] громкость выше 100 % не включилась:', err.message); dropBoost(); }
    }
    el.volume = Math.min(1, volume);
    el.muted = muted || !!boost; // still attached: Chromium only decodes a remote track that an element plays
    if (boost) { boost.vol.set(volume); boost.el.muted = muted; }
  }
  return {
    get srcObject() { return stream; },
    set srcObject(s) { stream = s || null; apply(); },
    get volume() { return volume; },
    set volume(v) { volume = Math.min(2, Math.max(0, Number(v) || 0)); apply(); },
    get muted() { return muted; },
    set muted(m) { muted = !!m; apply(); },
  };
}

/**
 * Our microphone for a session. WebRTC gets one track that lives as long as the session; the real
 * microphone is plugged into it from behind. So when the microphone dies and comes back, or another
 * one is chosen in ⚙, only the plug changes and nothing has to be negotiated with the other side.
 * onChange('lost' | 'back').
 */
export function createMic({ muted = false, gain = 1, onLog = () => {}, onChange = () => {} } = {}) {
  const ctx = newContext();
  const dest = ctx.createMediaStreamDestination();
  dest.channelCount = 1;
  const vol = volumeNode(ctx, dest);
  const track = dest.stream.getAudioTracks()[0];
  let raw = null;      // { stream, track, node, fallback, group }
  let closed = false;
  let opening = null;
  let lost = false;
  let usedPrefs = '';
  let settle = 0;

  const live = () => !!raw && raw.track.readyState === 'live' && !raw.ended;
  const inputs = async () => (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audioinput');
  const defaultGroup = (list) => (list.find((d) => d.deviceId === 'default') || {}).groupId || '';

  function applyMute() {
    track.enabled = !muted;
    if (raw) raw.track.enabled = !muted;
  }
  function drop() {
    if (!raw) return;
    const old = raw;
    raw = null;
    old.node.disconnect();
    old.stream.getTracks().forEach((t) => t.stop());
  }

  /** Opens the microphone and plugs it in; the old one goes only when the new one works. */
  function open() {
    if (!opening) opening = plug().finally(() => { opening = null; });
    return opening;
  }
  async function plug() {
    if (!live()) drop(); // a dead one can keep the device busy
    usedPrefs = JSON.stringify(audioPrefs());
    const got = await openMicStream();
    const t = got.stream.getAudioTracks()[0];
    if (closed || !t) {
      got.stream.getTracks().forEach((x) => x.stop());
      throw new Error(closed ? 'сеанс уже закончился' : 'нет дорожки');
    }
    const next = { stream: got.stream, track: t, fallback: got.fallback, ended: false, group: '', node: ctx.createMediaStreamSource(got.stream) };
    next.group = defaultGroup(await inputs());
    t.addEventListener('ended', () => {
      next.ended = true;
      if (closed || raw !== next) return;
      if (!lost) { lost = true; onLog(`Микрофон отключился (${t.label}), ждём, пока он вернётся`); onChange('lost'); }
      check(400);
    });
    drop();
    if (closed) { got.stream.getTracks().forEach((x) => x.stop()); throw new Error('сеанс уже закончился'); }
    raw = next;
    applyMute();
    next.node.connect(vol.input);
    ctx.resume().catch(() => {});
    if (lost) { lost = false; onLog('Микрофон снова работает: ' + t.label); onChange('back'); }
    return { fallback: got.fallback, label: t.label };
  }

  /** Is the microphone in use still the right one? */
  async function review() {
    if (closed || opening) return;
    let again = !live();
    if (!again) {
      const list = await inputs();
      if (closed || opening || !raw) return;
      const { mic } = audioPrefs();
      const id = raw.track.getSettings().deviceId;
      const chosenBack = raw.fallback && mic && list.some((d) => d.deviceId === mic);
      const gone = id && !list.some((d) => d.deviceId === id);
      const group = defaultGroup(list);
      const otherDefault = (!mic || raw.fallback) && group && raw.group && group !== raw.group;
      again = chosenBack || gone || otherDefault || usedPrefs !== JSON.stringify(audioPrefs());
    }
    if (again) await open().catch(() => { if (!live()) lost = true; });
  }
  function check(ms) { clearTimeout(settle); settle = setTimeout(() => review().catch(() => {}), ms); }

  const onDevices = () => check(700); // Windows reports one plug as several changes
  const onPrefs = () => check(50);
  navigator.mediaDevices.addEventListener('devicechange', onDevices);
  window.addEventListener('zadmin:audio-prefs', onPrefs);
  // some drivers bring the microphone back without telling anyone
  const retry = setInterval(() => { if (!live()) review().catch(() => {}); }, 3000);

  vol.set(gain);
  applyMute();
  return {
    stream: dest.stream,
    open: () => open().catch((err) => { lost = true; throw err; }),
    get live() { return live(); },
    setMuted(m) { muted = !!m; applyMute(); },
    setGain(v) { vol.set(Math.min(2, Math.max(0, Number(v) || 0))); },
    close() {
      if (closed) return;
      closed = true;
      clearInterval(retry);
      clearTimeout(settle);
      navigator.mediaDevices.removeEventListener('devicechange', onDevices);
      window.removeEventListener('zadmin:audio-prefs', onPrefs);
      drop();
      track.stop();
      ctx.close().catch(() => {});
    },
  };
}
