import P from '../shared/protocol.js';
import { rtcConfig, steamAssist, watchPath, describePair } from './ice.js';
import { openMicStream } from './audioDevices.js';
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
export async function startOperatorSession({ granted, encoder, videoEl, sysAudioEl, voiceEl, selfInfo, onLog, onEnded, onControl, onConnected, onStatus, onNotice, onChatFile }) {
  const z = window.zadmin.op;
  const pc = new RTCPeerConnection(rtcConfig());
  steamAssist(pc, 'operator', (s) => onLog && onLog(s));
  watchPath(pc, (s) => onLog && onLog(s));
  let streams = { screen: null, mic: null };
  let micStream = null;
  let videoTx = null;
  let sysTx = null;   // computer sound from the host
  let voiceTx = null; // our mic to the host and the host's mic back
  let awaitingAnswer = false;
  let ended = false;
  let disconnectTimer = null;
  const unsubs = [];
  const pendingAudio = [];
  const earlyCandidates = []; // the host's candidates can overtake its answer

  const send = (data) => z.sendSignal(JSON.parse(JSON.stringify(data)));

  pc.addEventListener('icecandidate', (e) => { if (e.candidate) send({ candidate: e.candidate.toJSON() }); });
  pc.addEventListener('connectionstatechange', () => {
    onLog && onLog(`WebRTC: ${pc.connectionState}`);
    clearTimeout(disconnectTimer);
    if (pc.connectionState === 'connected') onConnected && onConnected();
    if (pc.connectionState === 'failed') end('Не удалось установить прямое соединение: сети обоих компьютеров его не пропускают. Ссылка (туннель) передаёт только рукопожатие, а картинке нужен прямой путь. Помогает прямое подключение через Radmin VPN или свой TURN-сервер (⚙ → Туннели)');
    if (pc.connectionState === 'closed') end();
    if (pc.connectionState === 'disconnected') disconnectTimer = setTimeout(() => end('Соединение потеряно'), 8000);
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
      const opened = await openMicStream();
      micStream = opened.stream;
      if (opened.fallback) onLog && onLog('Выбранный микрофон не открылся, взяли микрофон Windows по умолчанию');
      // its OWN transceiver: addTrack() would take over the free "computer sound" one created just above,
      // and then the host's voice had no channel left (operator heard nothing from the host)
      const t = micStream.getAudioTracks()[0];
      voiceTx = t ? pc.addTransceiver(t, { direction: 'sendrecv', streams: [micStream] }) : pc.addTransceiver('audio', { direction: 'recvonly' });
    } catch (err) {
      onLog && onLog('Микрофон недоступен: ' + err.message);
      voiceTx = pc.addTransceiver('audio', { direction: 'recvonly' });
    }
  }

  const control = pc.createDataChannel('control', { ordered: true });
  control.onopen = () => {
    sendControl({ type: P.DC_ENCODER, ...encoder });
    // our version and build: the host warns its user when they differ from its own
    if (selfInfo) sendControl({ type: P.DC_PEER_INFO, version: selfInfo.version, build: selfInfo.build });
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
      onLog && onLog('Хост: ' + text);
      if (data.fatal === true) return end(text);
      if (pc.connectionState !== 'connected') onStatus && onStatus(text);
      return;
    }
    if (typeof data.notice === 'string') {
      onLog && onLog('Хост: ' + data.notice);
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
        onLog && onLog(`ответ хоста получен (${data.sdp.sdp.length} Б)`);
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
    send({ sdp: { type: 'offer', sdp: pc.localDescription.sdp } });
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
      onLog && onLog(`ответа от хоста нет ${answerTries * 8} с, отправляем предложение ещё раз`);
      send({ sdp: { type: 'offer', sdp: pc.localDescription.sdp } });
    } else {
      clearInterval(answerTimer);
      onLog && onLog('ответ от хоста так и не пришёл');
      onStatus && onStatus('Ответ от пользователя не приходит. Завершите сеанс и подключитесь снова; журнал: %APPDATA%\z-admin\zadmin.log');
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

  function end(reason) {
    if (ended) return;
    ended = true;
    clearTimeout(disconnectTimer);
    unsubs.splice(0).forEach((u) => u());
    micStream && micStream.getTracks().forEach((t) => t.stop());
    try { pc.close(); } catch { /* ignore */ }
    videoEl.srcObject = null;
    sysAudioEl.srcObject = null;
    voiceEl.srcObject = null;
    onEnded(reason);
  }

  return {
    end,
    sendControl,
    get files() { return files; },
    chatFiles,
    /** file manager allowed later in the session: open its channel now */
    ensureFiles() {
      if (!files) files = filesClient(pc.createDataChannel('files', { ordered: true }));
      return files;
    },
    stats,
    get hasMic() { return !!micStream; },
    /** voice chat / computer sound allowed later in the session: make room for them and renegotiate */
    async addMedia({ voice, system }) {
      let changed = false;
      if (system && !sysTx) { sysTx = pc.addTransceiver('audio', { direction: 'recvonly' }); changed = true; }
      if (voice && !voiceTx) { await addVoice(); changed = true; }
      if (changed && !ended) {
        await offer();
        onLog && onLog(`новое предложение для звука (${pc.localDescription.sdp.length} Б)`);
      }
      return { hasMic: !!micStream };
    },
    setMicMuted: (muted) => { micStream && micStream.getAudioTracks().forEach((t) => { t.enabled = !muted; }); },
    async changeCodec(codec) {
      setCodec(codec);
      await offer(); // renegotiate; the host answers again
    },
  };
}
