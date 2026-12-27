import P from '../shared/protocol.js';
import { $, el, icon, toast, showSas, sliderValue, setSlider, onSlider } from './ui.js';
import { startHostSession } from './webrtcHost.js';
import { sounds } from './sounds.js';
import { voiceOutput } from './voice.js';

const PERM_ICONS = { view_screen: 'visibility', control_input: 'mouse', force_control: 'back_hand', file_manager: 'folder', clipboard: 'content_paste', voice_chat: 'mic', system_audio: 'volume_up', draw: 'draw', pointer: 'ads_click', ghost: 'arrow_selector_tool', screenshot: 'screenshot_monitor' };

export function initHost() {
  const z = window.zadmin.host;
  let session = null;
  let countdown = 0;
  let starting = false;
  let grantedNow = null;

  // chat with the operator: its own always-on-top window; messages go through the main process
  $('btnHostChat').addEventListener('click', () => z.openChat());
  z.onHostEvent((name) => sounds.event(name));
  z.onToOperator((text) => { if (session && typeof text === 'string') session.sendControl({ type: P.DC_NOTICE, text }); });
  z.onChatSend((text) => { if (session && typeof text === 'string') session.sendControl({ type: P.DC_CHAT, text }); });
  // a file attached in the chat window: the main process checked it, the bytes go through our data channel
  z.onChatFileSend((meta) => {
    // only offered: the bytes go over when the operator clicks «Скачать»
    if (session && session.chatFiles && session.chatFiles.ready && meta) session.chatFiles.offer(meta);
    else z.chatFileEvent({ type: 'out-failed', id: meta && meta.id, error: 'оператор сейчас не может принять файл' }).catch(() => {});
  });
  // the host user clicked «Скачать» on the operator's file
  z.onChatFileWant((id) => {
    if (!(session && session.chatFiles && session.chatFiles.want(id))) z.chatFileEvent({ type: 'in-failed', id, error: 'сейчас не получится скачать' }).catch(() => {});
  });

  const renderGrants = (g) => $('hostGrants').replaceChildren(...P.PERMS.filter((k) => g[k]).map((k) => el('span', { class: 'chip' }, [icon(PERM_ICONS[k]), P.PERM_LABELS[k]])));

  // ---- the operator asks for more rights during the session ----
  // The question opens in its own window that the operator can neither see nor click (main/host.js
  // askConsent): an operator in control of this PC can't answer it for the user.
  let asking = false;
  async function onPermRequest(perms) {
    if (asking || !session) return;
    asking = true;
    try {
      const g = await z.askMorePerms(perms);
      if (!session) return;
      if (!g) { session.sendControl({ type: P.DC_NOTICE, text: 'Пользователь отклонил запрос прав' }); return; }
      grantedNow = g;
      session.setGrant(g);
      renderGrants(g);
      $('hostVoiceVol').classList.toggle('hidden', !g.voice_chat);
      toast('Права добавлены');
    } catch (err) { toast(err.message); } finally { asking = false; }
  }

  // ---- drawing: the operator decides if the host user may draw ----
  z.onDrawAllowed((on) => {
    $('btnHostPen').classList.toggle('hidden', !on);
    if (on) toast('Оператор разрешил вам рисовать на экране');
  });
  z.onPen((on) => { $('btnHostPen').selected = !!on; });
  $('btnHostPen').addEventListener('click', () => setTimeout(() => z.pen($('btnHostPen').selected), 0));

  // ---- volume of the operator's voice, verification code ----
  // The microphone and the operator's voice are switched on the red banner; the main process keeps the
  // state (also for the next sessions) and sends it here.
  const voiceOut = voiceOutput($('hostRemoteVoice'));
  let voice = { micOff: false, spkOff: false, mic: 1, voice: 1 };
  function applyVoice(v) {
    if (v && typeof v === 'object') voice = { ...voice, ...v };
    voiceOut.volume = voice.voice;
    voiceOut.muted = voice.spkOff;
    if (session) { session.setMicMuted(voice.micOff); session.setMicGain(voice.mic); }
  }
  const showVoice = () => { setSlider('hostVoiceVolume', Math.round(voice.voice * 100)); setSlider('hostMicVolume', Math.round(voice.mic * 100)); };
  const voiceReady = z.voiceGet().then((v) => { applyVoice(v); showVoice(); }).catch(() => {});
  z.onVoice((v) => applyVoice({ micOff: v.micOff, spkOff: v.spkOff })); // the volumes belong to the sliders here
  let voiceSave = 0;
  const slide = () => {
    applyVoice({ voice: sliderValue('hostVoiceVolume') / 100, mic: sliderValue('hostMicVolume') / 100 });
    clearTimeout(voiceSave);
    voiceSave = setTimeout(() => z.voiceSet({ voice: voice.voice, mic: voice.mic }).catch(() => {}), 300);
  };
  onSlider('hostVoiceVolume', slide);
  onSlider('hostMicVolume', slide);
  $('btnHostSas').addEventListener('click', async () => showSas(await z.sas()));

  const states = ['hostIdle', 'hostStarting', 'hostReady', 'hostActive'];
  const micToast = (state) => (state === 'back'
    ? toast('Микрофон снова работает', { icon: 'mic', kind: 'ok' })
    : toast('Микрофон отключился, ждём его', { icon: 'mic_off', kind: 'warn', duration: 8000 }));
  const show = (id) => states.forEach((s) => $(s).classList.toggle('hidden', s !== id));

  function log(line) {
    console.log('[host]', String(line).trim());
    const pre = $('hostLog');
    pre.textContent += (String(line).endsWith('\n') ? line : line + '\n');
    if (pre.textContent.length > 60000) pre.textContent = pre.textContent.slice(-40000);
    pre.scrollTop = pre.scrollHeight;
  }
  z.onLog(log);
  z.onNotice((t) => toast(t));

  z.onStatus((s) => {
    const label = { cloudflared: 'Готовим туннель…', download: 'Скачиваем программу туннеля с GitHub, проверяем SHA-256…', tunnel: `Поднимаем туннель ${s.provider || 'Cloudflare'}…`, ready: 'Готово' }[s.stage];
    if (label) $('hostStage').textContent = label;
    const bar = $('hostDownload');
    bar.classList.toggle('hidden', s.stage !== 'download');
    if (s.stage === 'download') bar.value = s.pct || 0;
  });

  function resetUi() {
    clearInterval(countdown);
    if (session) { const s = session; session = null; s.end(); }
    $('btnHostPen').classList.add('hidden');
    grantedNow = null;
    $('hostLink').textContent = '';
    $('hostPassword').textContent = '';
    show('hostIdle');
  }

  z.onEnded((reason) => {
    if (session || !$('hostActive').classList.contains('hidden')) sounds.event('ended');
    resetUi();
    if (reason) toast(reason);
  });

  $('btnHostStart').addEventListener('click', async () => {
    if (starting) return;
    starting = true;
    show('hostStarting');
    $('hostStage').textContent = 'Подготовка…';
    const r = await z.create();
    starting = false;
    if (!r.ok) {
      show('hostIdle');
      if (r.error !== 'Отменено') toast('Не удалось запустить: ' + r.error);
      return;
    }
    $('hostLink').textContent = r.link || '';
    $('hostPassword').textContent = r.password;
    $('hostWaitTitle').textContent = 'Ожидание оператора';
    show('hostReady');
    const total = r.expiresAt - Date.now();
    const tick = () => {
      const left = Math.max(0, r.expiresAt - Date.now());
      $('hostCountdown').value = (left / total) * 100;
      $('hostCountdownText').textContent = `${Math.floor(left / 60000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
    };
    tick();
    countdown = setInterval(tick, 1000);
  });

  $('btnHostCancel').addEventListener('click', () => z.end());
  $('btnHostStop').addEventListener('click', () => z.end());
  $('btnHostEnd').addEventListener('click', () => z.end());

  const copy = async (text, msg) => { await navigator.clipboard.writeText(text); toast(msg); };
  $('btnCopyLink').addEventListener('click', () => copy($('hostLink').textContent, 'Ссылка скопирована'));
  $('btnCopyPassword').addEventListener('click', () => copy($('hostPassword').textContent, 'Пароль скопирован'));
  $('btnCopyAll').addEventListener('click', () => copy(
    `Z Admin\nСсылка: ${$('hostLink').textContent}\nПароль: ${$('hostPassword').textContent}`,
    'Ссылка и пароль скопированы',
  ));

  // the connection request opens in its own always-on-top window (main/popups.js)

  // ---------- active session ----------

  z.onActive(async ({ operatorId, remoteIp, granted, auto, forceControl }) => {
    await voiceReady; // a microphone the user has switched off must be off from the first moment
    clearInterval(countdown);
    $('hostOpId').textContent = operatorId;
    $('hostOpIp').textContent = remoteIp;
    grantedNow = granted;
    renderGrants(granted);
    $('hostVoiceVol').classList.toggle('hidden', !granted.voice_chat);
    showVoice();
    applyVoice();
    show('hostActive');
    sounds.event('connected');
    if (auto) toast(`Оператор ID ${operatorId} подключился по запомненному разрешению`);
    startRtc(granted, 0, null);
  });

  // the operator's internet dropped / it came back (the session waits for it up to 10 minutes)
  z.onLink((s) => {
    if (!s || !grantedNow) return;
    if (s.up) {
      if (typeof s.remoteIp === 'string') $('hostOpIp').textContent = s.remoteIp;
      toast('Оператор снова на связи', { icon: 'wifi', kind: 'ok' });
    } else {
      toast('Связь с оператором прервалась. Ждём, пока он переподключится (до 10 минут)', { icon: 'wifi_off', kind: 'warn', duration: 10000 });
    }
  });

  // one WebRTC connection of the session; after a drop the operator makes a new one (gen + 1)
  function startRtc(granted, gen, firstSignal) {
    session = startHostSession({
      granted,
      gen,
      firstSignal,
      onRestart: (offer) => {
        const old = session;
        if (!old || !grantedNow) return;
        log('Оператор переподключился, соединяемся заново');
        old.dispose();
        startRtc(grantedNow, Number(offer.gen) || 0, offer);
      },
      voiceEl: voiceOut,
      voice,
      onLog: log,
      onMicState: micToast,
      onChat: (text) => { z.chatIncoming(text); sounds.event('message'); },
      onChatFile: (ev) => {
        if (ev.type === 'in-begin') sounds.event('message');
        z.chatFileEvent(ev).catch(() => {});
      },
      onPermRequest,
      // the operator's Z Admin: warn when it is another version or another build
      onPeerInfo: async (theirs) => {
        try {
          const i = await window.zadmin.app.info();
          const warn = P.peerMismatch({ version: i.version, build: i.build }, theirs, 'оператора');
          if (warn) { log(warn); toast(warn, { icon: 'warning', kind: 'warn', duration: 15000 }); }
        } catch { /* ignore */ }
      },
      onEnded: (reason) => {
        session = null;
        z.end(typeof reason === 'string' ? reason : undefined); // WebRTC is gone -> tear down tunnel + signaling too
      },
    });
  }
}
