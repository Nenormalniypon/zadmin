import P from '../shared/protocol.js';
import { $, el, icon, toast, ask, fmtBytes, isOpen, showSas, sliderValue, setSlider, onSlider, segValue, setSeg, onSegChange } from './ui.js';
import { startOperatorSession, videoCodecs } from './webrtcOperator.js';
import { attachInput } from './inputCapture.js';
import { createFileManager, uploadDroppedFiles, uploadToHost, downloadFromHost } from './fileManagerUi.js';
import { createClipSync } from './clipSync.js';
import { createChat } from './chat.js';
import { createDrawLayer } from './draw.js';
import { sounds } from './sounds.js';
import { voiceOutput } from './voice.js';

export function initOperator({ showScreen }) {
  const z = window.zadmin.op;
  const fm = createFileManager();
  let session = null;
  let input = null;
  let connecting = false;
  let granted = null;
  let hostInfo = null;
  let myBuild = null; // { version, build } of this Z Admin, compared with the host's
  let hostId = '';
  let encoder = { ...P.PRESETS.desktop };
  let screens = [];
  let currentScreen = null;
  let prefs = { scale: 'fit', cursor: 'dot', fullscreen: false, pointerLock: false, sensitivity: 1, autoBar: false };
  let draw = null;
  // experimental switches (⚙ → Экспериментальное), read at every connect
  let lab = { opus: false, av1: false, game: false };
  window.zadmin.app.labGet().then((v) => { lab = v; }).catch(() => {});
  window.addEventListener('zadmin:lab', (e) => { lab = e.detail; renderMonitorMenu(); });
  let takeoverTimer = 0;
  let lastRequestAt = 0;
  let hostStats = null;
  let statsTimer = 0;
  let lastStats = null;

  // answers typed in the quick-reply window
  // Win, Alt+Tab and other system keys caught in the main process while the remote screen has the keyboard
  z.onSysKey((k) => { if (input && k && typeof k === 'object') input.systemKey(k.code, k.down === true); });
  z.onChatSend((text) => {
    if (!session || typeof text !== 'string') return;
    session.sendControl({ type: P.DC_CHAT, text });
    chat.add(text, true);
  });
  z.onOpenChat(() => chat.open());
  const chat = createChat({
    id: 'opChat',
    title: 'Чат с пользователем',
    onSend: (text) => {
      if (!session) return false;
      session.sendControl({ type: P.DC_CHAT, text });
      return true;
    },
    onUnread: (n) => {
      $('opChatBadge').textContent = n > 9 ? '9+' : String(n);
      $('opChatBadge').classList.toggle('hidden', !n);
    },
    // files in the chat
    onAttach: async () => {
      try { const meta = await z2.chatfile.pick(); if (meta) sendChatFile(meta); } catch (err) { toast('Файл не отправлен: ' + cleanErr(err)); }
    },
    onDropFiles: async (list) => {
      for (const f of list) {
        try {
          const p = z2.chatfile.pathForFile(f);
          if (!p) throw new Error('не получилось прочитать файл');
          sendChatFile(await z2.chatfile.addPath(p));
        } catch (err) { toast(`${f.name}: ${cleanErr(err)}`); }
      }
    },
    // Ctrl+V in the chat: files copied in Explorer have a path, a copied picture only has bytes
    onPasteFiles: async (list) => {
      for (const f of list) {
        try {
          const p = z2.chatfile.pathForFile(f);
          const meta = p ? await z2.chatfile.addPath(p) : await z2.chatfile.addData(f.name, new Uint8Array(await f.arrayBuffer()));
          sendChatFile(meta);
        } catch (err) { toast(`${f.name}: ${cleanErr(err)}`); }
      }
    },
    // «Скачать»: only now the other side starts sending
    onWantFile: (id) => {
      if (!session || !session.chatFiles || !session.chatFiles.want(id)) { toast('Сейчас не получится скачать файл'); return; }
      chat.fileUpdate(id, { state: 'receiving', pct: 0, error: '' });
    },
    onSaveFile: async (id) => {
      const m = chat.fileMeta(id);
      try { const saved = m && m.fileId && await z2.chatfile.save(m.fileId); if (saved) toast('Копия сохранена'); } catch (err) { toast('Не удалось сохранить: ' + cleanErr(err)); }
    },
    onRevealFile: (id) => { const m = chat.fileMeta(id); if (m && m.fileId) z2.chatfile.reveal(m.fileId).catch(() => {}); },
  });
  const z2 = window.zadmin;
  const cleanErr = (err) => String((err && err.message) || err || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  function sendChatFile(meta) {
    if (!session || !session.chatFiles || !session.chatFiles.ready) { toast('Пользователь сейчас не может принять файл'); return; }
    chat.file({ ...meta, mine: true, state: 'offered', pct: 0 });
    session.chatFiles.offer(meta); // goes over only when the user clicks «Скачать»
  }
  // transfer events from the 'chatfile' channel
  function onChatFile(ev) {
    switch (ev.type) {
      case 'ready': chat.setFiles(true); break;
      case 'closed': chat.setFiles(false, session ? 'У пользователя Z Admin старше 0.5.6: файлы в чате недоступны' : ''); break;
      case 'out-progress': chat.fileUpdate(ev.id, { state: 'sending', pct: ev.pct }); break;
      case 'out-sent': chat.fileUpdate(ev.id, { state: 'sent', pct: 100 }); break;
      case 'out-done': chat.fileUpdate(ev.id, { state: 'delivered' }); break;
      case 'out-failed': chat.fileUpdate(ev.id, { state: 'failed', error: ev.error }); break;
      case 'in-offer':
        chat.file({ id: ev.id, name: ev.name, size: ev.size, mine: false, state: 'offered' }, { count: true });
        sounds.event('message');
        if (!chat.isOpen) toast(`Пользователь прислал файл ${ev.name}. Скачать можно в чате`, { icon: 'attach_file' });
        break;
      case 'in-begin': chat.fileUpdate(ev.id, { state: 'receiving', pct: 0 }); break;
      case 'in-progress': chat.fileUpdate(ev.id, { state: 'receiving', pct: ev.pct }); break;
      case 'in-done': chat.fileUpdate(ev.id, { state: 'saved', pct: 100, fileId: ev.fileId, saved: ev.saved }); break;
      case 'in-failed': chat.fileUpdate(ev.id, { state: 'failed', error: ev.error }); break;
      default: break;
    }
  }
  chat.setFiles(false, 'Файлы можно отправить во время сеанса');

  const video = $('remoteVideo');
  let zoom = { k: 1, x: 0, y: 0 }; // picture zoom (only here)
  let revealPending = false;        // open up the first picture of a session
  let compact = false;              // small always-on-top window
  const stage = $('stage');
  const status = (text, error = false) => { $('opStatus').textContent = text || ''; $('opStatus').classList.toggle('error', !!error); };
  const busy = (on) => {
    connecting = on;
    $('opLoading').classList.toggle('hidden', !on);
    $('btnOpCancel').classList.toggle('hidden', !on);
    $('btnConnect').disabled = on;
  };

  // codec list for button 2
  $('encCodec').replaceChildren(el('m3e-option', { value: 'auto', selected: true, text: 'Авто' }),
    ...videoCodecs().map((c) => el('m3e-option', { value: c.mime, text: c.label })));

  // everything the operator tunes (screen, video quality, volumes) is saved as it changes
  // and comes back on the next session
  let savedEncoder = null;
  let volumes = { system: 1, voice: 1, mic: 1 };
  const voiceOut = voiceOutput($('remoteVoice'));
  window.zadmin.app.screenPrefsGet().then((p) => {
    if (!p) return;
    const { encoder: enc, volumes: vol, ...rest } = p;
    prefs = { ...prefs, ...rest };
    if (enc) {
      savedEncoder = enc;
      if (!$('opPreset').querySelector('m3e-option[value="last"]')) {
        $('opPreset').prepend(el('m3e-option', { value: 'last', text: 'Как в прошлый раз' }));
      }
      $('opPreset').value = 'last';
    }
    if (vol) volumes = { ...volumes, ...vol };
  });
  let saveTimer = 0;
  function savePrefs() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      window.zadmin.app.screenPrefsSet({ ...prefs, encoder, volumes }).catch(() => {});
    }, 300);
  }

  // ---------------- a link from the clipboard (the friend sent it, you copied it) ----------------
  let offered = null;   // the clipboard link we are showing
  let declined = '';    // "Не надо" for this one
  async function checkClipLink() {
    if (session || connecting || document.body.classList.contains('in-session')) return;
    let r = null;
    try { r = await window.zadmin.app.clipLink(); } catch { r = null; }
    const box = $('clipOffer');
    if (!r || r.link === declined || ($('opLink').value.trim() === r.link && (!r.password || $('opPassword').value.trim() === r.password))) {
      box.classList.add('hidden');
      offered = null;
      return;
    }
    offered = r;
    $('clipOfferTitle').textContent = r.password ? 'В буфере ссылка и пароль Z Admin' : 'В буфере ссылка Z Admin';
    $('clipOfferLink').textContent = r.link;
    box.classList.remove('hidden');
  }
  $('clipOfferUse').addEventListener('click', () => {
    if (!offered) return;
    $('opLink').value = offered.link;
    if (offered.password) $('opPassword').value = offered.password;
    $('clipOffer').classList.add('hidden');
    toast(offered.password ? 'Ссылка и пароль вставлены, можно подключаться' : 'Ссылка вставлена, осталось ввести пароль', { icon: 'content_paste_go', kind: 'ok' });
    (offered.password ? $('btnConnect') : $('opPassword')).focus();
  });
  $('clipOfferNo').addEventListener('click', () => { declined = offered ? offered.link : ''; $('clipOffer').classList.add('hidden'); });
  window.addEventListener('focus', checkClipLink);
  setTimeout(checkClipLink, 800);
  setInterval(() => { if (document.hasFocus()) checkClipLink(); }, 2500);

  // ⚙ → Общее → "Проверять код сверки": the code opens by itself, "Не совпадает" ends the session
  async function autoSas() {
    if (!(await window.zadmin.app.autoSasGet().catch(() => false))) return;
    const list = await z.sas().catch(() => []);
    if (!session || !list.length) return;
    if (input) input.releaseAll();
    const r = await showSas(list, { confirm: true });
    console.log('[operator] код сверки:', r === 'match' ? 'совпадает' : r === 'mismatch' ? 'НЕ совпадает' : 'окно закрыто');
    if (r === 'mismatch' && session) closeSession('Код сверки не совпал, сеанс завершён. Возможно, между вами кто-то есть');
    else if (session) video.focus();
  }
  z.onNotice((text) => { if (typeof text === 'string') toast(text.slice(0, 200), { icon: 'enhanced_encryption', kind: 'ok' }); });

  // ---------------- connect ----------------
  $('btnConnect').addEventListener('click', async () => {
    if (connecting || session) return;
    const link = $('opLink').value.trim();
    const password = $('opPassword').value.trim();
    if (!link || !password) return status('Вставьте ссылку и пароль, которые прислал пользователь.', true);
    const presetKey = $('opPreset').value || 'desktop';
    encoder = presetKey === 'last' && savedEncoder ? { ...savedEncoder } : { ...(P.PRESETS[presetKey] || P.PRESETS.desktop) };
    if (lab.av1 && videoCodecs().some((c) => c.mime === 'video/AV1')) encoder.codec = 'video/AV1';
    encoder.audioKbps = lab.opus ? 256 : 0;
    busy(true);
    status('Подключение через туннель…');
    const r = await z.connect({ link, password, viewOnly: $('opViewOnly').checked });
    if (!r.ok) { busy(false); return status(r.error, true); }
    hostId = r.hostId;
    status(`ID ${r.hostId} проверен. Ждём, пока пользователь разрешит подключение…`);
  });
  $('btnOpCancel').addEventListener('click', () => { z.cancel(); busy(false); status('Отменено'); });

  $('opPassword').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btnConnect').click(); });

  z.onEnded((reason) => {
    busy(false);
    if (session) session.end(reason);
    else if (inSession) closeSession(reason); // ended while the connection was being made anew
    else if (reason) status(reason, true);
  });

  // ---------------- the internet dropped in the middle of the session ----------------
  // The window stays as it is. The main process brings the signaling back (the host waits up to
  // 10 minutes), then a new WebRTC connection is made with the same rights.
  let inSession = false;
  let rtcGen = 0;          // number of the current WebRTC connection in this session
  let sigUp = true;        // signaling connection to the host is up
  let lostAt = 0;          // when the picture went away (0: all fine)
  let rebuildTimer = 0;
  let rebuilding = false;
  const LOST_MAX_MS = 10 * 60 * 1000;
  function lostText(extra) {
    $('stageOverlay').classList.remove('hidden');
    $('stageOverlayText').textContent = 'Нет связи, переподключаемся…' + (extra ? ` ${extra}` : '');
  }
  function onRtcLost() {
    if (!inSession) return;
    if (!lostAt) { lostAt = Date.now(); sounds.event('ended'); if (input) input.releaseAll && input.releaseAll(); }
    lostText();
    if (sigUp) scheduleRebuild(1000); // only the picture's path died: a new one through the same signaling
  }
  function scheduleRebuild(ms) {
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuild, ms);
  }
  async function rebuild() {
    if (!inSession || rebuilding || !sigUp) return;
    if (lostAt && Date.now() - lostAt > LOST_MAX_MS) return closeSession('Связь с пользователем не вернулась за 10 минут');
    rebuilding = true;
    const old = session;
    session = null;
    if (old) old.dispose();
    rtcGen += 1;
    hostClipDir = null;
    fm.reset();
    $('tb4').selected = false;
    $('tb5').selected = false;
    console.log('[operator] новое соединение WebRTC №', rtcGen);
    try {
      session = await startRtc(rtcGen);
    } catch (err) {
      console.log('[operator] новое соединение не создалось:', err.message);
      session = null;
    }
    rebuilding = false;
    if (!inSession) { if (session) session.dispose(); session = null; return; }
    if (!session) return scheduleRebuild(3000);
    $('tbMic').disabled = !session.hasMic;
  }
  z.onLink((st) => {
    if (!inSession || !st) return;
    if (st.up) {
      sigUp = true;
      if (st.granted && typeof st.granted === 'object') granted = st.granted;
      console.log('[operator] связь с пользователем восстановлена');
      if (session && session.connected) { lostAt = 0; toast('Связь восстановлена', { icon: 'wifi', kind: 'ok' }); return; }
      lostText('Связь есть, соединяемся…');
      scheduleRebuild(0);
      return;
    }
    sigUp = false;
    clearTimeout(rebuildTimer);
    if (session && session.connected) return; // the picture still goes: only the tunnel dropped
    if (!lostAt) { lostAt = Date.now(); sounds.event('ended'); if (input && input.releaseAll) input.releaseAll(); }
    lostText(st.tries ? `Попытка ${st.tries}` : '');
  });

  z.onPermission(async (g) => {
    busy(false);
    status('');
    granted = g;
    openSession();
  });

  // ---------------- session view ----------------
  async function openSession() {
    showScreen('session');
    $('stageOverlay').classList.remove('hidden');
    $('stageOverlayText').textContent = 'Устанавливаем прямое соединение…';
    $('tbInfo').textContent = `ID ${hostId}`;
    $('tbPing').textContent = '';
    permButtons();
    $('tb4').selected = false;
    $('tb5').selected = false;
    $('tbGame').selected = !!prefs.pointerLock;
    // volumes from the last session
    setSlider('volSystem', Math.round(volumes.system * 100));
    setSlider('volVoice', Math.round(volumes.voice * 100));
    setSlider('volMic', Math.round(volumes.mic * 100));
    $('remoteSystemAudio').volume = volumes.system;
    voiceOut.volume = volumes.voice;
    $('tbMouse').selected = true;
    $('tbDraw').selected = false;
    $('tbDrawHost').selected = false;
    $('tbPoint').selected = false;
    $('tbGhost').selected = false;
    stage.classList.remove('ghosting');
    $('tbZoom').selected = false;
    stage.classList.remove('pointing', 'zooming');
    resetZoom();
    revealPending = true;
    refreshRequestButton();
    chat.setSubtitle(`ID ${hostId}`);
    $('volPop').classList.add('hidden');
    $('tbMic').classList.add('hidden');
    $('tbPeerMic').classList.toggle('hidden', !granted.voice_chat);
    $('tbPeerMic').selected = false;
    voiceOut.muted = false;
    $('tbMic').selected = false;
    applyPrefs();

    let selfInfo = null;
    try { const i = await window.zadmin.app.info(); selfInfo = { version: i.version, build: i.build }; } catch { /* sent without it */ }
    myBuild = selfInfo;
    inSession = true;
    rtcGen = 0;
    sigUp = true;
    lostAt = 0;
    try {
      session = await startRtc(0);
    } catch (err) {
      return closeSession('Ошибка: ' + err.message);
    }
    $('tbMic').classList.toggle('hidden', !granted.voice_chat);
    $('tbMic').disabled = !session.hasMic;
    if (granted.voice_chat && !session.micLive) toast('Микрофон не найден');
    attachInputIfAllowed();
    draw = createDrawLayer({
      stageEl: stage, videoEl: video, send: (m) => session && session.sendControl(m),
      onClose: () => { $('tbDraw').selected = false; draw.setPen(false); video.focus(); },
      onNotice: (text) => toast(text),
    });
    startClipboard();
    statsTimer = setInterval(updateStats, 1000);
    if (prefs.fullscreen) enterFullscreen();
  }

  // one WebRTC connection of the session (gen 0 at the start, a new one after each drop)
  function startRtc(gen) {
    return startOperatorSession({
      granted,
      encoder,
      selfInfo: myBuild,
      gen,
      videoEl: video,
      sysAudioEl: $('remoteSystemAudio'),
      voiceEl: voiceOut,
      voice: { micOff: $('tbMic').selected === true, mic: volumes.mic },
      onMicState: (state) => (state === 'back'
        ? toast('Микрофон снова работает', { icon: 'mic', kind: 'ok' })
        : toast('Микрофон отключился, ждём его', { icon: 'mic_off', kind: 'warn', duration: 8000 })),
      onLog: (l) => console.log('[operator]', l),
      onConnected: () => {
        $('stageOverlay').classList.add('hidden');
        video.focus();
        if (gen === 0) { sounds.event('connected'); autoSas(); return; }
        if (lostAt) { lostAt = 0; sounds.event('connected'); toast('Связь восстановлена', { icon: 'wifi', kind: 'ok' }); }
      },
      onLost: () => onRtcLost(),
      onControl,
      onEnded: (reason) => closeSession(reason),
      onStatus: (text) => { if (!lostAt) $('stageOverlayText').textContent = text; },
      onNotice: (text) => toast(text),
      onChatFile: (ev) => onChatFile(ev),
    });
  }

  function attachInputIfAllowed() {
    if (input || !granted || !granted.control_input) return;
    input = attachInput({
      videoEl: video,
      stageEl: stage,
      send: (msg) => session && session.sendControl(msg),
      isBlocked: () => fm.visible || (draw && draw.pen) || [...document.querySelectorAll('m3e-dialog')].some(isOpen),
      gameMode: () => $('tbGame').selected && $('tbMouse').selected,
      mouseEnabled: () => $('tbMouse').selected && !$('tbPoint').selected && !$('tbZoom').selected && !$('tbGhost').selected,
      enterFullscreen: () => enterFullscreen(),
      sensitivity: () => prefs.sensitivity || 1,
      onLockFailed: () => toast('Мышь не захватилась. Щёлкните по экрану ещё раз'),
      systemKeys: () => kbLocked && !!document.fullscreenElement,
      beforePaste,
      onKeyboardCapture: (on) => { z.kbCapture(on).catch(() => {}); },
    });
  }

  // ---- clipboard: send my changes, apply theirs (only what changes during the session) ----
  // ---- clipboard: text/images both ways; files on Ctrl+V (to the host) or "Забрать" (from the host) ----
  let hostClipDir = null;
  let localFiles = null;      // { files, seq } copied on this PC
  let uploadedFor = null;     // seq of localFiles already sitting in the host's clipboard folder
  let setFilesWaiter = null;
  const clip = createClipSync({
    api: { clipState: z.clipState, clipWriteText: z.clipWriteText, clipWriteImage: z.clipWriteImage },
    send: (m) => session && session.sendControl(m),
    allowed: () => !!(session && granted && granted.clipboard),
    onLocalFiles: (files, seq) => { localFiles = { files, seq }; },
  });
  async function startClipboard() {
    if (granted && granted.clipboard) await clip.start();
  }
  const MAX_CLIP_BYTES = 500 * 1024 * 1024;
  // called by inputCapture when Ctrl+V goes to the remote PC: files copied here go there first
  function beforePaste() {
    if (!localFiles || !session || !granted || !granted.clipboard || !granted.file_manager || !hostClipDir) return null;
    const { files, seq } = localFiles;
    if (uploadedFor === seq) return null;
    const bytes = files.reduce((a, f) => a + (f.size || 0), 0);
    if (bytes > MAX_CLIP_BYTES) { toast('Скопировано больше 500 МБ: отправьте через менеджер файлов'); return null; }
    return (async () => {
      $('uploadCard').classList.remove('hidden');
      $('uploadBar').value = 0;
      $('uploadName').textContent = 'Файлы из буфера: ждём подтверждения пользователя…';
      try {
        const names = await uploadToHost(session.ensureFiles(), files, hostClipDir, (p, name) => {
          $('uploadBar').value = Math.round(p * 100);
          if (name) $('uploadName').textContent = 'Файлы из буфера: ' + name;
        });
        const ok = await new Promise((resolve) => {
          setFilesWaiter = resolve;
          session.sendControl({ type: P.DC_CLIP_SET_FILES, names });
          setTimeout(() => resolve(false), 5000);
        });
        setFilesWaiter = null;
        if (!ok) throw new Error('файлы не попали в буфер пользователя');
        uploadedFor = seq;
        return true;
      } catch (err) {
        toast('Не получилось вставить файлы: ' + String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
        return false;
      } finally {
        setTimeout(() => $('uploadCard').classList.add('hidden'), 500);
      }
    })();
  }
  // the host copied files: bring them into this PC's clipboard if the operator wants
  let offeringFiles = false;
  async function offerHostFiles(items) {
    if (offeringFiles || !granted || !granted.file_manager) return;
    const list = items.filter((x) => x && typeof x.path === 'string' && typeof x.name === 'string').slice(0, 200);
    if (!list.length) return;
    const bytes = list.reduce((a, f) => a + (Number(f.size) || 0), 0);
    offeringFiles = true;
    try {
      const yes = await ask({ title: 'Пользователь скопировал файлы', text: `${list.length === 1 ? list[0].name : P.plural(list.length, 'объект', 'объекта', 'объектов')}${bytes ? ', ' + fmtBytes(bytes) : ''}. Забрать их в ваш буфер обмена? Потом вставьте у себя, где нужно.`, ok: 'Забрать' });
      if (!yes || !session) return;
      if (bytes > MAX_CLIP_BYTES) return toast('Больше 500 МБ: скачайте через менеджер файлов');
      const dir = await z.clipDir();
      $('uploadCard').classList.remove('hidden');
      $('uploadBar').value = 0;
      $('uploadName').textContent = 'Из буфера пользователя: ждём подтверждения…';
      const names = await downloadFromHost(session.ensureFiles(), list.map((x) => ({ path: x.path, name: x.name, isDir: !!x.isDir, size: Number(x.size) || 0 })), dir, (p, name) => {
        $('uploadBar').value = Math.round(p * 100);
        if (name) $('uploadName').textContent = 'Из буфера пользователя: ' + name;
      });
      const seq = await z.clipWriteFiles(names);
      clip.markOwn(seq); // don't offer them straight back
      toast('Файлы в вашем буфере обмена: вставьте их Ctrl+V');
    } catch (err) {
      toast('Не получилось забрать файлы: ' + String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      offeringFiles = false;
      setTimeout(() => $('uploadCard').classList.add('hidden'), 500);
    }
  }

  // toolbar buttons follow the rights
  function permButtons() {
    const g = granted || {};
    $('tb3').disabled = !g.file_manager;
    $('tb4').disabled = !g.system_audio;
    $('tb5').disabled = !g.view_screen;
    $('tbMonList').disabled = !g.view_screen;
    renderNextMonitor();
    $('tbGame').disabled = !g.control_input;
    $('tbMouse').disabled = !g.control_input;
    $('tbDraw').disabled = !g.draw;
    $('tbDrawHost').disabled = !g.draw;
    $('tbDrawClear').disabled = !g.draw;
    $('tbPoint').disabled = !g.pointer;
    $('tbGhost').disabled = !g.ghost;
    $('tbZoom').disabled = !g.view_screen;
    $('tbShot').disabled = !g.screenshot;
  }

  // what may be asked for later depends on the host's version (older ones ignore the new rights)
  const newerThan052 = (v) => { const [a, b, c] = String(v || '').split(/[.-]/).map((x) => parseInt(x, 10) || 0); return a > 0 || b > 5 || (b === 5 && c >= 3); };
  const laterPerms = () => (hostInfo && newerThan052(hostInfo.version) ? P.LATER_PERMS : P.LATER_PERMS_OLD);
  function refreshRequestButton() {
    const missing = granted ? laterPerms().filter((p) => !granted[p]) : [];
    $('tbRequest').classList.toggle('hidden', !missing.length);
  }

  // the host changed our rights during the session
  async function applyGrant(g) {
    const next = P.normalizeGrant(g);
    const before = granted || {};
    granted = next;
    z.updateGrant(next);
    permButtons();
    if (granted.control_input && !before.control_input) attachInputIfAllowed();
    if (granted.file_manager && !before.file_manager && session) session.ensureFiles();
    if (granted.clipboard && !before.clipboard) startClipboard();
    refreshRequestButton();
    const added = P.PERMS.filter((k) => granted[k] && !before[k]).map((k) => P.PERM_LABELS[k]);
    if (added.length) toast('Пользователь разрешил: ' + added.join(', '));
    // voice chat / computer sound: new audio channels, the session renegotiates
    const voice = granted.voice_chat && !before.voice_chat;
    const system = granted.system_audio && !before.system_audio;
    if ((voice || system) && session) {
      try {
        const r = await session.addMedia({ voice, system });
        if (voice) {
          $('tbPeerMic').classList.remove('hidden');
          $('tbMic').classList.remove('hidden');
          $('tbMic').disabled = !r.hasMic;
          if (!r.micLive) toast('Микрофон не найден');
        }
      } catch (err) {
        toast('Не получилось включить звук: ' + err.message);
      }
    }
  }

  function closeSession(reason) {
    if (session || inSession) sounds.event('ended');
    inSession = false;
    clearTimeout(rebuildTimer);
    lostAt = 0;
    clearInterval(statsTimer);
    clip.stop();
    hostClipDir = null;
    localFiles = null;
    uploadedFor = null;
    stopProcs();
    clearTimeout(takeoverTimer);
    $('takeoverChip').classList.add('hidden');
    $('uploadCard').classList.add('hidden');
    $('volPop').classList.add('hidden');
    $('reqPermsDialog').hide();
    if (draw) { draw.destroy(); draw = null; }
    $('tbPoint').selected = false;
    $('tbGhost').selected = false;
    stage.classList.remove('ghosting');
    $('tbZoom').selected = false;
    stage.classList.remove('pointing', 'zooming');
    resetZoom();
    setCompact(false);
    chat.reset();
    hostStats = null;
    if (input) { input.detach(); input = null; }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    const s = session;
    session = null;
    granted = null;
    hostInfo = null;
    screens = [];
    currentScreen = null; // the next user has other monitors
    fm.reset();
    ['settingsDialog', 'encoderDialog'].forEach((d) => $(d).hide());
    z.disconnect(typeof reason === 'string' ? reason : '');
    showScreen('home');
    status(reason || 'Сеанс завершён');
    if (s) s.end();
  }

  function onControl(msg) {
    if (msg.type === P.DC_HOST_INFO) {
      hostInfo = {
        os: String(msg.os || '').slice(0, 120),
        computerName: String(msg.computerName || '').slice(0, 64),
        version: String(msg.version || '').slice(0, 20),
      };
      $('tbInfo').textContent = `${hostInfo.computerName} · ID ${hostId}`;
      refreshRequestButton();
      const warn = P.peerMismatch(myBuild, { version: msg.version, build: msg.build }, 'пользователя');
      if (warn) { console.log('[operator] ' + warn); toast(warn, { icon: 'warning', kind: 'warn', duration: 15000 }); }
    } else if (msg.type === P.DC_SCREENS && Array.isArray(msg.screens)) {
      screens = msg.screens.slice(0, 16).map((s) => ({ id: String(s.id), name: String(s.name || '').slice(0, 60), primary: !!s.primary, width: Number(s.width) || 0, height: Number(s.height) || 0 }));
      if (!currentScreen) currentScreen = (screens.find((s) => s.primary) || screens[0] || {}).id;
      renderMonitorMenu();
      if (video.onresize) video.onresize(); // fixed scale follows the real screen size
    } else if (msg.type === P.DC_CHAT && typeof msg.text === 'string') {
      chat.receive(msg.text.slice(0, 2000));
      sounds.event('message');
      if (!document.hasFocus()) z.quickReply(msg.text.slice(0, 2000)); // answer from the corner window
      if (!chat.isOpen) toast('Новое сообщение в чате');
    } else if ((msg.type === P.DC_CLIP || msg.type === P.DC_CLIP_IMG) && granted && granted.clipboard) {
      clip.receive(msg);
    } else if (msg.type === P.DC_CLIP_DIR && typeof msg.path === 'string') {
      hostClipDir = msg.path.slice(0, 400);
    } else if (msg.type === P.DC_CLIP_SET_FILES_OK) {
      if (setFilesWaiter) setFilesWaiter(msg.ok === true);
    } else if (msg.type === P.DC_CLIP_FILES && Array.isArray(msg.items) && granted && granted.clipboard) {
      offerHostFiles(msg.items);
    } else if (msg.type === P.DC_SYSINFO && msg.info && typeof msg.info === 'object') {
      renderSysInfo(msg.info);
    } else if (msg.type === P.DC_PROCS && Array.isArray(msg.list)) {
      renderProcs(msg.list);
    } else if (msg.type === P.DC_WINDOWS && Array.isArray(msg.windows)) {
      renderWindows(msg.windows);
    } else if (msg.type === P.DC_DRAW) {
      if (draw) draw.receive(msg);
    } else if (msg.type === P.DC_DRAW_CLEAR) {
      if (draw) draw.clear();
    } else if (msg.type === P.DC_GRANT && msg.granted && typeof msg.granted === 'object') {
      applyGrant(msg.granted);
    } else if (msg.type === P.DC_HOST_STATS) {
      hostStats = { encoder: String(msg.encoder || '').slice(0, 80), hw: msg.hw === true };
    } else if (msg.type === P.DC_TAKEOVER) {
      $('takeoverChip').classList.remove('hidden');
      clearTimeout(takeoverTimer);
      takeoverTimer = setTimeout(() => $('takeoverChip').classList.add('hidden'), 2000);
    } else if (msg.type === P.DC_NOTICE && typeof msg.text === 'string') {
      if (typeof msg.screenId === 'string') { currentScreen = msg.screenId; renderMonitorMenu(); if (video.onresize) video.onresize(); }
      toast(msg.text.slice(0, 200));
    }
  }

  $('tbEnd').addEventListener('click', () => closeSession('Вы завершили сеанс'));

  // Shift+Esc leaves game mode (mouse capture) and fullscreen. Plain Esc goes to the remote PC.
  window.addEventListener('keydown', (e) => {
    if (!session || e.code !== 'Escape' || !e.shiftKey) return;
    if (!document.pointerLockElement && !document.fullscreenElement) {
      // in a window: give the keyboard back to this PC (Win, Alt+Tab work here again)
      if (document.activeElement === video) { e.preventDefault(); e.stopPropagation(); if (input) input.releaseAll(); video.blur(); }
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (input) input.releaseAll(); // Shift was already pressed on the remote PC, let it go
    if (document.pointerLockElement) document.exitPointerLock();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  }, true);

  // not enough room: Chat and End lose their labels (icons only)
  const bar = $('sessionToolbar');
  function fitToolbar() {
    if (bar.offsetParent === null) return;
    bar.classList.remove('tb-tight');
    const edge = bar.getBoundingClientRect().right - parseFloat(getComputedStyle(bar).paddingRight);
    if ($('tbEnd').getBoundingClientRect().right > edge + 1) bar.classList.add('tb-tight');
  }
  const fitRo = new ResizeObserver(() => requestAnimationFrame(fitToolbar));
  fitRo.observe(bar);
  for (const it of bar.querySelectorAll('.tb-items')) fitRo.observe(it);
  // buttons appear later (microphone, voice): check again when anything in the bar changes
  let fitRaf = 0;
  new MutationObserver((recs) => { if (recs.every((r) => r.target === bar)) return; cancelAnimationFrame(fitRaf); fitRaf = requestAnimationFrame(fitToolbar); }).observe(bar, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });

  // ---- toolbar groups fold to the left (the arrow on their right), remembered on this PC ----
  let folded = {};
  try { folded = JSON.parse(localStorage.getItem('zadmin.tbFolded') || '{}') || {}; } catch { folded = {}; }
  for (const g of document.querySelectorAll('#sessionToolbar .tb-group')) {
    const items = g.querySelector('.tb-items');
    const btn = g.querySelector('.tb-fold');
    const label = (btn.title || '').replace(/^Свернуть: /, '');
    const show = (on, animate) => {
      if (on && animate) { items.style.maxWidth = `${items.scrollWidth}px`; void items.offsetWidth; }
      g.classList.toggle('folded', on);
      btn.title = `${on ? 'Развернуть' : 'Свернуть'}: ${label}`;
      btn.setAttribute('aria-expanded', String(!on));
      if (!animate) { items.style.maxWidth = on ? '0px' : ''; return; }
      if (on) {
        items.style.maxWidth = '0px';
      } else {
        items.style.maxWidth = `${items.scrollWidth}px`;
        const done = (e) => { if (e.propertyName !== 'max-width') return; items.removeEventListener('transitionend', done); if (!g.classList.contains('folded')) items.style.maxWidth = ''; };
        items.addEventListener('transitionend', done);
      }
    };
    show(!!folded[g.dataset.g], false);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const on = !g.classList.contains('folded');
      show(on, true);
      folded[g.dataset.g] = on;
      try { localStorage.setItem('zadmin.tbFolded', JSON.stringify(folded)); } catch { /* ignore */ }
    });
  }

  // after pressing a toolbar button give the keyboard back to the remote screen,
  // otherwise W/A/S/D would go to the button instead of the remote PC
  $('sessionToolbar').addEventListener('click', () => {
    setTimeout(() => {
      if (!session || fm.visible || [...document.querySelectorAll('m3e-dialog')].some(isOpen)) return;
      if (document.querySelector('m3e-menu[open], m3e-menu:popover-open')) return;
      video.focus();
    }, 0);
  });

  // ---------------- 1 · settings ----------------
  const maxVideo = { w: 0, h: 0 }; // biggest frame seen, if the screen list hasn't come yet
  const scalePercent = (v) => Math.max(1, Math.min(100, Math.round(Number(v)) || 100)); // old saves had 125/150
  const scaleValue = () => ($('setScaleAuto').checked ? 'fit' : String(sliderValue('setScaleSlider')));
  function showScale(v) {
    $('setScaleAuto').checked = v === 'fit' || v == null;
    $('setScaleSlider').querySelector('m3e-slider-thumb').value = v === 'fit' || v == null ? 100 : scalePercent(v);
    scaleText();
  }
  function scaleText() {
    $('setScaleText').textContent = `${sliderValue('setScaleSlider')} %`;
    $('setScaleRow').classList.toggle('disabled', $('setScaleAuto').checked);
    $('setScaleSlider').disabled = $('setScaleAuto').checked;
  }
  $('setScaleAuto').addEventListener('change', () => setTimeout(scaleText, 0));
  $('setScaleSlider').addEventListener('input', scaleText);
  $('setScaleSlider').addEventListener('change', () => setTimeout(scaleText, 0));
  function applyPrefs() {
    stage.classList.toggle('fit', prefs.scale === 'fit');
    stage.classList.remove('cursor-dot', 'cursor-none');
    if (prefs.cursor === 'dot') stage.classList.add('cursor-dot');
    if (prefs.cursor === 'none') stage.classList.add('cursor-none');
    // A fixed scale is a share of the host's REAL screen size. It used to follow video.videoWidth,
    // and WebRTC lowers the resolution by itself when the network or CPU can't keep up (often in
    // games), so the picture kept shrinking and growing on its own.
    const sizeVideo = () => {
      if (prefs.scale === 'fit') { video.style.width = ''; video.style.height = ''; return; }
      const k = scalePercent(prefs.scale) / 100;
      const scr = screens.find((x) => x.id === currentScreen);
      if (video.videoWidth) { maxVideo.w = Math.max(maxVideo.w, video.videoWidth); maxVideo.h = Math.max(maxVideo.h, video.videoHeight); }
      const w = scr && scr.width ? scr.width : maxVideo.w;
      const h = scr && scr.height ? scr.height : maxVideo.h;
      video.style.width = w ? `${Math.round(w * k)}px` : '';
      video.style.height = h ? `${Math.round(h * k)}px` : '';
    };
    video.onresize = sizeVideo;
    sizeVideo();
  }

  function fillSettings() {
    $('setRights').replaceChildren(...P.PERMS.map((k) => el('label', { class: 'check' }, [el('m3e-checkbox', { checked: !!(granted && granted[k]), disabled: true }), P.PERM_LABELS[k]])));
    showScale(prefs.scale);
    $('setCursor').value = prefs.cursor;
    $('setFullscreen').checked = !!document.fullscreenElement;
    $('setPointerLock').checked = $('tbGame').selected;
    $('setAutoBar').checked = !!prefs.autoBar;
    $('setSens').querySelector('m3e-slider-thumb').value = Math.round((prefs.sensitivity || 1) * 100);
    sensText();
    renderInfo();
  }

  function renderInfo() {
    const s = lastStats || {};
    const rows = [
      ['Удалённый ID', hostId],
      ['Версия Z Admin', hostInfo ? hostInfo.version : '…'],
      ['ОС', hostInfo ? hostInfo.os : '…'],
      ['Имя компьютера', hostInfo ? hostInfo.computerName : '…'],
      ['Размер рабочего стола', (() => { const c = screens.find((x) => x.id === currentScreen); return c ? `${c.width} × ${c.height}` : '…'; })()],
      ['Поток', s.width ? `${s.width} × ${s.height} · ${Math.round(s.fps || 0)} FPS · ${s.codec || ''}` : '…'],
      ['Кодировщик у пользователя', hostStats ? `${hostStats.encoder}${hostStats.hw ? ' (видеокарта)' : ' (процессор)'}` : '…'],
      ['Декодер у вас', s.decoder ? `${s.decoder}${s.decoderHw ? ' (видеокарта)' : ''}` : '…'],
      ['Транспорт', s.transport || '…'],
      ['Задержка (RTT)', s.rtt != null ? `${s.rtt} мс` : '…'],
      ['Трафик', s.bytesReceived != null ? `${fmtBytes(s.bytesReceived)} / ${fmtBytes(s.bytesSent)}` : '…'],
    ];
    $('setInfo').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: String(v) })]));
  }

  async function updateStats() {
    if (!session) return;
    try { lastStats = await session.stats(); } catch { return; }
    const s = lastStats;
    const name = hostInfo ? hostInfo.computerName + ' · ' : '';
    $('tbInfo').textContent = `${name}ID ${hostId}${s.fps != null && granted && granted.view_screen ? ` · ${Math.round(s.fps)} FPS` : ''}`;
    // the ping has its own label that never gets cut off (it used to end the long line above: "38 …")
    $('tbPing').textContent = s.rtt != null ? `${s.rtt} мс` : '';
    if (isOpen($('settingsDialog'))) renderInfo();
    showQuality(s);
  }

  // connection quality: green / yellow / red dot from ping, packet loss and FPS of the last second
  let qPrev = null;
  function showQuality(s) {
    let loss = null;
    if (qPrev && s.recv != null) {
      const dl = Math.max(0, (s.lost || 0) - (qPrev.lost || 0));
      const dr = Math.max(0, (s.recv || 0) - (qPrev.recv || 0));
      loss = dl + dr ? (dl / (dl + dr)) * 100 : 0;
    }
    qPrev = { lost: s.lost, recv: s.recv };
    const watching = granted && granted.view_screen && !$('tb5').selected;
    const rtt = s.rtt;
    let level = 'good';
    if ((rtt != null && rtt > 180) || (loss != null && loss > 5) || (watching && s.fps != null && s.fps < 8)) level = 'bad';
    else if ((rtt != null && rtt > 80) || (loss != null && loss > 1) || (watching && s.fps != null && s.fps < 20)) level = 'ok';
    const dot = $('tbQuality');
    dot.className = 'q-dot ' + level;
    const words = { good: 'Связь хорошая', ok: 'Связь средняя', bad: 'Связь плохая' }[level];
    const lines = [
      words,
      `Пинг: ${rtt != null ? rtt + ' мс' : 'нет данных'}`,
      `Потери пакетов: ${loss != null ? loss.toFixed(1) + ' %' : 'нет данных'}`,
      s.jitter != null ? `Джиттер: ${s.jitter} мс` : null,
      watching && s.fps != null ? `Кадров в секунду: ${Math.round(s.fps)}` : null,
      s.transport || null,
    ];
    dot.title = lines.filter(Boolean).join(String.fromCharCode(10));
  }

  $('tb1').addEventListener('click', () => { fillSettings(); $('settingsDialog').show(); });
  $('setCancel').addEventListener('click', () => $('settingsDialog').hide());
  $('setOk').addEventListener('click', () => {
    prefs = { scale: scaleValue(), cursor: $('setCursor').value || 'dot', fullscreen: $('setFullscreen').checked, pointerLock: $('setPointerLock').checked, sensitivity: sliderValue('setSens') / 100, autoBar: $('setAutoBar').checked };
    applyAutoBar();
    $('tbGame').selected = prefs.pointerLock && !$('tbGame').disabled;
    applyPrefs();
    if (prefs.fullscreen && !document.fullscreenElement) enterFullscreen();
    if (!prefs.fullscreen && document.fullscreenElement) document.exitFullscreen();
    $('settingsDialog').hide();
    savePrefs();
  });
  $('setSave').addEventListener('click', async () => {
    await window.zadmin.app.screenPrefsSet({ scale: scaleValue(), cursor: $('setCursor').value, fullscreen: $('setFullscreen').checked, pointerLock: $('setPointerLock').checked, sensitivity: sliderValue('setSens') / 100, autoBar: $('setAutoBar').checked });
    toast('Настройки экрана сохранены');
  });
  $('setLoad').addEventListener('click', async () => {
    const p = await window.zadmin.app.screenPrefsGet();
    if (!p) return toast('Сохранённых настроек нет');
    showScale(p.scale); $('setCursor').value = p.cursor;
    $('setFullscreen').checked = p.fullscreen; $('setPointerLock').checked = p.pointerLock;
    $('setAutoBar').checked = !!p.autoBar;
    $('setSens').querySelector('m3e-slider-thumb').value = Math.round((p.sensitivity || 1) * 100);
    sensText();
    toast('Настройки загружены, нажмите OK');
  });

  // ---------------- 2 · encoder ----------------
  const kbpsText = () => { const v = Number($('encKbps').querySelector('m3e-slider-thumb').value); $('encKbpsText').textContent = v >= 1000 ? `${(v / 1000).toFixed(1)} Мбит/с` : `${v} кбит/с`; };
  function fillEncoder(e) {
    setSeg($('encFps'), e.fps);
    $('encKbps').querySelector('m3e-slider-thumb').value = e.kbps;
    $('encScale').value = String(e.scale === 1 ? 1 : e.scale);
    setSeg($('encPrefer'), e.prefer);
    $('encCodec').value = e.codec || 'auto';
    setSeg($('encHw'), e.hw || 'auto');
    kbpsText();
  }
  $('encKbps').addEventListener('input', kbpsText);
  $('encKbps').addEventListener('change', () => setTimeout(kbpsText, 0));
  $('tb2').addEventListener('click', () => { fillEncoder(encoder); $('encoderDialog').show(); });
  $('encPresetGame').addEventListener('click', () => fillEncoder(P.PRESETS.game));
  $('encPresetDesk').addEventListener('click', () => fillEncoder(P.PRESETS.desktop));
  $('encPresetSlow').addEventListener('click', () => fillEncoder(P.PRESETS.slow));
  $('encCancel').addEventListener('click', () => $('encoderDialog').hide());
  $('encOk').addEventListener('click', async () => {
    const next = {
      fps: Number(segValue($('encFps'))) || 30,
      kbps: Number($('encKbps').querySelector('m3e-slider-thumb').value) || 4000,
      scale: Number($('encScale').value) || 1,
      prefer: segValue($('encPrefer')) || 'balanced',
      codec: $('encCodec').value || 'auto',
      hw: segValue($('encHw')) || 'auto',
    };
    // "Видеокарта" = H.264 (Windows encodes it on the GPU), "Процессор" = VP9/VP8 in software
    const have = (m) => videoCodecs().some((c) => c.mime === m);
    if (next.hw === 'hw') next.codec = have('video/H264') ? 'video/H264' : next.codec;
    if (next.hw === 'sw') next.codec = have('video/VP9') ? 'video/VP9' : have('video/VP8') ? 'video/VP8' : next.codec;
    $('encoderDialog').hide();
    next.audioKbps = encoder.audioKbps || 0; // experimental Opus setting stays for the session
    const codecChanged = next.codec !== encoder.codec;
    encoder = next;
    savedEncoder = { ...next };
    savePrefs();
    if (!session) return;
    session.sendControl({ type: P.DC_ENCODER, fps: next.fps, kbps: next.kbps, scale: next.scale, prefer: next.prefer, audioKbps: next.audioKbps || 0 });
    if (codecChanged) {
      try { await session.changeCodec(next.codec); toast('Кодек переключается…'); } catch (err) { toast(err.message); }
    }
  });

  // ---------------- 3 · file manager ----------------
  $('tb3').addEventListener('click', () => {
    if (input) input.releaseAll();
    fm.open(session && session.files);
  });
  $('fmClose').addEventListener('click', () => { fm.hide(); video.focus(); });

  // ---------------- 4 · don't hear the remote PC ----------------
  $('tb4').addEventListener('click', () => {
    setTimeout(() => {
      const off = $('tb4').selected;
      $('remoteSystemAudio').muted = off;
      session && session.sendControl({ type: P.DC_AUDIO_PAUSE, value: off }); // host stops sending -> saves bandwidth
    }, 0);
  });

  // ---------------- 5 · don't show me the remote screen / choose monitor ----------------
  $('tb5').addEventListener('click', () => {
    setTimeout(() => {
      const off = $('tb5').selected;
      session && session.sendControl({ type: P.DC_VIDEO_PAUSE, value: off });
      $('stageOverlay').classList.toggle('hidden', !off);
      $('stageOverlayText').textContent = off ? 'Изображение удалённого экрана отключено' : '';
      video.style.visibility = off ? 'hidden' : '';
    }, 0);
  });

  // the split button: the big part goes to the next monitor, the arrow opens the list
  const monitors = () => screens.filter((s) => s.id !== 'all');
  const nextMonitor = () => { const m = monitors(); return m[(m.findIndex((s) => s.id === currentScreen) + 1) % m.length]; }; // from «все» or a window: the first
  function renderNextMonitor() {
    const m = monitors();
    const at = m.findIndex((s) => s.id === currentScreen);
    const next = m.length ? nextMonitor() : null;
    const can = !!(granted && granted.view_screen) && !!next && next.id !== currentScreen;
    // one monitor: nothing to switch, the list is only needed for «Только окно»
    $('tbMonitor').classList.toggle('hidden', m.length < 2 && !lab.game);
    $('tbMonNum').textContent = at >= 0 ? String(at + 1) : currentScreen === 'all' ? 'Все' : '–';
    $('tbNextMon').disabled = !can;
    $('tbNextMon').title = can ? `Показать монитор ${m.indexOf(next) + 1}` : '';
  }
  $('tbNextMon').addEventListener('click', () => {
    const next = nextMonitor();
    if (session && next && next.id !== currentScreen) session.sendControl({ type: P.DC_SELECT_SCREEN, id: next.id });
  });
  /** Menu items as separate rounded blocks (M3 Expressive); a line between them in the XP style. */
  const menuBlocks = (...groups) => groups.filter((g) => g.length).map((g) => el('m3e-menu-item-group', {}, g));
  function renderMonitorMenu() {
    renderNextMonitor();
    const menu = $('monitorMenu');
    let n = 0;
    const rest = []; // all at once / one window: a block of their own under the monitors
    const items = [];
    for (const s of screens) {
      const label = s.id === 'all' ? `Все мониторы сразу, ${s.width}×${s.height}` : `Монитор ${++n}${s.primary ? ' (основной)' : ''}, ${s.width}×${s.height}`;
      const item = el('m3e-menu-item', { class: s.id === currentScreen ? 'sel' : '' }, [
        icon(s.id === currentScreen ? 'radio_button_checked' : s.id === 'all' ? 'select_window' : 'radio_button_unchecked', { slot: 'icon' }),
        label,
      ]);
      item.addEventListener('click', () => {
        if (s.id === currentScreen || !session) return;
        session.sendControl({ type: P.DC_SELECT_SCREEN, id: s.id });
      });
      (s.id === 'all' ? rest : items).push(item);
    }
    if (lab.game && granted && granted.view_screen) {
      const w = el('m3e-menu-item', { class: String(currentScreen || '').startsWith('window:') ? 'sel' : '' }, [icon(String(currentScreen || '').startsWith('window:') ? 'radio_button_checked' : 'sports_esports', { slot: 'icon' }), 'Только окно… (эксперимент)']);
      w.addEventListener('click', () => {
        if (!session) return;
        $('winList').replaceChildren(el('m3e-loading-indicator'));
        $('winDialog').show();
        session.sendControl({ type: P.DC_WINDOWS_LIST });
      });
      rest.push(w);
    }
    if (!items.length && !rest.length) items.push(el('m3e-menu-item', { disabled: true, text: 'Нет данных о мониторах' }));
    menu.replaceChildren(...menuBlocks(items, rest));
  }

  // ---------------- Win combos from a menu (in a window the operator's own Windows keeps the Win key) ----------------
  const COMBOS = [
    ['Win', ['MetaLeft']], ['Win + D (рабочий стол)', ['MetaLeft', 'KeyD']], ['Win + E (проводник)', ['MetaLeft', 'KeyE']],
    ['Win + R (выполнить)', ['MetaLeft', 'KeyR']], ['Win + Tab', ['MetaLeft', 'Tab']], ['Win + I (параметры)', ['MetaLeft', 'KeyI']],
    ['Win + Shift + S (снимок)', ['MetaLeft', 'ShiftLeft', 'KeyS']], ['Alt + Tab', ['AltLeft', 'Tab']],
    ['Ctrl + Shift + Esc (диспетчер задач)', ['ControlLeft', 'ShiftLeft', 'Escape']], ['Alt + F4', ['AltLeft', 'F4']],
  ];
  const comboItems = COMBOS.map(([label, keys]) => {
    const item = el('m3e-menu-item', {}, [icon('keyboard', { slot: 'icon' }), label]);
    item.addEventListener('click', () => {
      if (!session || !granted || !granted.control_input) return toast('Нужно право на управление');
      for (const k of keys) session.sendControl({ type: P.DC_KEY_DOWN, code: k });
      for (const k of [...keys].reverse()) session.sendControl({ type: P.DC_KEY_UP, code: k });
      setTimeout(() => video.focus(), 0);
    });
    return item;
  });
  const winKeys = COMBOS.filter(([, keys]) => keys[0] === 'MetaLeft').length; // they come first
  $('keysMenu').replaceChildren(...menuBlocks(comboItems.slice(0, winKeys), comboItems.slice(winKeys)));

  // ---------------- "Только окно" (experimental) ----------------
  function renderWindows(list) {
    const rows = list.slice(0, 40).map((w) => {
      const b = el('button', { class: 'win-item' }, [icon('web_asset'), el('span', { text: String(w.name || '').slice(0, 80) }), el('small', { text: `${w.width}×${w.height}` })]);
      b.addEventListener('click', () => {
        $('winDialog').hide();
        if (session) session.sendControl({ type: P.DC_SELECT_SCREEN, id: String(w.id) });
      });
      return b;
    });
    $('winList').replaceChildren(...(rows.length ? rows : [el('p', { class: 'muted', text: 'Открытых окон не нашлось' })]));
  }
  $('winClose').addEventListener('click', () => $('winDialog').hide());

  // ---------------- "Сведения о ПК" and processes ----------------
  const gb = (n) => (n / 2 ** 30).toFixed(n >= 100 * 2 ** 30 ? 0 : 1) + ' ГБ';
  const uptime = (s) => { const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); return `${d ? d + ' д ' : ''}${h} ч ${m} мин`; };
  const card = (ico, title, lines, bar) => el('div', { class: 'sys-card' }, [
    el('div', { class: 'k' }, [icon(ico), title]),
    ...lines.filter(Boolean).map((t) => el('div', { class: 'v', text: t })),
    ...(bar != null ? [el('div', { class: 'sys-bar' }, [Object.assign(el('i'), { style: `width:${Math.max(0, Math.min(100, bar))}%` })])] : []),
  ]);
  function renderSysInfo(i) {
    const str = (x, n = 120) => String(x == null ? '' : x).slice(0, n);
    const ramUsed = i.ram ? i.ram.total - i.ram.free : 0;
    const cards = [
      card('computer', 'Компьютер', [str(i.computer), `Пользователь: ${str(i.user, 60)}`, str(i.board)]),
      card('window', 'Система', [str(i.os), `Работает: ${uptime(Number(i.uptimeSec) || 0)}`]),
      card('memory', 'Процессор', [str(i.cpu && i.cpu.model), i.cpu ? `${P.plural(i.cpu.threads, 'поток', 'потока', 'потоков')}${i.cpu.load != null ? `, загрузка ${i.cpu.load} %` : ''}` : ''], i.cpu ? i.cpu.load : null),
      card('memory_alt', 'Память', [i.ram ? `${gb(ramUsed)} из ${gb(i.ram.total)} занято` : '', i.ram && i.ram.speed ? `${i.ram.sticks} шт., ${i.ram.speed} МГц` : ''], i.ram ? (ramUsed / i.ram.total) * 100 : null),
      ...(Array.isArray(i.gpus) ? i.gpus.slice(0, 4).map((g) => card('developer_board', 'Видеокарта', [str(g.name), g.driver ? `Драйвер ${str(g.driver, 40)}` : ''])) : []),
      ...(Array.isArray(i.disks) ? i.disks.slice(0, 8).map((d) => card('hard_drive', `Диск ${str(d.id, 4)} ${str(d.label, 30)}`, [`Свободно ${gb(d.free)} из ${gb(d.size)}`], d.size ? ((d.size - d.free) / d.size) * 100 : null)) : []),
      ...(Array.isArray(i.displays) ? i.displays.slice(0, 6).map((d, k) => card('desktop_windows', `Монитор ${k + 1}${d.primary ? ' (основной)' : ''}`, [`${d.width}×${d.height}, ${d.hz} Гц, масштаб ${d.scale} %`])) : []),
    ];
    $('sysInfo').replaceChildren(...cards);
  }
  let procsTimer = 0;
  let procList = [];
  const stopProcs = () => { clearInterval(procsTimer); procsTimer = 0; };
  function askProcs() { if (session && $('sysDialog') && isOpen($('sysDialog'))) session.sendControl({ type: P.DC_PROCS_REQ }); else stopProcs(); }
  function renderProcs(list) {
    procList = list.slice(0, 2000).map((p) => ({ pid: Number(p.pid) || 0, name: String(p.name || '').slice(0, 80), title: String(p.title || '').slice(0, 120), ram: Number(p.ram) || 0, cpu: p.cpu == null ? null : Number(p.cpu) }));
    drawProcs();
  }
  function drawProcs() {
    const q = $('procSearch').value.trim().toLowerCase();
    const by = segValue($('procSort')) || 'cpu';
    // one row per program name (Chrome-like apps have dozens of processes)
    const groups = new Map();
    for (const p of procList) {
      if (q && !p.name.toLowerCase().includes(q) && !p.title.toLowerCase().includes(q)) continue;
      const g = groups.get(p.name) || { name: p.name, title: '', cpu: 0, ram: 0, pids: [], known: false };
      g.ram += p.ram;
      if (p.cpu != null) { g.cpu += p.cpu; g.known = true; }
      g.pids.push(p.pid);
      if (p.title && !g.title) g.title = p.title;
      groups.set(p.name, g);
    }
    const rows = [...groups.values()].sort((a, b) => (by === 'name' ? a.name.localeCompare(b.name) : by === 'ram' ? b.ram - a.ram : b.cpu - a.cpu)).slice(0, 300);
    const canKill = granted && granted.control_input;
    $('procBody').replaceChildren(...rows.map((g) => {
      const kill = el('m3e-icon-button', { title: canKill ? 'Завершить (пользователь подтвердит)' : 'Нужно право на управление', disabled: !canKill }, [icon('close')]);
      kill.addEventListener('click', async () => {
        const yes = await ask({ title: `Завершить ${g.name}?`, text: g.pids.length > 1 ? `Это ${P.plural(g.pids.length, 'процесс', 'процесса', 'процессов')}. Пользователь увидит запрос и решит сам.` : 'Пользователь увидит запрос и решит сам.', ok: 'Попросить завершить', danger: true });
        if (yes && session) for (const pid of g.pids.slice(0, 50)) session.sendControl({ type: P.DC_PROC_KILL, pid });
      });
      const tr = el('tr', { class: g.cpu >= 25 ? 'hot' : '' }, [
        el('td', {}, [el('span', { text: g.name + (g.pids.length > 1 ? ` (${g.pids.length})` : '') }), ...(g.title ? [el('span', { class: 't', text: g.title })] : [])]),
        el('td', { class: 'num', text: g.known ? g.cpu.toFixed(1) + ' %' : '…' }),
        el('td', { class: 'num', text: fmtBytes(g.ram) }),
        el('td', { class: 'num', text: g.pids.length > 1 ? '' : String(g.pids[0]) }),
        el('td', {}, [kill]),
      ]);
      return tr;
    }));
  }
  $('procSearch').addEventListener('input', drawProcs);
  onSegChange($('procSort'), drawProcs);
  onSegChange($('sysTabs'), (v) => {
    $('sysInfo').classList.toggle('hidden', v !== 'info');
    $('sysProcs').classList.toggle('hidden', v !== 'procs');
    if (v === 'procs') { askProcs(); stopProcs(); procsTimer = setInterval(askProcs, 2000); } else stopProcs();
  });
  $('tbSys').addEventListener('click', () => {
    if (!session || !granted || !granted.view_screen) return toast('Нужно право на просмотр экрана');
    $('sysInfo').replaceChildren(el('m3e-loading-indicator'));
    $('sysDialog').show();
    session.sendControl({ type: P.DC_SYSINFO_REQ });
    if (segValue($('sysTabs')) === 'procs') { askProcs(); stopProcs(); procsTimer = setInterval(askProcs, 2000); }
  });
  $('sysClose').addEventListener('click', () => { stopProcs(); $('sysDialog').hide(); });
  $('sysDialog').addEventListener('closed', stopProcs);

  // ---------------- 6 · fullscreen ----------------
  let kbLocked = false;
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) kbLocked = false; });
  function enterFullscreen() {
    $('session').requestFullscreen().then(() => {
      // Keyboard Lock: Win, Esc, Alt+Tab etc. go to the remote PC while fullscreen (hold Esc to exit)
      if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().then(() => { kbLocked = true; }).catch(() => {});
      video.focus();
    }).catch(() => {});
  }
  $('tb6').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen(); else enterFullscreen();
  });
  document.addEventListener('fullscreenchange', () => {
    const fs = !!document.fullscreenElement;
    $('tb6').querySelector('m3e-icon').setAttribute('name', fs ? 'fullscreen_exit' : 'fullscreen');
    if (!fs && navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
  });

  // ---------------- extras ----------------
  $('tbGame').addEventListener('click', () => {
    setTimeout(() => {
      if ($('tbGame').selected) toast('Игровой режим: кликните по экрану, чтобы захватить мышь. Выйти: Shift+Esc');
      else if (document.pointerLockElement) document.exitPointerLock();
      prefs = { ...prefs, pointerLock: !!$('tbGame').selected };
      savePrefs();
    }, 0);
  });
  $('tbMic').addEventListener('click', () => setTimeout(() => {
    if (!session) return;
    session.setMicMuted($('tbMic').selected);
  }, 0));
  $('tbPeerMic').addEventListener('click', () => setTimeout(() => {
    voiceOut.muted = $('tbPeerMic').selected;
  }, 0));
  // ---------------- chat ----------------
  $('tbChat').addEventListener('click', () => { if (input) input.releaseAll(); chat.toggle(); });

  // ---------------- drawing ----------------
  $('tbDraw').addEventListener('click', () => setTimeout(() => {
    if (!draw) return;
    const on = $('tbDraw').selected;
    if (on) { ghostOff(); $('tbPoint').selected = false; $('tbZoom').selected = false; stage.classList.remove('pointing', 'zooming'); }
    if (on && document.pointerLockElement) document.exitPointerLock();
    if (on && input) input.releaseAll();
    draw.setPen(on);
    if (on) toast('Рисуйте мышью по экрану, пользователь видит рисунок у себя. Esc: закончить');
  }, 0));
  $('tbDrawHost').addEventListener('click', () => setTimeout(() => {
    if (!session) return;
    const on = $('tbDrawHost').selected;
    session.sendControl({ type: P.DC_DRAW_ALLOW, value: on });
    toast(on ? 'Пользователь тоже может рисовать' : 'Пользователь больше не может рисовать');
  }, 0));
  $('tbDrawClear').addEventListener('click', () => {
    if (draw) draw.clear();
    session && session.sendControl({ type: P.DC_DRAW_CLEAR });
  });

  // ---------------- pointer, screenshot, zoom, compact window ----------------
  function videoRect() {
    const r = video.getBoundingClientRect();
    const vw = video.videoWidth || r.width;
    const vh = video.videoHeight || r.height;
    const k = Math.min(r.width / vw, r.height / vh);
    return { left: r.left + (r.width - vw * k) / 2, top: r.top + (r.height - vh * k) / 2, width: vw * k, height: vh * k };
  }
  // one "view" mode at a time: pointer, zoom or pen
  function viewMode(id) {
    if ($(id).selected) {
      for (const o of ['tbPoint', 'tbZoom', 'tbGhost']) if (o !== id) $(o).selected = false;
      if ($('tbDraw').selected && draw) { $('tbDraw').selected = false; draw.setPen(false); }
      if (document.pointerLockElement) document.exitPointerLock();
      if (input) input.releaseAll();
    }
    stage.classList.toggle('pointing', $('tbPoint').selected);
    stage.classList.toggle('zooming', $('tbZoom').selected);
    stage.classList.toggle('ghosting', $('tbGhost').selected);
    if (!$('tbGhost').selected) ghostOff();
    video.focus();
  }

  // my blue cursor on the user's screen (shown only; their own cursor stays theirs)
  let ghostShown = false;
  let ghostPending = null;
  let ghostTimer = 0;
  function ghostSend() {
    ghostTimer = 0;
    if (!ghostPending || !session) return;
    session.sendControl({ type: P.DC_GHOST, ...ghostPending });
    ghostPending = null;
  }
  function ghostOff() {
    clearTimeout(ghostTimer);
    ghostTimer = 0;
    ghostPending = null;
    if (ghostShown && session) session.sendControl({ type: P.DC_GHOST, hide: true });
    ghostShown = false;
  }
  $('tbGhost').addEventListener('click', () => setTimeout(() => {
    viewMode('tbGhost');
    if ($('tbGhost').selected) toast('Мой курсор: пользователь видит синюю стрелку там, где ваша мышь. Щелчок ставит круг');
  }, 0));
  video.addEventListener('mousemove', (e) => {
    if (!session || !$('tbGhost').selected) return;
    const c = videoRect();
    const x = (e.clientX - c.left) / c.width;
    const y = (e.clientY - c.top) / c.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) { if (ghostShown) ghostOff(); return; }
    ghostPending = { x, y };
    ghostShown = true;
    if (!ghostTimer) ghostTimer = setTimeout(ghostSend, 33); // ~30 times a second is smooth enough
  });
  video.addEventListener('mouseleave', () => { if ($('tbGhost').selected) ghostOff(); });

  // 1 · pointer: a ring at that spot on the user's screen (and here)
  let lastPoint = 0;
  $('tbPoint').addEventListener('click', () => setTimeout(() => {
    viewMode('tbPoint');
    if ($('tbPoint').selected) toast('Указка: щёлкните по экрану. Мышь пользователя при этом не двигается');
  }, 0));
  video.addEventListener('mousedown', (e) => {
    if (!session || !($('tbPoint').selected || $('tbGhost').selected) || e.button !== 0) return;
    const now = Date.now();
    if (now - lastPoint < 150) return;
    lastPoint = now;
    const c = videoRect();
    const x = (e.clientX - c.left) / c.width;
    const y = (e.clientY - c.top) / c.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return;
    session.sendControl({ type: P.DC_POINT, x, y });
    const st = stage.getBoundingClientRect();
    const ring = el('div', { class: 'point-ring' }, [el('i'), el('i')]);
    ring.style.left = `${e.clientX - st.left + stage.scrollLeft}px`;
    ring.style.top = `${e.clientY - st.top + stage.scrollTop}px`;
    stage.append(ring);
    setTimeout(() => ring.remove(), 1600);
  });

  // 4 · screenshot of the user's screen into my clipboard (full resolution)
  $('tbShot').addEventListener('click', async () => {
    if (!session || !video.videoWidth) { toast('Экран пользователя ещё не показан'); return; }
    if (!granted || !granted.screenshot) { toast('Пользователь не разрешил скриншоты'); return; }
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d').drawImage(video, 0, 0);
    try {
      const seq = await z.screenshot(c.toDataURL('image/png'));
      if (!seq) throw new Error('no');
      clip.markOwn(seq); // it's for me: don't send it to the user's clipboard
      session.sendControl({ type: P.DC_SHOT, w: c.width, h: c.height }); // the user sees it in their chat
      stage.classList.remove('shot');
      void stage.offsetWidth;
      stage.classList.add('shot');
      setTimeout(() => stage.classList.remove('shot'), 600);
      toast(`Снимок ${c.width} × ${c.height} в буфере обмена`);
    } catch { toast('Не удалось положить снимок в буфер обмена'); }
  });

  // 10 · zoom: only the picture here, nothing goes to the user's PC (their browser doesn't zoom)
  function applyZoom() {
    const W = video.offsetWidth, H = video.offsetHeight;
    zoom.k = Math.min(8, Math.max(1, zoom.k));
    zoom.x = Math.min(0, Math.max(W * (1 - zoom.k), zoom.x));
    zoom.y = Math.min(0, Math.max(H * (1 - zoom.k), zoom.y));
    const on = zoom.k > 1.001;
    video.style.transformOrigin = '0 0';
    video.style.transform = on ? `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.k})` : '';
    stage.classList.toggle('zoomed', on);
    $('zoomChip').classList.toggle('hidden', !on);
    $('zoomChipText').textContent = `${Math.round(zoom.k * 100)}%`;
    video.dispatchEvent(new Event('resize')); // the drawing layer follows the picture
  }
  function resetZoom() { zoom = { k: 1, x: 0, y: 0 }; applyZoom(); }
  $('tbZoom').addEventListener('click', () => setTimeout(() => {
    viewMode('tbZoom');
    if ($('tbZoom').selected) toast('Колесо: приблизить, перетаскивание: двигать, двойной щелчок: сбросить. Выключите кнопку, чтобы снова управлять');
  }, 0));
  video.addEventListener('wheel', (e) => {
    if (!$('tbZoom').selected) return;
    e.preventDefault();
    const r = video.getBoundingClientRect();
    const left = r.left - zoom.x, top = r.top - zoom.y; // where the picture is without the zoom
    const ux = (e.clientX - left - zoom.x) / zoom.k;
    const uy = (e.clientY - top - zoom.y) / zoom.k;
    const k = Math.min(8, Math.max(1, zoom.k * Math.exp(-e.deltaY * 0.0015)));
    zoom = { k, x: e.clientX - left - ux * k, y: e.clientY - top - uy * k };
    applyZoom();
  }, { passive: false });
  video.addEventListener('mousedown', (e) => {
    if (!$('tbZoom').selected || e.button !== 0) return;
    e.preventDefault();
    let px = e.clientX, py = e.clientY;
    stage.classList.add('panning');
    const move = (m) => { zoom.x += m.clientX - px; zoom.y += m.clientY - py; px = m.clientX; py = m.clientY; applyZoom(); };
    const up = () => { stage.classList.remove('panning'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  video.addEventListener('dblclick', () => { if ($('tbZoom').selected) resetZoom(); });
  $('zoomChip').addEventListener('click', () => { resetZoom(); video.focus(); });
  window.addEventListener('resize', () => { if (zoom.k > 1) applyZoom(); });

  // 14 · the first picture opens up from the middle
  video.addEventListener('resize', () => {
    if (!revealPending || !video.videoWidth) return;
    revealPending = false;
    video.classList.remove('reveal');
    void video.offsetWidth;
    video.classList.add('reveal');
    setTimeout(() => video.classList.remove('reveal'), 900);
  });

  // 15 · compact window: small, on top of everything, only the user's screen
  const pipRatio = () => (video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9);
  let pipLast = 0;
  function pipFollow() { // the remote screen changed shape (other monitor, new resolution) while small
    if (!compact) return;
    const r = pipRatio();
    if (Math.abs(r - pipLast) < 0.01) return;
    pipLast = r;
    z.compact(true, r).catch(() => {});
  }
  video.addEventListener('resize', pipFollow);
  function setCompact(on) {
    if (compact === on) return;
    compact = on;
    $('tbPip').selected = on;
    $('tbPip').title = on ? 'Обычный вид: вернуть окно сеанса к прежнему размеру' : 'Компактное окно: маленькое окно сеанса поверх всех окон';
    if (on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
    pipLast = on ? pipRatio() : 0;
    document.body.classList.toggle('compact', on);
    z.compact(on, pipRatio()).catch(() => {});
    setTimeout(() => video.focus(), 50);
  }
  $('tbPip').addEventListener('click', () => setTimeout(() => setCompact(!!$('tbPip').selected), 0));
  $('pipBack').addEventListener('click', () => setCompact(false));

  // ---------------- ask for more rights ----------------
  $('tbRequest').addEventListener('click', () => {
    if (!granted) return;
    const missing = laterPerms().filter((p) => !granted[p]);
    $('reqPermsList').replaceChildren(...missing.map((p) => {
      const cb = el('m3e-checkbox', { 'data-perm': p });
      cb.checked = p !== 'force_control'; // the strongest one only when really needed
      return el('label', { class: 'check' }, [cb, el('span', { text: P.PERM_LABELS[p] })]);
    }));
    $('reqPermsDialog').show();
  });
  $('reqPermsCancel').addEventListener('click', () => $('reqPermsDialog').hide());
  $('reqPermsSend').addEventListener('click', () => {
    const perms = [...$('reqPermsList').querySelectorAll('m3e-checkbox')].filter((c) => c.checked).map((c) => c.dataset.perm);
    $('reqPermsDialog').hide();
    if (!perms.length || !session) return;
    if (Date.now() - lastRequestAt < 15000) return toast('Подождите немного перед новым запросом');
    lastRequestAt = Date.now();
    session.sendControl({ type: P.DC_PERM_REQUEST, perms });
    toast('Запрос отправлен, ждём ответа пользователя');
  });

  // ---------------- volume ----------------
  $('tbVolume').addEventListener('click', () => {
    const pop = $('volPop');
    if (!pop.classList.contains('hidden')) { pop.classList.add('hidden'); return; }
    const b = $('tbVolume').getBoundingClientRect();
    const s = $('session').getBoundingClientRect();
    pop.style.left = Math.max(8, Math.min(s.width - 350, b.left - s.left - 150)) + 'px';
    pop.classList.remove('hidden');
  });
  const setVol = () => {
    $('remoteSystemAudio').volume = sliderValue('volSystem') / 100;
    volumes = { system: sliderValue('volSystem') / 100, voice: sliderValue('volVoice') / 100, mic: sliderValue('volMic') / 100 };
    voiceOut.volume = volumes.voice;
    if (session) session.setMicGain(volumes.mic);
    savePrefs();
  };
  for (const id of ['volSystem', 'volVoice', 'volMic']) onSlider(id, setVol);
  document.addEventListener('pointerdown', (e) => {
    const pop = $('volPop');
    if (pop.classList.contains('hidden')) return;
    if (!pop.contains(e.target) && !$('tbVolume').contains(e.target)) pop.classList.add('hidden');
  }, true);

  // ---------------- verification code, sensitivity text ----------------
  $('setSas').addEventListener('click', async () => showSas(await z.sas()));
  const sensText = () => { $('setSensText').textContent = (sliderValue('setSens') / 100).toFixed(2).replace(/0$/, '') + '×'; };
  $('setSens').addEventListener('input', sensText);
  $('setSens').addEventListener('change', () => setTimeout(sensText, 0));

  // ---------------- drag & drop files onto the remote screen ----------------
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  stage.addEventListener('dragenter', (e) => {
    if (!session || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    $('dropZone').classList.remove('hidden');
  });
  stage.addEventListener('dragover', (e) => { if (session && hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  stage.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('dropZone').classList.add('hidden'); } });
  stage.addEventListener('drop', async (e) => {
    if (!session || !hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $('dropZone').classList.add('hidden');
    if (!granted.file_manager) {
      toast('Чтобы отправлять файлы, нужно право «Менеджер файлов». Запросите его кнопкой справа сверху');
      return;
    }
    const card = $('uploadCard');
    card.classList.remove('hidden');
    $('uploadBar').value = 0;
    $('uploadName').textContent = 'Ждём подтверждения пользователя…';
    try {
      const names = await uploadDroppedFiles(session.ensureFiles(), e.dataTransfer.files, (p, name) => {
        $('uploadBar').value = Math.round(p * 100);
        if (name) $('uploadName').textContent = 'Отправка: ' + name;
      });
      toast(names.length === 1 ? `Файл «${names[0]}» на рабочем столе пользователя` : `Отправлено файлов: ${names.length}`);
    } catch (err) {
      toast(err.message);
    } finally {
      setTimeout(() => card.classList.add('hidden'), 600);
    }
  });

  // ---------------- pull-down toolbar in fullscreen ----------------
  let barTimer = 0;
  function applyAutoBar() {
    const on = !!document.fullscreenElement && !!prefs.autoBar;
    $('session').classList.toggle('fs-auto', on);
    $('session').classList.remove('bar-shown');
  }
  document.addEventListener('fullscreenchange', applyAutoBar);
  $('session').addEventListener('mousemove', (e) => {
    if (!$('session').classList.contains('fs-auto') || document.pointerLockElement) return;
    const bar = $('sessionToolbar');
    const over = bar.contains(e.target);
    if (e.clientY < 6 || over) {
      $('session').classList.add('bar-shown');
      clearTimeout(barTimer);
    } else if ($('session').classList.contains('bar-shown')) {
      clearTimeout(barTimer);
      barTimer = setTimeout(() => $('session').classList.remove('bar-shown'), 900);
    }
  });

  $('tbMouse').addEventListener('click', () => setTimeout(() => {
    if (!$('tbMouse').selected && input) input.releaseMouse(); // the keyboard keeps working
  }, 0));
}
