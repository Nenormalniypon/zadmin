import P from '../shared/protocol.js';
import { serveFiles } from './fmProtocol.js';
import { rtcConfig, steamAssist, watchPath } from './ice.js';
import { createMic } from './voice.js';
import { createClipSync } from './clipSync.js';
import { createChatFileLink } from './chatFileLink.js';

const INPUT_TYPES = new Set([P.DC_MOUSE_MOVE, P.DC_MOUSE_REL, P.DC_MOUSE_DOWN, P.DC_MOUSE_UP, P.DC_MOUSE_WHEEL, P.DC_KEY_DOWN, P.DC_KEY_UP, P.DC_RELEASE_ALL]);
const FPS = [15, 30, 60, 120];

async function captureVideo(sourceId, width, height) {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: sourceId,
        maxWidth: Math.max(640, width || 3840),
        maxHeight: Math.max(360, height || 2160),
        maxFrameRate: 120,
      },
    },
  });
}

/**
 * "Только игра": the monitor is captured and every frame is cropped to the game window
 * (VideoFrame visibleRect, no copy). getCrop() is read per frame, so the window may move.
 */
function croppedTrack(src, getCrop) {
  const proc = new MediaStreamTrackProcessor({ track: src });
  const gen = new MediaStreamTrackGenerator({ kind: 'video' });
  proc.readable.pipeThrough(new TransformStream({
    transform(frame, ctl) {
      const c = getCrop();
      const W = frame.codedWidth;
      const H = frame.codedHeight;
      if (!c || c.x + c.width > W || c.y + c.height > H) { ctl.enqueue(frame); return; }
      const out = new VideoFrame(frame, { visibleRect: c, displayWidth: c.width, displayHeight: c.height });
      frame.close();
      ctl.enqueue(out);
    },
  })).pipeTo(gen.writable).catch(() => {});
  gen.contentHint = src.contentHint;
  const stop = gen.stop.bind(gen);
  gen.stop = () => { stop(); src.stop(); };
  return gen;
}

// The computer sound WITHOUT Z Admin's own sound: otherwise the operator's voice, played here, went
// back to the operator inside the computer sound and they heard themselves (main/sysAudio.js, a small
// helper on Windows 10 2004+). The PCM it sends becomes a normal track through an AudioWorklet.
async function captureWithoutSelf(onLog) {
  const z = window.zadmin.host;
  if (!z.sysAudioStart) throw new Error('нет в этой сборке');
  let ctx = null;
  let unsub = null;
  let id = 0;
  try {
    ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    await ctx.audioWorklet.addModule(new URL('pcmWorklet.js', location.href).href);
    const node = new AudioWorkletNode(ctx, 'pcm-player', { numberOfInputs: 0, outputChannelCount: [2] });
    const dest = ctx.createMediaStreamDestination();
    dest.channelCount = 2;
    node.connect(dest);
    unsub = z.onSysAudio((data) => {
      const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
      const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
      node.port.postMessage(ab, [ab]);
    });
    const r = await z.sysAudioStart();
    if (!r || !r.ok) throw new Error((r && r.error) || 'не запустился');
    id = r.id;
    await ctx.resume();
    const track = dest.stream.getAudioTracks()[0];
    const stopTrack = track.stop.bind(track);
    track.stop = () => { stopTrack(); unsub(); z.sysAudioStop(id).catch(() => {}); ctx.close().catch(() => {}); };
    onLog('Звук компьютера: без звука самого Z Admin, оператор не слышит свой голос');
    return track;
  } catch (err) {
    if (unsub) unsub();
    if (id) z.sysAudioStop(id).catch(() => {});
    if (ctx) ctx.close().catch(() => {});
    throw err;
  }
}

async function captureSystemAudio(onLog = () => {}) {
  try {
    return await captureWithoutSelf(onLog);
  } catch (err) {
    onLog('Звук компьютера: обычный захват (' + err.message + '), голос оператора может вернуться к нему эхом');
  }
  // Chromium only gives desktop (loopback) audio together with a desktop video request.
  const s = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'desktop' } },
    video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 320, maxHeight: 180, maxFrameRate: 1 } },
  });
  s.getVideoTracks().forEach((t) => { t.stop(); s.removeTrack(t); });
  return s.getAudioTracks()[0] || null;
}

/**
 * HOST side WebRTC session - started after the host clicked "Разрешить".
 * Everything the operator asks for over the control channel is re-checked
 * against `granted` here AND in the main process. `granted` is updated in
 * place when the host adds rights later in the session.
 */
// gen / firstSignal: a new connection after the operator's internet dropped starts from its offer;
// onRestart(offer): the operator sent an offer of another connection, start a new one with it
export function startHostSession({ granted, voiceEl, voice = {}, gen = 0, firstSignal = null, onLog, onEnded, onRestart, onMicState, onChat, onPermRequest, onPeerInfo, onChatFile }) {
  let chatFiles = null; // files in the chat: the operator (0.5.6+) opens a 'chatfile' channel
  const z = window.zadmin.host;
  const pc = new RTCPeerConnection(rtcConfig());
  steamAssist(pc, 'host', (s) => onLog && onLog(s));
  watchPath(pc, (s) => onLog && onLog(s));
  const screenStream = new MediaStream();
  let mic = null; // voice.js: stays the same track when the microphone dies and comes back
  let micStream = null;
  let videoTrack = null;
  let sysAudioTrack = null;
  let videoSender = null;
  let audioSender = null;
  let videoPaused = false;
  let audioPaused = false;
  let encoder = { ...P.PRESETS.desktop };
  let control = null;
  let ended = false;
  let firstOffer = true;
  let offerBusy = null; // sdp of the offer being answered right now
  let disconnectTimer = null;
  let worked = gen > 0;      // the path worked once: a drop now waits for the operator to reconnect
  let peerResume = false;    // the operator's version reconnects by itself after a drop
  let micMuted = voice.micOff === true; // the user's own choice: a new session starts with it too
  let micGain = voice.mic === undefined ? 1 : voice.mic;
  let cropTimer = 0;   // "Только игра": follows the window
  let crop = null;
  let statsTimer = 0;
  const unsubs = [];

  const send = (data) => Promise.resolve(z.sendSignal(JSON.parse(JSON.stringify(data))))
    .then((r) => { if (r && r.ok === false) onLog('Сообщение оператору не отправилось'); return r; })
    .catch((err) => onLog('Сообщение оператору не отправилось: ' + err.message));

  pc.addEventListener('icecandidate', (e) => { if (e.candidate) send({ candidate: e.candidate.toJSON() }); });
  pc.addEventListener('connectionstatechange', () => {
    onLog(`WebRTC: ${pc.connectionState}`);
    clearTimeout(disconnectTimer);
    // the tunnel only carries the handshake; the picture needs a direct path (or TURN) between the two PCs
    if (pc.connectionState === 'connected') worked = true;
    if (worked && (pc.connectionState === 'failed' || pc.connectionState === 'disconnected')) {
      onLog('Связь с оператором пропала, ждём, пока он переподключится');
      return;
    }
    if (pc.connectionState === 'failed') end('Не удалось соединиться с оператором напрямую: сети обоих компьютеров это не пропускают. Поможет Radmin VPN или свой TURN-сервер (⚙ → Туннели)');
    if (pc.connectionState === 'closed') end();
    if (pc.connectionState === 'disconnected') disconnectTimer = setTimeout(() => end('Связь с оператором потеряна'), 8000);
  });
  pc.addEventListener('track', (e) => {
    if (e.track.kind === 'audio' && granted.voice_chat && voiceEl) voiceEl.srcObject = e.streams[0] || new MediaStream([e.track]);
  });

  pc.addEventListener('datachannel', (e) => {
    const ch = e.channel;
    if (ch.label === 'control') {
      control = ch;
      ch.onopen = onControlOpen;
      // an older operator closes it when it ends the session (it doesn't reconnect)
      ch.onclose = () => { if (!ended && !peerResume && pc.connectionState !== 'closed') end('Оператор отключился'); };
      if (ch.readyState === 'open') onControlOpen();
      ch.onmessage = (m) => {
        let msg;
        try { msg = JSON.parse(m.data); } catch { return; }
        if (msg && typeof msg.type === 'string') onControl(msg).catch((err) => onLog('Ошибка: ' + err.message));
      };
    } else if (ch.label === 'files' && granted.file_manager) {
      serveFiles(ch, onLog);
    } else if (ch.label === 'chatfile' && !chatFiles) {
      // nothing is written anywhere the user didn't choose: received files wait in a private temp folder
      chatFiles = createChatFileLink(ch, window.zadmin.chatfile, (ev) => onChatFile && onChatFile(ev));
    } else {
      ch.close();
    }
  });

  const ctl = (obj) => { if (control && control.readyState === 'open') control.send(JSON.stringify(obj)); };

  function onControlOpen() {
    sendHostInfo();
    startClipboard();
    clearInterval(statsTimer);
    statsTimer = setInterval(sendEncoderStats, 3000);
  }

  async function sendHostInfo() {
    try {
      const info = await z.info();
      ctl({ type: P.DC_HOST_INFO, ...info, granted });
      if (granted.view_screen) ctl({ type: P.DC_SCREENS, screens: await z.listScreens() });
    } catch { /* session ending */ }
  }

  // which encoder Chromium really picked (hardware or software)
  async function sendEncoderStats() {
    if (!videoSender) return;
    try {
      const r = await videoSender.getStats();
      r.forEach((s) => {
        if (s.type === 'outbound-rtp' && s.kind === 'video' && s.encoderImplementation) {
          ctl({ type: P.DC_HOST_STATS, encoder: String(s.encoderImplementation).slice(0, 80), hw: s.powerEfficientEncoder === true });
        }
      });
    } catch { /* ignore */ }
  }

  // ---- clipboard: text and images as they change, copied files are offered to the operator ----
  const clip = createClipSync({
    api: { clipState: z.clipState, clipWriteText: z.clipWriteText, clipWriteImage: z.clipWriteImage },
    send: (m) => { if (m.type !== P.DC_CLIP_FILES || granted.file_manager) ctl(m); },
    allowed: () => !!granted.clipboard,
    reportFiles: true,
  });
  async function startClipboard() {
    await clip.start();
    if (granted.clipboard && granted.file_manager) {
      try { ctl({ type: P.DC_CLIP_DIR, path: await z.clipDir() }); } catch { /* no rights */ }
    }
  }

  async function onControl(msg) {
    if (INPUT_TYPES.has(msg.type)) {
      if (granted.control_input) z.input(msg).catch(() => {});
      return;
    }
    switch (msg.type) {
      case P.DC_SCREENS_LIST:
        if (granted.view_screen) ctl({ type: P.DC_SCREENS, screens: await z.listScreens() });
        return;
      case P.DC_SELECT_SCREEN:
        if (granted.view_screen && typeof msg.id === 'string') await switchScreen(msg.id);
        return;
      case P.DC_VIDEO_PAUSE:
        if (!granted.view_screen || !videoSender) return;
        videoPaused = !!msg.value;
        await videoSender.replaceTrack(videoPaused ? null : videoTrack);
        onLog(videoPaused ? 'Оператор отключил себе изображение' : 'Оператор снова смотрит экран');
        return;
      case P.DC_AUDIO_PAUSE:
        if (!granted.system_audio || !audioSender) return;
        audioPaused = !!msg.value;
        await audioSender.replaceTrack(audioPaused ? null : sysAudioTrack);
        return;
      case P.DC_ENCODER:
        if (granted.view_screen) await applyEncoder(msg);
        return;
      case P.DC_CHAT:
        if (typeof msg.text === 'string') { z.activity(); onChat && onChat(msg.text.slice(0, 2000)); }
        return;
      case P.DC_CLIP:
      case P.DC_CLIP_IMG:
        if (granted.clipboard) await clip.receive(msg);
        return;
      case P.DC_CLIP_SET_FILES:
        if (granted.clipboard && granted.file_manager && Array.isArray(msg.names)) {
          const ok = await z.clipSetFiles(msg.names).catch(() => false);
          ctl({ type: P.DC_CLIP_SET_FILES_OK, ok: !!ok });
        }
        return;
      case P.DC_SYSINFO_REQ:
        if (granted.view_screen) { try { ctl({ type: P.DC_SYSINFO, info: await z.sysinfo() }); } catch (err) { ctl({ type: P.DC_NOTICE, text: 'Сведения о ПК: ' + err.message }); } }
        return;
      case P.DC_PROCS_REQ:
        if (granted.view_screen) { try { ctl({ type: P.DC_PROCS, list: await z.procs() }); } catch (err) { ctl({ type: P.DC_NOTICE, text: 'Список процессов: ' + err.message }); } }
        return;
      case P.DC_PROC_KILL:
        if (granted.control_input && Number.isInteger(msg.pid)) {
          try { await z.procKill(msg.pid); ctl({ type: P.DC_NOTICE, text: 'Процесс завершён' }); } catch (err) { ctl({ type: P.DC_NOTICE, text: String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); }
        }
        return;
      case P.DC_WINDOWS_LIST:
        if (granted.view_screen) { try { ctl({ type: P.DC_WINDOWS, windows: await z.listWindows() }); } catch { ctl({ type: P.DC_WINDOWS, windows: [] }); } }
        return;
      case P.DC_DRAW:
        if (granted.draw) z.draw(msg).catch(() => {});
        return;
      case P.DC_GHOST:
        if (granted.ghost) z.ghost(msg.hide === true ? { hide: true } : { x: msg.x, y: msg.y }).catch(() => {});
        return;
      case P.DC_SHOT:
        if (granted.screenshot) z.shot({ w: Number(msg.w) || 0, h: Number(msg.h) || 0 }).catch(() => {});
        return;
      case P.DC_POINT:
        if (granted.pointer && Number.isFinite(msg.x) && Number.isFinite(msg.y)) z.point({ x: msg.x, y: msg.y }).catch(() => {});
        return;
      case P.DC_DRAW_CLEAR:
        if (granted.draw) z.drawClear().catch(() => {});
        return;
      case P.DC_DRAW_ALLOW:
        if (granted.draw) z.drawAllow(msg.value === true).catch(() => {});
        return;
      case P.DC_PEER_INFO:
        peerResume = msg.resume === 1;
        if (typeof msg.version === 'string') onPeerInfo && onPeerInfo({ version: msg.version.slice(0, 20), build: typeof msg.build === 'string' ? msg.build.slice(0, 64) : '' });
        return;
      case P.DC_PERM_REQUEST:
        if (Array.isArray(msg.perms)) {
          const perms = msg.perms.filter((p) => P.LATER_PERMS.includes(p) && !granted[p]);
          if (perms.length) onPermRequest && onPermRequest(perms);
        }
        return;
    }
  }

  async function switchScreen(sourceId) {
    const target = await z.selectScreen(sourceId);
    const stream = await captureVideo(target.captureId || target.id, target.width, target.height);
    let track = stream.getVideoTracks()[0];
    clearInterval(cropTimer);
    crop = null;
    if (target.crop) {
      crop = target.crop;
      track.contentHint = 'motion';
      track = croppedTrack(track, () => crop);
      let monitorId = target.captureId;
      cropTimer = setInterval(async () => {
        const t = await z.windowTrack().catch(() => null);
        if (!t) return;
        if (t.gone) { clearInterval(cropTimer); ctl({ type: P.DC_NOTICE, text: 'Окно игры закрыто или свёрнуто, показываю весь монитор' }); switchScreen(monitorId); return; }
        if (t.moved) { clearInterval(cropTimer); switchScreen(sourceId); return; } // went to another monitor
        crop = t.crop;
        monitorId = t.monitorId;
      }, 500);
    }
    track.contentHint = encoder.prefer === 'detail' ? 'detail' : 'motion';
    const old = videoTrack;
    videoTrack = track;
    if (old) screenStream.removeTrack(old);
    screenStream.addTrack(track);
    if (videoSender) {
      await videoSender.replaceTrack(videoPaused ? null : track);
      await applyEncoder(encoder);
    }
    old && old.stop();
    z.drawClear().catch(() => {});
    ctl({ type: P.DC_DRAW_CLEAR });
    ctl({ type: P.DC_NOTICE, text: 'Монитор переключён', screenId: target.id });
  }

  async function applyEncoder(e) {
    const fps = FPS.includes(e.fps) ? e.fps : 30;
    const kbps = Math.min(40000, Math.max(300, Number(e.kbps) || 4000));
    const scale = Math.min(4, Math.max(1, Number(e.scale) || 1));
    const prefer = ['motion', 'balanced', 'detail'].includes(e.prefer) ? e.prefer : 'balanced';
    encoder = { fps, kbps, scale, prefer };
    // experimental high-quality computer sound: let the Opus encoder use up to that bitrate
    const akbps = Math.min(510, Math.max(0, Number(e.audioKbps) || 0));
    if (akbps && audioSender) {
      try {
        const ap = audioSender.getParameters();
        if (!ap.encodings || !ap.encodings.length) ap.encodings = [{}];
        ap.encodings[0].maxBitrate = akbps * 1000;
        await audioSender.setParameters(ap);
      } catch (err) { onLog('Звук: ' + err.message); }
    }
    if (videoTrack) videoTrack.contentHint = prefer === 'detail' ? 'detail' : 'motion';
    if (!videoSender) return;
    const params = videoSender.getParameters();
    if (!params.encodings || !params.encodings.length) params.encodings = [{}];
    params.encodings[0].maxBitrate = kbps * 1000;
    params.encodings[0].maxFramerate = fps;
    params.encodings[0].scaleResolutionDownBy = scale;
    params.degradationPreference = prefer === 'motion' ? 'maintain-framerate' : prefer === 'detail' ? 'maintain-resolution' : 'balanced';
    try { await videoSender.setParameters(params); } catch (err) { onLog('Кодировщик: ' + err.message); }
  }

  // Every capture step reports to the operator and has a time limit: a hung capture used to leave the
  // operator on "Устанавливаем прямое соединение…" forever with no clue why.
  const tell = (status) => send({ status });
  const limit = (what, p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what}: нет ответа ${ms / 1000} с`)), ms))]);

  async function setupMediaOnce() {
    if (granted.view_screen) {
      tell('Пользователь включает захват экрана…');
      let stream;
      try {
        const target = await limit('Выбор монитора', z.selectScreen(null), 10000);
        stream = await limit('Захват экрана', captureVideo(target.id, target.width, target.height), 15000);
      } catch (err) {
        onLog('Не удалось захватить экран: ' + err.message);
        send({ status: 'У пользователя не запустился захват экрана: ' + err.message, fatal: true });
        throw err;
      }
      videoTrack = stream.getVideoTracks()[0];
      screenStream.addTrack(videoTrack);
      videoSender = pc.addTrack(videoTrack, screenStream);
    }
    await addAudio();
  }

  // computer sound and the microphone: at the start, or later when the operator asked for them and the
  // host allowed it (then the operator sends a new offer with room for them, see the offer handler)
  const audioTried = { sys: false, mic: false }; // one try per grant: a codec change also renegotiates
  async function addAudio() {
    if (granted.system_audio && !sysAudioTrack && !audioTried.sys) {
      audioTried.sys = true;
      try {
        tell('Пользователь включает звук компьютера…');
        sysAudioTrack = await limit('Звук компьютера', captureSystemAudio(onLog), 10000);
        if (sysAudioTrack) {
          screenStream.addTrack(sysAudioTrack);
          audioSender = pc.addTrack(sysAudioTrack, screenStream);
        }
      } catch (err) {
        onLog('Звук компьютера недоступен: ' + err.message);
        send({ notice: 'Звук компьютера пользователя недоступен: ' + err.message });
      }
    }
    if (granted.voice_chat && !micStream && !audioTried.mic) {
      audioTried.mic = true;
      try {
        tell('Пользователь включает микрофон…');
        mic = createMic({ muted: micMuted, gain: micGain, onLog, onChange: (state) => onMicState && onMicState(state) });
        micStream = mic.stream;
        micStream.getTracks().forEach((t) => pc.addTrack(t, micStream));
        const opened = await limit('Микрофон', mic.open(), 10000);
        if (opened.fallback) send({ notice: 'Выбранный у пользователя микрофон не открылся, взяли микрофон Windows по умолчанию' });
        onLog('Микрофон: ' + opened.label);
      } catch (err) {
        onLog('Микрофон недоступен: ' + err.message);
        const why = err.name === 'NotFoundError' ? 'микрофон не найден' : err.name === 'NotAllowedError' ? 'Windows не дал доступ к микрофону (Параметры → Конфиденциальность → Микрофон)' : err.message;
        send({ notice: 'У пользователя не открылся микрофон: ' + why + '. Пусть выберет его в ⚙ → Звук' });
      }
    }
  }

  // Every new offer has its own number in the o= line. A repeated one may differ in the rest (the operator's
  // addresses found since then), so the texts can't be compared: two answers at once ended the session.
  const offerId = (sdp) => (/^o=.*$/m.exec(sdp || '') || [''])[0].trim();
  async function onSignal(data) {
    if (ended) return;
    // an offer of a new connection (the operator came back after a drop): this one is replaced
    if (data.sdp && data.sdp.type === 'offer' && (Number(data.gen) || 0) !== gen) {
      if (onRestart && Number(data.gen) > gen) onRestart(data);
      return;
    }
    try {
      if (data.sdp && data.sdp.type === 'offer' && typeof data.sdp.sdp === 'string') {
        if (offerBusy && offerBusy === offerId(data.sdp.sdp)) { onLog('Оператор повторил предложение, первое ещё обрабатывается'); return; }
        if (!firstOffer && pc.signalingState === 'stable' && pc.remoteDescription && offerId(pc.remoteDescription.sdp) === offerId(data.sdp.sdp) && pc.localDescription) {
          onLog('Оператор повторил предложение, отправляем ответ ещё раз');
          send({ sdp: { type: 'answer', sdp: pc.localDescription.sdp }, streams: { screen: screenStream.id, mic: micStream ? micStream.id : null } });
          return;
        }
        offerBusy = offerId(data.sdp.sdp);
        await pc.setRemoteDescription({ type: 'offer', sdp: data.sdp.sdp });
        if (firstOffer) { firstOffer = false; await setupMediaOnce(); tell('Пользователь готов, соединяемся…'); } else await addAudio();
        await pc.setLocalDescription(await pc.createAnswer());
        onLog(`Ответ оператору (${pc.localDescription.sdp.length} Б)`);
        console.log('[rtc] каналы пользователя:', pc.getTransceivers().map((t) => `${t.mid}:${t.receiver.track.kind}:${t.direction}:${t.sender.track ? t.sender.track.label.slice(0, 20) : '-'}`).join(' | '));
        offerBusy = null;
        send({
          sdp: { type: 'answer', sdp: pc.localDescription.sdp },
          streams: { screen: screenStream.id, mic: micStream ? micStream.id : null },
        });
        await applyEncoder(encoder);
      } else if (data.candidate) {
        await pc.addIceCandidate(data.candidate).catch(() => {});
      }
    } catch (err) {
      offerBusy = null;
      onLog('Ошибка WebRTC: ' + err.message);
      send({ status: 'У пользователя ошибка WebRTC: ' + err.message, fatal: true });
      end();
    }
  }
  unsubs.push(z.onSignal(onSignal));
  if (firstSignal) onSignal(firstSignal);
  unsubs.push(z.onEnded(() => end()));
  unsubs.push(z.onTakeover(() => ctl({ type: P.DC_TAKEOVER })));
  unsubs.push(z.onStroke((m) => ctl({ type: P.DC_DRAW, ...m })));
  unsubs.push(z.onStrokeClear(() => ctl({ type: P.DC_DRAW_CLEAR })));

  // quiet: replaced by a new connection, the session itself goes on
  function end(reason, quiet = false) {
    if (ended) return;
    ended = true;
    clearTimeout(disconnectTimer);
    clip.stop();
    clearInterval(cropTimer);
    clearInterval(statsTimer);
    unsubs.splice(0).forEach((u) => u());
    [videoTrack, sysAudioTrack].forEach((t) => t && t.stop());
    if (mic) mic.close();
    if (voiceEl) voiceEl.srcObject = null;
    try { pc.close(); } catch { /* ignore */ }
    if (!quiet) onEnded(reason);
  }

  return {
    end,
    dispose: () => end(null, true),
    get gen() { return gen; },
    sendControl: ctl,
    get chatFiles() { return chatFiles; },
    /** rights changed during the session */
    setGrant(g) {
      const hadClip = granted.clipboard;
      if (g.system_audio && !granted.system_audio) audioTried.sys = false;
      if (g.voice_chat && !granted.voice_chat) audioTried.mic = false;
      Object.assign(granted, g);
      ctl({ type: P.DC_GRANT, granted: { ...granted } });
      if (granted.clipboard && (!hadClip || granted.file_manager)) startClipboard();
    },
    setMicMuted: (muted) => { micMuted = !!muted; if (mic) mic.setMuted(micMuted); },
    setMicGain: (v) => { micGain = v; if (mic) mic.setGain(v); },
  };
}
