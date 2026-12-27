import P from '../shared/protocol.js';
import { rtcConfig, steamAssist, watchPath, describePair } from './ice.js';
import { createMic } from './voice.js';
import { filesClient } from './fmProtocol.js';
import { createChatFileLink } from './chatFileLink.js';

export function videoCodecs() {
  const caps = (RTCRtpReceiver.getCapabilities && RTCRtpReceiver.getCapabilities('video')) || { codecs: [] };
  const names = { 'video/VP8': 'VP8', 'video/VP9': 'VP9', 'video/H264': 'H.264', 'video/AV1': 'AV1', 'video/H265': 'H.265' };
  const seen = new Set();
  return caps.codecs.map((c) => c.mimeType).filter((m) => names[m] && !seen.has(m) && seen.add(m)).map((m) => ({ mime: m, label: names[m] }));
}

/**
 * OPERATOR side WebRTC session. Signaling goes through the main process
 * (window.zadmin.op). Only what the host granted is requested.
 */
// gen: number of this connection inside the session (a new one after the internet dropped); the host
// starts its side anew when an offer brings another number. onLost: the path died after it worked.
export async function startOperatorSession({ granted, encoder, videoEl, sysAudioEl, voiceEl, voice = {}, onMicState, selfInfo, gen = 0, onLog, onEnded, onLost, onControl, onConnected, onStatus, onNotice, onChatFile }) {
  const z = window.zadmin.op;
  const pc = new RTCPeerConnection(rtcConfig());
  steamAssist(pc, 'operator', (s) => onLog && onLog(s));
  watchPath(pc, (s) => onLog && onLog(s));
  let streams = { screen: null, mic: null };
  let mic = null; // voice.js: stays the same track when the microphone dies and comes back
  let videoTx = null;
  let sysTx = null;   // computer sound from the host
  let voiceTx = null; // our mic to the host and the host's mic back
  let awaitingAnswer = false;
  let ended = false;
  let disconnectTimer = null;
  let worked = gen > 0; // a new connection after a drop is never "the networks don't let it through"
  const lostOnce = (why) => { if (ended) return; onLog && onLog('WebRTC: связь пропала (' + why + ')'); onLost ? onLost(why) : end('Соединение потеряно'); };
  const unsubs = [];
  const pendingAudio = [];
  const earlyCandidates = []; // the host's candidates can overtake its answer

  const send = (data) => z.sendSignal(JSON.parse(JSON.stringify(data)));

  pc.addEventListener('icecandidate', (e) => { if (e.candidate) send({ candidate: e.candidate.toJSON() }); });
  pc.addEventListener('connectionstatechange', () => {
    onLog && onLog(`WebRTC: ${pc.connectionState}`);
    clearTimeout(disconnectTimer);
    if (pc.connectionState === 'connected') { worked = true; onConnected && onConnected(); }
    if (pc.connectionState === 'failed' && worked) lostOnce('failed');
    else if (pc.connectionState === 'failed') end('Не удалось соединиться напрямую: сети обоих компьютеров это не пропускают. Поможет Radmin VPN или свой TURN-сервер (⚙ → Туннели)');
    if (pc.connectionState === 'closed') end();
    // often comes back by itself within seconds; otherwise a new connection is made
    if (pc.connectionState === 'disconnected') disconnectTimer = setTimeout(() => (worked ? lostOnce('disconnected') : end('Соединение потеряно')), 8000);
  });

  function routeAudio(track, stream) {
    const s = stream || new MediaStream([track]);
    if (streams.mic && stream && stream.id === streams.mic) voiceEl.srcObject = s;
    else sysAudioEl.srcObject = s;
  }
  pc.addEventListener('track', (e) => {
    console.log('[rtc] входящая дорожка', e.track.kind, 'потоки:', e.streams.map((x) => x.id).join(',') || 'нет', 'mid:', e.transceiver && e.transceiver.mid, 'ждём screen/mic:', streams.screen, streams.mic);
    if (e.track.kind === 'video') videoEl.srcObject = e.streams[0] || new MediaStream([e.track]);
    else if (streams.screen || streams.mic) routeAudio(e.track, e.streams[0]);
    else pendingAudio.push([e.track, e.streams[0]]);
  });


  if (granted.view_screen) {
    videoTx = pc.addTransceiver('video', { direction: 'recvonly' });
    setCodec(encoder.codec);
  }
  if (granted.system_audio) sysTx = pc.addTransceiver('audio', { direction: 'recvonly' });
  if (granted.voice_chat) await addVoice();

  async function addVoice() {
    try {
      mic = createMic({ muted: voice.micOff === true, gain: voice.mic === undefined ? 1 : voice.mic, onLog, onChange: (state) => onMicState && onMicState(state) });
      const opened = await Promise.race([mic.open(), new Promise((_, rej) => setTimeout(() => rej(new Error('нет ответа 10 с')), 10000))]);
      if (opened.fallback) onLog && onLog('Выбранный микрофон не открылся, взяли микрофон Windows по умолчанию');
      // its OWN transceiver: addTrack() would take over the free "computer sound" one created just above,
      // and then the host's voice had no channel left (operator heard nothing from the host)
    } catch (err) {
      // the track is sent anyway: silent now, with a voice as soon as a microphone is plugged in
      onLog && onLog('Микрофон недоступен: ' + err.message);
    }
    voiceTx = mic ? pc.addTransceiver(mic.stream.getAudioTracks()[0], { direction: 'sendrecv', streams: [mic.stream] }) : pc.addTransceiver('audio', { direction: 'recvonly' });
  }

  const control = pc.createDataChannel('control', { ordered: true });
  control.onopen = () => {
    sendControl({ type: P.DC_ENCODER, ...encoder });
    // our version and build: the host warns its user when they differ from its own
    // resume: this operator reconnects after a drop, so a closed channel doesn't mean it left
    if (selfInfo) sendControl({ type: P.DC_PEER_INFO, version: selfInfo.version, build: selfInfo.build, resume: 1 });
  };
  control.onmessage = (m) => {
    let msg;
    try { msg = JSON.parse(m.data); } catch { return; }
    if (msg && typeof msg.type === 'string') onControl(msg);
  };
  let files = granted.file_manager ? filesClient(pc.createDataChannel('files', { ordered: true })) : null;
  // files in the chat (both ways). A host older than 0.5.6 closes this channel: then there is no 📎.
  const chatFiles = createChatFileLink(pc.createDataChannel('chatfile', { ordered: true }), window.zadmin.chatfile, (ev) => onChatFile && onChatFile(ev));

  unsubs.push(z.onSignal(async (data) => {
    // what the host is doing / what failed there (text only, shown as is)
    if (typeof data.status === 'string') {
      const text = data.status.slice(0, 300);
      onLog && onLog('Пользователь: ' + text);
      if (data.fatal === true) return end(text);
      if (pc.connectionState !== 'connected') onStatus && onStatus(text);
      return;
    }
    if (typeof data.notice === 'string') {
      onLog && onLog('Пользователь: ' + data.notice);
      onNotice && onNotice(data.notice.slice(0, 300));
      return;
    }
    try {
      if (data.sdp && data.sdp.type === 'answer' && typeof data.sdp.sdp === 'string') {
        if (data.streams && typeof data.streams === 'object') {
          streams = { screen: typeof data.streams.screen === 'string' ? data.streams.screen : null, mic: typeof data.streams.mic === 'string' ? data.streams.mic : null };
        }
        // one answer per offer: a resent offer can bring a second answer, sometimes right behind the first
        // one (while that is still being applied). A renegotiation (codec, voice or computer sound allowed
        // later) sends a new offer and waits for its answer again.
        if (!awaitingAnswer) return;
        awaitingAnswer = false;
        onLog && onLog(`ответ пользователя получен (${data.sdp.sdp.length} Б)`);
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp.sdp });
        for (const c of earlyCandidates.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        pendingAudio.splice(0).forEach(([t, s]) => routeAudio(t, s));
      } else if (data.candidate && !pc.remoteDescription) {
        earlyCandidates.push(data.candidate);
      } else if (data.candidate) {
        await pc.addIceCandidate(data.candidate).catch(() => {});
      }
    } catch (err) {
      onLog && onLog('Ошибка WebRTC: ' + err.message);
      end('Ошибка WebRTC: ' + err.message);
    }
  }));
  unsubs.push(z.onEnded((reason) => end(reason || 'Сеанс завершён')));

  async function offer() {
    const o = await pc.createOffer();
    // experimental: computer sound as stereo Opus with a high bitrate (the receiver's SDP tells the
    // sender's encoder what it may do). Only the first audio section, that's the computer sound.
    if (encoder.audioKbps > 0 && granted.system_audio) {
      o.sdp = hqOpus(o.sdp, encoder.audioKbps);
      console.log('[rtc] звук компьютера: Opus стерео до', encoder.audioKbps, 'кбит/с');
    }
    await pc.setLocalDescription(o);
    awaitingAnswer = true;
    send({ sdp: { type: 'offer', sdp: pc.localDescription.sdp }, gen });
  }
  function hqOpus(sdp, kbps) {
    const NL = sdp.includes('\r\n') ? '\r\n' : '\n';
    const parts = sdp.split(NL + 'm=');
    let done = false;
    for (let i = 1; i < parts.length && !done; i++) {
      if (!parts[i].startsWith('audio')) continue;
      const pt = (/a=rtpmap:(\d+) opus\/48000/i.exec(parts[i]) || [])[1];
      if (!pt) continue;
      const extra = `stereo=1;sprop-stereo=1;maxaveragebitrate=${kbps * 1000}`;
      const re = new RegExp(`a=fmtp:${pt} ([^\\r\\n]*)`);
      parts[i] = re.test(parts[i]) ? parts[i].replace(re, (_m, p) => `a=fmtp:${pt} ${p};${extra}`) : parts[i] + NL + `a=fmtp:${pt} ${extra}`;
      done = true;
    }
    return parts.join(NL + 'm=');
  }
  await offer();
  onLog && onLog(`предложение отправлено (${pc.localDescription.sdp.length} Б)`);
  // the host's answer may get lost on the way: ask again, then say so instead of spinning forever
  let answerTries = 0;
  const answerTimer = setInterval(() => {
    if (ended || pc.remoteDescription) return clearInterval(answerTimer);
    answerTries++;
    if (answerTries <= 2) {
      onLog && onLog(`ответа от пользователя нет ${answerTries * 8} с, отправляем предложение ещё раз`);
      send({ sdp: { type: 'offer', sdp: pc.localDescription.sdp }, gen });
    } else {
      clearInterval(answerTimer);
      onLog && onLog('ответ от пользователя так и не пришёл');
      onStatus && onStatus('Ответ от пользователя не приходит. Завершите сеанс и подключитесь снова; журнал: %APPDATA%\\z-admin\\zadmin.log');
    }
  }, 8000);
  unsubs.push(() => clearInterval(answerTimer));

  function setCodec(codec) {
    if (!videoTx || !videoTx.setCodecPreferences) return;
    const all = (RTCRtpReceiver.getCapabilities('video') || { codecs: [] }).codecs;
    if (!codec || codec === 'auto') { videoTx.setCodecPreferences([]); return; }
    const first = all.filter((c) => c.mimeType === codec);
    if (!first.length) return;
    videoTx.setCodecPreferences([...first, ...all.filter((c) => c.mimeType !== codec)]);
  }

  function sendControl(msg) {
    if (control.readyState === 'open') control.send(JSON.stringify(msg));
  }

  async function stats() {
    const r = await pc.getStats();
    const out = {};
    let pair = null;
    const byId = new Map();
    r.forEach((s) => byId.set(s.id, s));
    r.forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'video') {
        out.fps = s.framesPerSecond || 0;
        out.width = s.frameWidth || 0;
        out.height = s.frameHeight || 0;
        out.videoBytes = s.bytesReceived || 0;
        const c = byId.get(s.codecId);
        out.codec = c ? c.mimeType.replace('video/', '') : '';
        out.decoder = s.decoderImplementation || '';
        out.decoderHw = s.powerEfficientDecoder === true;
        out.lost = s.packetsLost || 0;
        out.recv = s.packetsReceived || 0;
        out.jitter = s.jitter != null ? Math.round(s.jitter * 1000) : null;
      }
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = byId.get(s.selectedCandidatePairId);
    });
    if (pair) {
      out.rtt = pair.currentRoundTripTime != null ? Math.round(pair.currentRoundTripTime * 1000) : null;
      out.bytesReceived = pair.bytesReceived || 0;
      out.bytesSent = pair.bytesSent || 0;
      const lc = byId.get(pair.localCandidateId);
      const rc = byId.get(pair.remoteCandidateId);
      out.transport = describePair(lc, rc).replace(/ \(.*$/, '') + ` · ${(lc && lc.protocol || '').toUpperCase()}`;
    }
    return out;
  }

  // quiet: replaced by a new connection, the session itself goes on
  function end(reason, quiet = false) {
    if (ended) return;
    ended = true;
    clearTimeout(disconnectTimer);
    unsubs.splice(0).forEach((u) => u());
    if (mic) mic.close();
    try { pc.close(); } catch { /* ignore */ }
    videoEl.srcObject = null;
    sysAudioEl.srcObject = null;
    voiceEl.srcObject = null;
    if (!quiet) onEnded(reason);
  }

  return {
    end,
    dispose: () => end(null, true),
    get connected() { return pc.connectionState === 'connected'; },
    sendControl,
    get files() { return files; },
    chatFiles,
    /** file manager allowed later in the session: open its channel now */
    ensureFiles() {
      if (!files) files = filesClient(pc.createDataChannel('files', { ordered: true }));
      return files;
    },
    stats,
    get hasMic() { return !!mic; },
    /** a microphone really works right now */
    get micLive() { return !!mic && mic.live; },
    /** voice chat / computer sound allowed later in the session: make room for them and renegotiate */
    async addMedia({ voice, system }) {
      let changed = false;
      if (system && !sysTx) { sysTx = pc.addTransceiver('audio', { direction: 'recvonly' }); changed = true; }
      if (voice && !voiceTx) { await addVoice(); changed = true; }
      if (changed && !ended) {
        await offer();
        onLog && onLog(`новое предложение для звука (${pc.localDescription.sdp.length} Б)`);
      }
      return { hasMic: !!mic, micLive: !!mic && mic.live };
    },
    setMicMuted: (muted) => { if (mic) mic.setMuted(muted); },
    setMicGain: (v) => { if (mic) mic.setGain(v); },
    async changeCodec(codec) {
      setCodec(codec);
      await offer(); // renegotiate; the host answers again
    },
  };
}
