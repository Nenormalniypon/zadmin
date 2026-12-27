'use strict';

const { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, screen } = require('electron');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { SignalingServer } = require('./signalingServer');
const tunnels = require('./tunnel');
const { ensureCloudflared } = require('./cloudflared');
const { InputInjector } = require('./inputInjector');
const { FileStore, absPath, isInside, safeName } = require('./files');
const { getBuildInfo } = require('./buildInfo');
const { notify } = require('./startMenu');
const { createOverlay } = require('./overlay');
const history = require('./history');
const P = require('../shared/protocol');

const IDLE_SESSION_TIMEOUT_MS = 15 * 60 * 1000;
const PERMISSION_TIMEOUT_MS = 60 * 1000;
const AUTH_TTL_MS = 30 * 60 * 1000;
const RESUME_WAIT_MS = 10 * 60 * 1000; // the operator's internet dropped: how long the session waits for it
const BANNER_WIDTH = 890;
const KILL_SHORTCUT = 'CommandOrControl+Alt+Shift+X';

/**
 * Host role ("Клиент - ожидание сеанса"). Owns the signaling server, the
 * tunnel, the granted permissions (enforced HERE for every IPC call), the
 * always-on-top banner and the host-side file manager backend.
 */
function createHost({ settings, identity, ui, handleMain, popups, isOperatorBusy, rendererDir, preloadDir, chatFiles }) {
  const injector = new InputInjector();
  injector.onWarn = (text) => { ui.send('host:log', text); ui.send('host:notice', text); };
  const store = new FileStore();
  const auths = new Map(); // token -> { kind, prefixes, expires }

  let signaling = null;
  let tunnel = null;
  let idleTimer = null;
  let pending = null;        // { respond, timer, info }
  let grant = null;          // sanitized permissions currently granted
  let fmConfirm = true;
  let forceControl = false; // host allowed: operator mouse is NOT paused while the host moves theirs
  let operator = null;       // { id, fp, ip }
  let banner = null;
  let stopping = false;
  let drawAllowed = false;   // the operator lets the host user draw too
  let unread = 0;            // unread chat messages (shown on the banner)
  let chatLog = [];          // this session's chat, replayed when the chat window opens
  let gameWindow = null;     // { id, monitor } while "Только игра" follows a window
  let clipDir = null;        // folder for files the operator pasted into this PC's clipboard
  let lastActivity = 0;      // last thing the operator did (for auto-disconnect)
  let hist = null;           // this session's history entry
  let idleTimer2 = null;
  let resumeTimer = null;    // the operator dropped off: the session ends if it doesn't come back

  injector.onTakeover = () => { restoreClicks(); ui.send('host:takeover'); };
  // Z Admin windows the operator clicked "through" (they can't see them): clickable again for the
  // host user a moment later, or as soon as the host user moves their own mouse
  const clickThrough = new Set();
  let clickTimer = null;
  function restoreClicks() {
    clearTimeout(clickTimer);
    clickTimer = null;
    for (const w of clickThrough) { try { if (!w.isDestroyed()) w.setIgnoreMouseEvents(false); } catch { /* ignore */ } }
    clickThrough.clear();
  }
  injector.passThrough = (hwnd) => {
    const w = BrowserWindow.getAllWindows().find((x) => {
      if (x.isDestroyed()) return false;
      const b = x.getNativeWindowHandle();
      return (b.length >= 8 ? b.readBigUInt64LE(0) : BigInt(b.readUInt32LE(0))) === BigInt(hwnd);
    });
    if (!w || overlay.isWindow(w)) return false; // the drawing layer with the pen on stays as it is
    w.setIgnoreMouseEvents(true);
    clickThrough.add(w);
    clearTimeout(clickTimer);
    clickTimer = setTimeout(restoreClicks, 2500);
    return true;
  };
  injector.getWindow = () => ui.window();
  let blockedAt = 0;
  injector.onBlocked = () => {
    if (Date.now() - blockedAt < 8000) return;
    blockedAt = Date.now();
    ui.send('host:to-operator', 'Окна Z Admin у пользователя закрыты для оператора: щелчки и клавиши туда не проходят');
  };

  const overlay = createOverlay({
    preloadDir, rendererDir, lockDown: ui.lockDown,
    onHostStroke: (m) => ui.send('host:stroke', m),
    onHostClear: () => ui.send('host:stroke-clear'),
    onPenChange: (on) => { bannerState(); ui.send('host:pen', on); },
  });

  function bannerState() {
    if (banner && !banner.isDestroyed()) banner.webContents.send('banner:state', { drawAllowed, pen: overlay.pen, unread, voice: !!(grant && grant.voice_chat), micOff: hostVoice().micOff, spkOff: hostVoice().spkOff });
  }

  // The user's own microphone and the operator's voice on this PC. Changed only from here (the banner and
  // the main window); the operator has no command for it. Kept for the next sessions too.
  function hostVoice() {
    const v = settings.get('hostVoice', null) || {};
    const n = (x) => (Number.isFinite(x) ? Math.min(2, Math.max(0, x)) : 1);
    return { micOff: v.micOff === true, spkOff: v.spkOff === true, mic: n(v.mic), voice: n(v.voice) };
  }
  function setVoice(patch) {
    settings.set('hostVoice', { ...hostVoice(), ...patch });
    ui.send('host:voice', hostVoice());
    bannerState();
  }

  const touch = () => { lastActivity = Date.now(); };

  const log = (line) => ui.send('host:log', line);
  const status = (s) => ui.send('host:status', s);
  const active = () => !!signaling;

  function need(perm) {
    if (!grant || !grant[perm]) throw new Error('Нет разрешения: ' + P.PERM_LABELS[perm]);
  }

  function sanitize(g, requested) {
    const out = {};
    for (const k of P.PERMS) out[k] = !!(g && g[k] === true && requested[k]);
    return P.applyNeeds(out); // control only together with view, drawing/pointer/cursor too, etc.
  }
  // grants saved by 0.5.2 and older have no drawing/pointer/cursor keys (they came with view) and keep
  // "don't pause the operator" next to the grant
  function withImplied(g, force) {
    const out = { ...(g || {}) };
    for (const [k, base] of Object.entries(P.IMPLIED_PERMS)) {
      if (out[k] === undefined) out[k] = base ? out[base] === true : force === true;
    }
    return out;
  }

  // ---------------- session lifecycle ----------------

  handleMain('host:create', async () => {
    if (signaling) return { ok: false, error: 'Сеанс уже запущен' };
    if (isOperatorBusy()) return { ok: false, error: 'Сначала отключитесь от другого компьютера: одновременно может быть только один сеанс' };
    if (chatFiles) await chatFiles.clear(); // files from the last session's chat

    const providerId = tunnels.PROVIDERS[settings.get('tunnel')] ? settings.get('tunnel') : 'cloudflare';
    const provider = tunnels.PROVIDERS[providerId];
    const server = new SignalingServer({
      identity,
      ipHeader: provider.ipHeader,
      onPermissionRequest: (req) => onPermissionRequest(server, req),
      onOperatorBack: (req) => onOperatorBack(server, req),
      onOperatorSignal: (data) => {
        if (signaling !== server) return;
        // the operator ended the session itself (otherwise a closed connection means its internet dropped)
        if (data && data.bye) { stop('Оператор завершил сеанс'); return; }
        if (!grant) return;
        const d = require('./steamNet').filterSignal(data, settings);
        if (d) ui.send('host:signal', d);
      },
      onOperatorLeft: () => {
        if (signaling !== server) return;
        if (grant) operatorLost(server);
        else stop('Оператор отключился');
      },
      onInvalidated: () => { if (signaling === server) stop('Слишком много неверных паролей, ссылка больше не работает'); },
      onLog: log,
    });
    // ⚙ → Экспериментальное: encrypt the signaling channel (read when an operator knocks)
    server.encrypt = () => (settings.get('lab', null) || {}).encSignal !== false; // on unless switched off
    signaling = server;

    // no tunnel: both PCs are in one Radmin VPN / Hamachi / LAN network
    if (provider.kind === 'direct') {
      try {
        const addr = tunnels.directAddress();
        const { port, channelPath, password } = await server.start({ bindHost: addr.ip });
        if (signaling !== server) throw new Error('Отменено');
        log(`Прямое подключение: ${addr.name} ${addr.ip}:${port}`);
        const h = new (require('events').EventEmitter)();
        h.kill = () => h.emit('exit', 0);
        tunnel = h;
        const expiresAt = Date.now() + IDLE_SESSION_TIMEOUT_MS;
        idleTimer = setTimeout(() => stop('За 15 минут никто не подключился, ссылка больше не работает'), IDLE_SESSION_TIMEOUT_MS);
        status({ stage: 'ready' });
        return { ok: true, link: `ws://${addr.ip}:${port}${channelPath}`, password, expiresAt };
      } catch (err) {
        if (signaling === server) stop(null);
        return { ok: false, error: err.message };
      }
    }

    // Steam: the operator connects to this PC's SteamID through Valve's network (test build)
    if (provider.kind === 'steam') {
      try {
        const steamNet = require('./steamNet');
        steamNet.ensure();
        settings.set('steamUsed', true); // this PC can now receive Steam invites at start
        const { port, channelPath, password } = await server.start();
        if (signaling !== server) throw new Error('Отменено');
        server.labelFor = (req) => steamNet.labelForLocalPort(req.socket && req.socket.remotePort);
        status({ stage: 'tunnel', provider: 'Steam' });
        const me = await steamNet.listenOn(port);
        if (signaling !== server) { steamNet.stopListening(); throw new Error('Отменено'); }
        log(`Steam: ждём оператора на аккаунте ${me.name}`);
        const h = new (require('events').EventEmitter)();
        h.kill = () => { steamNet.stopListening(); h.emit('exit', 0); };
        tunnel = h;
        const expiresAt = Date.now() + IDLE_SESSION_TIMEOUT_MS;
        idleTimer = setTimeout(() => stop('За 15 минут никто не подключился, ссылка больше не работает'), IDLE_SESSION_TIMEOUT_MS);
        status({ stage: 'ready' });
        return { ok: true, link: `zsteam://${me.steamId}${channelPath}`, password, expiresAt };
      } catch (err) {
        if (signaling === server) stop(null);
        return { ok: false, error: err.message };
      }
    }

    try {
      let bin = null;
      if (provider.kind === 'cloudflared') {
        status({ stage: 'cloudflared' });
        bin = await ensureCloudflared(path.join(app.getPath('userData'), 'bin'), log, (pct) => status({ stage: 'download', pct }));
        if (signaling !== server) throw new Error('Отменено');
      }
      const tools = require('./tunnelTools').createTunnelTools({ userData: app.getPath('userData') });
      if (provider.needsKey) {
        const ready = (await tools.status()).find((t) => t.id === providerId);
        if (!ready.installed) {
          status({ stage: 'cloudflared' });
          log(`${provider.label}: устанавливаем (один раз)…`);
          await tools.install(providerId, (pct) => status({ stage: 'download', pct }));
          if (signaling !== server) throw new Error('Отменено');
        }
      }
      const { port, channelPath, password } = await server.start();
      status({ stage: 'tunnel', provider: provider.label });
      const { url, process: cf } = provider.kind === 'cloudflared'
        ? await tunnels.startQuickTunnel(bin, port, { onLog: log })
        : provider.kind === 'localtunnel'
        ? await tunnels.startLocalTunnel(port, { onLog: log })
        : await tunnels.startSshTunnel(providerId, port, { knownHostsFile: path.join(app.getPath('userData'), 'ssh_known_hosts'), keyFile: tools.keyFile, onLog: log });
      if (signaling !== server) { cf.kill(); throw new Error('Отменено'); }
      tunnel = cf;
      cf.on('exit', () => { if (tunnel === cf) stop(`Туннель ${provider.label} закрылся`); });
      const expiresAt = Date.now() + IDLE_SESSION_TIMEOUT_MS;
      idleTimer = setTimeout(() => stop('За 15 минут никто не подключился, ссылка больше не работает'), IDLE_SESSION_TIMEOUT_MS);
      status({ stage: 'ready' });
      return { ok: true, link: url + channelPath, password, expiresAt };
    } catch (err) {
      if (signaling === server) stop(null);
      return { ok: false, error: err.message };
    }
  });

  function onPermissionRequest(server, { remoteIp, operatorId, operatorFp, requested, respond }) {
    if (signaling !== server) return;
    clearTimeout(idleTimer);
    operator = { id: operatorId, fp: operatorFp, ip: remoteIp };

    const trusted = (settings.get('trustedOperators', {}) || {})[operatorFp];
    if (trusted) {
      if (trusted.deny) {
        respond({});
        stop(`Оператор ID ${operatorId} отклонён (запомненный ответ)`);
        return;
      }
    }
    // "без разрешения" is on for this operator (⚙ → Сеанс → Доверенные операторы)
    if (trusted && trusted.auto !== false) {
      const g = sanitize(withImplied(trusted.granted, trusted.forceControl), requested);
      if (!Object.values(g).some(Boolean)) { respond({}); stop('Нет разрешённых действий'); return; }
      if (!respond(g)) return;
      notify({ title: 'Оператор подключился', body: `ID ${operatorId} подключился по запомненному разрешению.` });
      activate(g, trusted.fmConfirm !== false, true, g.force_control);
      return;
    }

    const info = { operatorId, remoteIp, requested, timeoutMs: PERMISSION_TIMEOUT_MS };
    pending = {
      respond,
      requested,
      info,
      timer: setTimeout(() => {
        if (!pending) return;
        pending.respond({});
        pending = null;
        stop('Вы не ответили за 60 секунд, подключение отклонено');
      }, PERMISSION_TIMEOUT_MS),
    };
    // its own always-on-top window, not part of the main window and not in the taskbar
    ui.send('host:event', 'request'); // sound in the main window
    popups.open('permission', {
      width: 500, height: 850, // one more row since 0.5.6 (screenshots)
      payload: { ...info, startedAt: Date.now() },
      onMessage: (type, data) => (type === 'respond' ? respondPermission(data || {}) : null),
      onClosed: () => { if (pending) respondPermission({ granted: {} }); }, // closing it = "Отклонить"
    });
    notify({ title: 'Запрос на подключение', body: `Оператор ID ${operatorId} (IP ${remoteIp}) хочет подключиться.` });
  }

  // the operator's connection dropped in the middle of the session: the link stays up and only
  // this operator (same ID, same password) may come back, with the rights it already has
  function operatorLost(server) {
    clearTimeout(resumeTimer);
    try { injector.releaseAll(); } catch { /* ignore */ }
    log('Связь с оператором прервалась. Ждём, пока он переподключится (до 10 минут)');
    ui.send('host:link', { up: false, waitMs: RESUME_WAIT_MS });
    resumeTimer = setTimeout(() => {
      if (signaling === server) stop('Оператор не вернулся за 10 минут, сеанс завершён');
    }, RESUME_WAIT_MS);
  }
  function onOperatorBack(server, { remoteIp, operatorId, respond }) {
    if (signaling !== server || !grant) { respond({}); return; }
    clearTimeout(resumeTimer);
    if (operator) operator.ip = remoteIp;
    if (!respond(grant)) return;
    touch();
    log(`Оператор ID ${operatorId} снова на связи`);
    ui.send('host:link', { up: true, remoteIp });
  }

  handleMain('host:respond', (args) => respondPermission(args || {}));
  function respondPermission({ granted, remember, fmConfirm: confirm, forceControl: force } = {}) {
    popups.close('permission');
    if (!pending) return { ok: false, error: 'Нет ожидающего запроса' };
    const p = pending;
    pending = null;
    clearTimeout(p.timer);
    // the popup of this version sends force_control inside the grant; keep the separate flag working too
    const g = sanitize({ ...(granted || {}), force_control: !!(granted && (granted.force_control === true || force === true)) }, p.requested);
    const allowed = Object.values(g).some(Boolean);

    if (remember && operator) {
      const trustedOps = { ...(settings.get('trustedOperators', {}) || {}) };
      trustedOps[operator.fp] = allowed
        ? { id: operator.id, granted: g, fmConfirm: confirm !== false, forceControl: g.force_control, at: Date.now() }
        : { id: operator.id, deny: true, at: Date.now() };
      settings.set('trustedOperators', trustedOps);
    }

    if (!p.respond(allowed ? g : {})) { stop('Оператор уже отключился'); return { ok: false, error: 'Оператор уже отключился' }; }
    if (!allowed) { stop('Вы отклонили подключение'); return { ok: true, granted: g }; }
    activate(g, confirm !== false, false, g.force_control);
    return { ok: true, granted: g };
  }

  const rightsOf = (g) => P.PERMS.filter((k) => g && g[k]);
  function activate(g, confirm, auto, force = false) {
    grant = g;
    if (signaling && operator) signaling.resumeId = operator.id; // it may reconnect after a drop
    history.finish(hist);
    hist = history.start({ role: 'host', peer: operator && operator.id, ip: operator && operator.ip, rights: rightsOf(g), fp: operator && operator.fp });
    maybeAutoSas();
    fmConfirm = confirm;
    forceControl = force === true && g.control_input;
    g.force_control = forceControl;
    touch();
    const mw = ui.window();
    if (mw && !mw.isDestroyed()) mw.setContentProtection(true); // the operator sees nothing of Z Admin
    if (g.control_input && !forceControl) injector.startWatch();
    if (g.control_input && forceControl) log('Оператор управляет мышью, даже когда вы двигаете свою (вы так разрешили). Завершить: Ctrl+Alt+Shift+X');
    clearInterval(idleTimer2);
    idleTimer2 = setInterval(() => {
      const mins = Number(settings.get('idleMinutes', 0)) || 0;
      if (grant && mins > 0 && Date.now() - lastActivity > mins * 60000) stop(`Оператор ничего не делал ${mins} мин, сеанс завершён`);
    }, 15000);
    showBanner();
    globalShortcut.register(KILL_SHORTCUT, () => stop('Сеанс завершён горячей клавишей'));
    log(`Разрешено: ${P.PERMS.filter((k) => g[k]).map((k) => P.PERM_LABELS[k]).join(', ')}. Завершить: Ctrl+Alt+Shift+X`);
    ui.send('host:active', { operatorId: operator.id, remoteIp: operator.ip, granted: g, auto, forceControl });
  }

  // ⚙ → Общее → "Проверять код сверки": the code pops up by itself, "Не совпадает" ends the session
  function maybeAutoSas() {
    if (settings.get('autoSas', false) !== true) return;
    setTimeout(() => {
      if (!grant || !signaling) { log('Код сверки: сеанс уже закончился'); return; }
      const emoji = signaling.sas();
      if (!emoji.length) { log('Код сверки: нет ключа сеанса'); return; }
      log('Код сверки: показан пользователю');
      popups.open('sas', {
        width: 440, height: 360,
        payload: { emoji, operatorId: operator ? operator.id : '' },
        onMessage: (type) => {
          popups.close('sas');
          if (type === 'mismatch') stop('Код сверки не совпал, сеанс завершён. Возможно, между вами кто-то есть');
          return true;
        },
      });
    }, 1200);
  }

  // the page passes a reason when WebRTC itself gave up (it used to say "завершена вами" then too)
  handleMain('host:end', (reason) => { stop(typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : 'Сеанс завершён вами'); return { ok: true }; });

  function stop(reason) {
    if (stopping) return;
    if (!signaling && !tunnel && !grant && !banner) return;
    stopping = true;
    try {
      clearTimeout(idleTimer);
      clearTimeout(resumeTimer);
      require('./sysAudio').stop();
      if (pending) { clearTimeout(pending.timer); pending = null; }
      popups.close('permission');
      popups.close('chat');
      popups.close('consent');
      popups.close('reply');
      gameWindow = null;
      if (clipDir) { clipDir.remove(); clipDir = null; }
      chatLog = [];
      chatFilesOn = false;
      grant = null;
      operator = null;
      history.finish(hist, reason);
      hist = null;
      const s = signaling; signaling = null;
      // tell the operator it is over, or it would keep reconnecting; the tunnel gets a moment to deliver it
      const bye = !!(s && s.operatorSocket);
      // «Сеанс завершён вами / из трея / …» is meant for this side only
      const told = reason && !/^Сеанс завершён/.test(reason) ? String(reason) : 'Пользователь завершил сеанс';
      if (bye) s.sendToOperator({ bye: told.slice(0, 200) });
      s && s.stop();
      const t = tunnel; tunnel = null;
      if (t) { if (bye) setTimeout(() => t.kill(), 500); else t.kill(); }
      { const mw = ui.window(); if (mw && !mw.isDestroyed()) mw.setContentProtection(false); }
      globalShortcut.unregister(KILL_SHORTCUT);
      try { injector.reset(); } catch { /* ignore */ }
      restoreClicks();
      clearInterval(idleTimer2);
      overlay.destroy();
      drawAllowed = false;
      unread = 0;
      store.closeAll().catch(() => {});
      auths.clear();
      closeBanner();
      ui.send('host:ended', reason);
      if (reason) log(reason);
    } finally {
      stopping = false;
    }
  }

  // ---- consent window: only the host user can answer (hidden from capture, operator input is blocked there) ----
  let consentQueue = Promise.resolve();
  function askConsent({ title, text, items = [], extra = '', checks = null, danger = false, timeoutMs = 60000 }) {
    const run = () => new Promise((resolve) => {
      if (!grant) return resolve({ ok: false });
      let done = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); popups.close('consent'); resolve(r); };
      const timer = setTimeout(() => finish({ ok: false }), timeoutMs);
      popups.open('consent', {
        width: 480, height: checks ? Math.min(720, 330 + checks.length * 38) : Math.min(620, 400 + Math.min(items.length, 9) * 22 + (extra ? 50 : 0)),
        payload: { title, text, items: items.slice(0, 8), more: Math.max(0, items.length - 8), extra, checks, danger, timeoutMs, startedAt: Date.now(), operatorId: operator ? operator.id : '' },
        onMessage: (type, data) => {
          if (type !== 'answer' || !data) return false;
          const picked = {};
          if (checks) for (const c of checks) picked[c.key] = !!(data.checks && data.checks[c.key]);
          finish({ ok: data.ok === true, checks: picked });
          return true;
        },
        onClosed: () => finish({ ok: false }),
      });
    });
    const p = consentQueue.then(run, run);
    consentQueue = p.catch(() => {});
    return p;
  }

  // small corner window for an answer without opening the chat (doesn't take focus: games keep it)
  function quickReply(text) {
    if (popups.isOpen('reply')) { popups.send('reply', 'msg', text); return; }
    popups.open('reply', {
      width: 380, height: 230, corner: true, focus: false,
      payload: { title: `Оператор ID ${operator ? operator.id : ''}`, text },
      onMessage: (type, data) => {
        if (type === 'open') { popups.close('reply'); openChat(); return true; }
        if (type !== 'send' || !grant || typeof data !== 'string' || !data.trim()) return false;
        const t = data.slice(0, 2000);
        chatLog.push({ text: t, mine: true });
        ui.send('host:chat-send', t);
        touch();
        return true;
      },
    });
  }

  function openChat() {
    popups.close('reply');
    if (!grant || !operator) return;
    unread = 0;
    bannerState();
    popups.open('chat', {
      width: 380, height: 520, resizable: true, corner: true,
      payload: { operatorId: operator.id, history: chatLog, filesOn: chatFilesOn },
      onMessage: async (type, data) => {
        // a downloaded file (already in Загрузки\Z Admin): show it / save a copy elsewhere, also after the session
        const fileIdOf = (id) => { const e = chatLog.find((x) => x.file && x.file.id === id); return e && e.file.fileId; };
        if (type === 'save' && chatFiles) return !!(await chatFiles.save(fileIdOf(data), popups.win('chat')));
        if (type === 'reveal' && chatFiles) return chatFiles.reveal(fileIdOf(data));
        if (!grant) return false;
        // «Скачать» on the operator's file: only now it is sent
        if (type === 'want' && typeof data === 'string') {
          chatFileUpdate(data, { state: 'receiving', pct: 0, error: '' });
          ui.send('host:chatfile-want', data);
          touch();
          return true;
        }
        if ((type === 'attach' || type === 'attach-path' || type === 'attach-data') && chatFiles) {
          if (!chatFilesOn) throw new Error('У оператора Z Admin старше 0.5.6: файлы в чате недоступны');
          const meta = type === 'attach' ? await chatFiles.pick(popups.win('chat'))
            : type === 'attach-data' ? await chatFiles.addData(data && data.name, data && data.data)
            : await chatFiles.addPath(data);
          if (!meta) return null;
          chatPushFile({ ...meta, mine: true, state: 'offered', pct: 0 });
          ui.send('host:chatfile-send', meta); // the WebRTC data channel lives in the main window
          touch();
          return meta;
        }
        if (type !== 'send' || typeof data !== 'string' || !data.trim()) return false;
        const t = data.slice(0, 2000);
        chatLog.push({ text: t, mine: true });
        ui.send('host:chat-send', t); // the WebRTC data channel lives in the main window
        touch();
        return true;
      },
    });
  }

  // ---- files in the chat, system lines ----
  let chatFilesOn = false; // the operator's Z Admin opened the 'chatfile' channel
  const trimLog = () => { while (chatLog.length > 300) chatLog.shift(); };
  function chatPushFile(file) {
    chatLog.push({ file });
    trimLog();
    if (popups.isOpen('chat')) popups.send('chat', 'file', file);
  }
  function chatFileUpdate(id, patch) {
    const e = chatLog.find((x) => x.file && x.file.id === id);
    if (e) Object.assign(e.file, patch);
    if (popups.isOpen('chat')) popups.send('chat', 'file-update', { id, patch });
  }
  /** something the host user should know even with the chat closed */
  function chatSystem(text) {
    chatLog.push({ sys: text });
    trimLog();
    if (popups.isOpen('chat')) { popups.send('chat', 'sys', text); return; }
    unread = Math.min(99, unread + 1);
    bannerState();
    notify({ title: 'Z Admin', body: text });
  }

  // ---------------- always-on-top banner ----------------

  function showBanner() {
    if (banner) return;
    const { workArea } = screen.getPrimaryDisplay();
    const width = BANNER_WIDTH;
    const w = new BrowserWindow({
      width, height: 60,
      x: Math.round(workArea.x + (workArea.width - width) / 2), y: workArea.y + 8,
      frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, backgroundColor: '#b3261e',
      title: 'Удалённое управление',
      webPreferences: { preload: path.join(preloadDir, 'banner-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, autoplayPolicy: 'no-user-gesture-required' },
    });
    banner = w;
    ui.lockDown(w.webContents);
    w.setContentProtection(true);
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setVisibleOnAllWorkspaces(true);
    w.loadFile(path.join(rendererDir, 'banner.html'));
    w.webContents.on('did-finish-load', () => {
      if (operator && !w.isDestroyed()) w.webContents.send('banner:info', { operatorId: operator.id, sounds: !(settings.get('uiSounds', null) && settings.get('uiSounds').enabled === false) });
      bannerState();
    });
    w.on('closed', () => {
      if (banner === w) { banner = null; stop('Сеанс завершён (баннер закрыт)'); }
    });
  }

  function closeBanner() {
    const w = banner;
    banner = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  return {
    isBusy: active,
    grant: () => grant,
    stop,
    isBannerSender: (wc) => !!banner && !banner.isDestroyed() && wc === banner.webContents,
    bannerChat() { openChat(); },
    bannerVoice(what) { if (what === 'mic') setVoice({ micOff: !hostVoice().micOff }); else setVoice({ spkOff: !hostVoice().spkOff }); },
    togglePen() { if (grant && drawAllowed) overlay.setPen(!overlay.pen); return overlay.pen; },
    /** Collapsed = small red tab at the top edge; it never disappears while a session is live. */
    async setBannerCollapsed(collapsed) {
      if (!banner || banner.isDestroyed()) return false;
      const w = banner;
      const { workArea } = screen.getPrimaryDisplay();
      const width = collapsed ? 250 : BANNER_WIDTH;
      const height = collapsed ? 30 : 60;
      const to = { x: Math.round(workArea.x + (workArea.width - width) / 2), y: workArea.y + (collapsed ? 0 : 8), width, height };
      const from = w.getBounds();
      // smooth resize, slight overshoot at the end (easeOutBack)
      const duration = 320;
      const ease = (t) => { const c = 1.25; return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2; };
      const t0 = Date.now();
      await new Promise((resolve) => {
        const step = () => {
          if (w.isDestroyed()) return resolve();
          const t = Math.min(1, (Date.now() - t0) / duration);
          const k = ease(t);
          const lerp = (a, b) => Math.round(a + (b - a) * k);
          w.setBounds({ x: lerp(from.x, to.x), y: lerp(from.y, to.y), width: Math.max(40, lerp(from.width, to.width)), height: Math.max(20, lerp(from.height, to.height)) });
          if (t < 1) setTimeout(step, 1000 / 60); else resolve();
        };
        step();
      });
      if (w.isDestroyed()) return false;
      w.setBounds(to);
      w.setAlwaysOnTop(true, 'screen-saver');
      return true;
    },
    registerRest() {
      // ---------------- signaling relay ----------------
      handleMain('host:send-signal', (data) => {
        if (!grant || !signaling) return { ok: false };
        if (!data || typeof data !== 'object' || JSON.stringify(data).length > 64 * 1024) return { ok: false };
        const d = require('./steamNet').filterSignal(data, settings);
        if (d) signaling.sendToOperator(d);
        return { ok: true };
      });


      // ---- clipboard (text only) ----
      // Electron 45 may return a Promise here
      handleMain('host:clip-read', async () => { need('clipboard'); return String((await clipboard.readText()) || '').slice(0, 256 * 1024); });
      handleMain('host:clip-write', async (text) => {
        need('clipboard');
        if (typeof text !== 'string' || text.length > 256 * 1024) return false;
        await clipboard.writeText(text);
        return true;
      });

      // rights asked for during the session: the answer comes from the consent window, never from the page
      handleMain('host:ask-more-perms', async (perms) => {
        if (!grant || !Array.isArray(perms)) return null;
        const asked = new Set(perms);
        // a right is offered only if its base right is there already or is asked for in the same request
        const has = (k) => !!grant[k] || asked.has(k);
        const want = [...asked].filter((k) => P.LATER_PERMS.includes(k) && !grant[k] && (!P.PERM_NEEDS[k] || has(P.PERM_NEEDS[k])) && (k !== 'force_control' || has('view_screen')));
        if (!want.length) return null;
        const r = await askConsent({ title: 'Оператор просит дополнительные права', text: 'Отметьте, что разрешить:', checks: want.map((k) => ({ key: k, label: P.PERM_LABELS[k], checked: k !== 'force_control' })) });
        if (!r.ok || !grant || !Object.values(r.checks || {}).some(Boolean)) return null;
        const g = { ...grant };
        for (const k of want) if (r.checks[k]) g[k] = true;
        P.applyNeeds(g);
        if (g.force_control && !forceControl) {
          forceControl = true;
          injector.stopWatch();
          log('Оператор управляет мышью, даже когда вы двигаете свою (вы так разрешили). Завершить: Ctrl+Alt+Shift+X');
        } else if (g.control_input && !grant.control_input && !forceControl) injector.startWatch();
        grant = g;
        bannerState();
        history.addRights(hist, rightsOf(g));
        log(`Добавлены права: ${want.filter((k) => r.checks[k]).map((k) => P.PERM_LABELS[k]).join(', ')}`);
        return g;
      });

      // ---- verification code ----
      handleMain('host:voice-get', () => hostVoice());
      handleMain('host:voice-set', (v) => {
        const patch = {};
        for (const k of ['voice', 'mic']) if (v && Number.isFinite(v[k])) patch[k] = Math.min(2, Math.max(0, v[k]));
        settings.set('hostVoice', { ...hostVoice(), ...patch });
        return true;
      });
      handleMain('host:sas', () => (signaling ? signaling.sas() : []));

      // ---- chat / misc activity from the operator ----
      handleMain('host:activity', () => { if (grant) touch(); return true; });
      // chat lives in its own always-on-top window; messages pass through here
      handleMain('host:chat-incoming', (text) => {
        if (!grant || typeof text !== 'string') return false;
        const t = text.slice(0, 2000);
        chatLog.push({ text: t, mine: false });
        if (chatLog.length > 300) chatLog.shift();
        if (popups.isOpen('chat')) { popups.send('chat', 'msg', t); return true; }
        unread = Math.min(99, unread + 1);
        bannerState();
        quickReply(t);
        return true;
      });
      handleMain('host:open-chat', () => { openChat(); return true; });
      // the operator took a screenshot (only possible with the "Скриншоты" right): the user is told
      handleMain('host:shot', (m) => {
        need('screenshot');
        const w = Math.round(Number(m && m.w) || 0), h = Math.round(Number(m && m.h) || 0);
        log(`Оператор сделал скриншот${w && h ? ` ${w} × ${h}` : ''}`);
        chatSystem('Оператор сделал скриншот вашего экрана');
        return true;
      });
      // files in the chat: progress reported by the main window (the data channel lives there)
      handleMain('host:chatfile-event', (ev) => {
        if (!ev || typeof ev.type !== 'string') return false;
        const id = typeof ev.id === 'string' ? ev.id.slice(0, 32) : '';
        const pct = Math.max(0, Math.min(100, Math.round(Number(ev.pct) || 0)));
        const error = typeof ev.error === 'string' ? ev.error.slice(0, 200) : '';
        switch (ev.type) {
          case 'ready': case 'closed':
            chatFilesOn = ev.type === 'ready' && !!grant;
            if (popups.isOpen('chat')) popups.send('chat', 'files-on', chatFilesOn);
            return true;
          case 'out-progress': chatFileUpdate(id, { state: 'sending', pct }); return true;
          case 'out-sent': chatFileUpdate(id, { state: 'sent', pct: 100 }); return true;
          case 'out-done': chatFileUpdate(id, { state: 'delivered' }); log('Чат: оператор скачал файл'); return true;
          case 'out-failed': chatFileUpdate(id, { state: 'failed', error }); return true;
          case 'in-offer': {
            if (!grant) return false;
            const file = { id, name: String(ev.name || 'файл').slice(0, 200), size: Math.max(0, Number(ev.size) || 0), mine: false, state: 'offered', pct: 0 };
            log(`Чат: оператор прислал файл ${file.name} (${file.size} Б), он скачается, только если вы нажмёте «Скачать»`);
            chatPushFile(file);
            if (!popups.isOpen('chat')) {
              unread = Math.min(99, unread + 1);
              bannerState();
              quickReply(`Оператор прислал файл: ${file.name}. Откройте чат, чтобы скачать его.`);
            }
            touch();
            return true;
          }
          case 'in-begin': chatFileUpdate(id, { state: 'receiving', pct: 0 }); return true;
          case 'in-progress': chatFileUpdate(id, { state: 'receiving', pct }); return true;
          case 'in-done': {
            const saved = typeof ev.saved === 'string' ? ev.saved.slice(0, 600) : '';
            chatFileUpdate(id, { state: 'saved', pct: 100, fileId: typeof ev.fileId === 'string' ? ev.fileId.slice(0, 32) : '', saved });
            return true;
          }
          case 'in-failed': chatFileUpdate(id, { state: 'failed', error }); return true;
          default: return false;
        }
      });
      handleMain('host:chat-unread', (n, preview) => {
        unread = Math.max(0, Math.min(99, Number(n) || 0));
        bannerState();
        const win = ui.window();
        if (typeof preview === 'string' && preview && (!win || !win.isVisible() || !win.isFocused())) {
          notify({ title: 'Сообщение от оператора', body: preview.slice(0, 140) });
        }
        return true;
      });

      // ---- drawing ----
      handleMain('host:draw', (m) => { need('draw'); touch(); return !!overlay.draw(m); });
      // the operator's blue cursor: only shown, it never clicks; the host's own cursor stays theirs
      handleMain('host:ghost', (m) => {
        need('ghost');
        if (!m || m.hide === true || !Number.isFinite(m.x) || !Number.isFinite(m.y)) { overlay.ghostHide(); return true; }
        touch();
        const t = injector.target;
        if (!t || process.platform !== 'win32') return false;
        const x = Math.min(1, Math.max(0, m.x)), y = Math.min(1, Math.max(0, m.y));
        overlay.ghostAt(screen.screenToDipPoint({ x: t.x + x * t.width, y: t.y + y * t.height }));
        return true;
      });
      handleMain('host:point', (m) => {
        need('pointer');
        touch();
        if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return false;
        const x = Math.min(1, Math.max(0, m.x)), y = Math.min(1, Math.max(0, m.y));
        const t = injector.target; // physical rect of what is shared: one monitor, all of them, or a window
        if (t && process.platform === 'win32') overlay.pointAt(screen.screenToDipPoint({ x: t.x + x * t.width, y: t.y + y * t.height }));
        else overlay.point(x, y);
        return true;
      });
      handleMain('host:draw-clear', () => { need('draw'); overlay.clear(); return true; });
      handleMain('host:draw-allow', (on) => {
        need('draw');
        drawAllowed = on === true;
        if (!drawAllowed && overlay.pen) overlay.setPen(false);
        bannerState();
        ui.send('host:draw-allowed', drawAllowed);
        return true;
      });
      handleMain('host:pen', (on) => {
        if (!grant || !drawAllowed) return false;
        overlay.setPen(on === true);
        return overlay.pen;
      });

      handleMain('host:info', async () => {
        if (!grant) throw new Error('Нет активного сеанса');
        return {
          os: `${os.type()} ${os.release()} (${os.arch()})`,
          computerName: os.hostname(),
          ...(await getBuildInfo()), // version + build
          hostId: identity.id,
        };
      });

      // ---------------- screens (button 5 ▾) ----------------
      async function screens() {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
        const displays = screen.getAllDisplays();
        const primaryId = screen.getPrimaryDisplay().id;
        return sources.map((s, i) => {
          const d = displays.find((x) => String(x.id) === String(s.display_id)) || (sources.length === 1 ? screen.getPrimaryDisplay() : displays[i]);
          const phys = d ? screen.dipToScreenRect(null, d.bounds) : null;
          return { id: s.id, name: s.name || `Экран ${i + 1}`, primary: !!d && d.id === primaryId, rect: phys, dip: d ? d.bounds : null };
        });
      }

      // the whole virtual desktop: Chromium's "all screens" source covers every monitor at once
      const unionRect = (rects) => {
        const xs = rects.map((r) => r.x); const ys = rects.map((r) => r.y);
        const x = Math.min(...xs); const y = Math.min(...ys);
        return { x, y, width: Math.max(...rects.map((r) => r.x + r.width)) - x, height: Math.max(...rects.map((r) => r.y + r.height)) - y };
      };

      handleMain('host:list-screens', async () => {
        need('view_screen');
        const list = await screens();
        const out = list.map(({ id, name, primary, rect }) => ({ id, name, primary, width: rect ? rect.width : 0, height: rect ? rect.height : 0 }));
        const rects = list.map((s) => s.rect).filter(Boolean);
        if (rects.length > 1) {
          const u = unionRect(rects);
          out.push({ id: 'all', name: 'Все мониторы', primary: false, width: u.width, height: u.height, all: true });
        }
        return out;
      });

      handleMain('host:select-screen', async (sourceId) => {
        need('view_screen');
        const list = await screens();
        gameWindow = null;
        if (sourceId === 'all' && list.length > 1) {
          const u = unionRect(list.map((s) => s.rect).filter(Boolean));
          injector.setTarget(u);
          overlay.setBounds(unionRect(list.map((s) => s.dip).filter(Boolean)));
          return { id: 'all', captureId: 'screen:-1:0', width: u.width, height: u.height };
        }
        if (typeof sourceId === 'string' && sourceId.startsWith('window:')) {
          const r = require('./gamewin').windowRect(sourceId);
          if (!r) throw new Error('Окно не найдено или свёрнуто');
          const mon = monitorFor(list, r);
          gameWindow = { id: sourceId, monitor: mon };
          injector.setTarget(r);
          overlay.setBounds(screen.screenToDipRect(null, r));
          return { id: sourceId, captureId: mon.id, width: mon.rect.width, height: mon.rect.height, windowId: sourceId, crop: cropIn(mon.rect, r) };
        }
        const s = list.find((x) => x.id === sourceId) || list.find((x) => x.primary) || list[0];
        if (!s) throw new Error('Нет доступных экранов');
        if (s.rect) injector.setTarget(s.rect);
        if (s.dip) overlay.setBounds(s.dip);
        return { id: s.id, width: s.rect ? s.rect.width : 0, height: s.rect ? s.rect.height : 0 };
      });

      // the monitor that holds most of the window
      function monitorFor(list, r) {
        let best = list[0];
        let area = -1;
        for (const s of list) {
          if (!s.rect) continue;
          const w = Math.max(0, Math.min(r.x + r.width, s.rect.x + s.rect.width) - Math.max(r.x, s.rect.x));
          const h = Math.max(0, Math.min(r.y + r.height, s.rect.y + s.rect.height) - Math.max(r.y, s.rect.y));
          if (w * h > area) { area = w * h; best = s; }
        }
        return best;
      }
      // crop rectangle inside the monitor picture, even numbers (video encoders like those)
      function cropIn(m, r) {
        const x = Math.max(0, r.x - m.x) & ~1;
        const y = Math.max(0, r.y - m.y) & ~1;
        const width = Math.min(m.width - x, r.width) & ~1;
        const height = Math.min(m.height - y, r.height) & ~1;
        return { x, y, width: Math.max(16, width), height: Math.max(16, height) };
      }
      // the renderer asks twice a second: the window may move; mouse mapping follows it
      handleMain('host:window-track', async () => {
        need('view_screen');
        if (!gameWindow) return null;
        const r = require('./gamewin').windowRect(gameWindow.id);
        if (!r) return { gone: true };
        injector.setTarget(r);
        overlay.setBounds(screen.screenToDipRect(null, r));
        const list = await screens();
        const mon = monitorFor(list, r);
        return { crop: cropIn(mon.rect, r), monitorId: mon.id, moved: mon.id !== gameWindow.monitor.id };
      });
      handleMain('host:list-windows', async () => { need('view_screen'); return require('./gamewin').listWindows(); });

      // ---------------- "Сведения о ПК" and processes ----------------
      handleMain('host:sysinfo', async () => { need('view_screen'); return require('./sysinfo').systemInfo(); });
      handleMain('host:procs', async () => { need('view_screen'); return require('./sysinfo').processes(); });
      handleMain('host:proc-kill', async (pid) => {
        need('control_input');
        const sys = require('./sysinfo');
        const id = Number(pid);
        const name = await sys.nameOf(id).catch(() => '');
        const r = await askConsent({ title: 'Завершить программу?', text: `Оператор хочет завершить процесс ${name ? '«' + name + '»' : ''} (PID ${id}). Несохранённые данные в нём пропадут.`, danger: true });
        if (!r.ok || !grant) throw new Error('Пользователь не разрешил завершать процесс');
        sys.killProcess(id);
        log(`Процесс ${name || id} завершён по просьбе оператора`);
        return true;
      });

      // ---------------- clipboard: text, images and files ----------------
      const clip = require('./clipstate');

      // computer sound without Z Admin's own sound (the operator's voice played here): main/sysAudio.js
      handleMain('host:sysaudio-start', async () => {
        need('system_audio');
        return require('./sysAudio').start((buf) => ui.send('host:sysaudio-data', buf), log);
      });
      handleMain('host:sysaudio-stop', (id) => { require('./sysAudio').stop(typeof id === 'number' ? id : undefined); return true; });

      handleMain('host:clip-state', (lastSeq) => { need('clipboard'); return clip.clipState(lastSeq); });
      handleMain('host:clip-write-text', (t) => { need('clipboard'); return clip.writeText(t); });
      handleMain('host:clip-write-image', (d) => { need('clipboard'); return clip.writeImage(d); });
      handleMain('host:clip-dir', () => {
        need('clipboard'); need('file_manager');
        if (!clipDir) clipDir = clip.makeClipDir('in');
        return clipDir.path;
      });
      handleMain('host:clip-set-files', async (names) => {
        need('clipboard'); need('file_manager');
        if (!clipDir) return false;
        const paths = clipDir.resolve(names);
        if (!paths.length) return false;
        await require('./winclip').writeFiles(paths);
        log(`Буфер обмена: файлы от оператора (${paths.length}) готовы к вставке`);
        return true;
      });

      // ---------------- input ----------------
      let inputErrorShown = false;
      handleMain('host:input', (msg) => {
        need('control_input');
        touch();
        try {
          injector.handle(msg);
        } catch (err) {
          // say it once instead of failing silently on every mouse move
          if (!inputErrorShown) {
            inputErrorShown = true;
            const text = 'Удалённое управление не работает на этом компьютере: ' + err.message;
            log(text);
            ui.send('host:notice', text);
          }
          throw err;
        }
        return true;
      });

      // ---------------- file manager (button 3), host = remote side ----------------
      const kindLabels = { download: 'скачать с вашего компьютера', upload: 'загрузить на ваш компьютер в папку', delete: 'удалить (в корзину)', rename: 'переименовать' };

      // files that run something when opened: shown first and with a warning
      const RISKY_EXT = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|lnk|url|reg|dll|cpl|jar|appx|msix|iso|img|vhd|vhdx|chm|inf|sys|scf|gadget)$/i;
      const extOf = (n) => (/\.([^.]+)$/.exec(n) || [])[1] || '';

      async function authorize(kind, paths, summary) {
        if (!kindLabels[kind]) throw new Error('Неизвестная операция');
        if (!Array.isArray(paths) || !paths.length || paths.length > 500) throw new Error('Некорректный список');
        const abs = paths.map(absPath);
        const sum = summary && typeof summary === 'object' ? summary : {};
        // upload: the operator says which files come; only those names are accepted afterwards
        let names = null;
        if (kind === 'upload' && Array.isArray(sum.names)) {
          names = sum.names.slice(0, 2000).map((n) => safeName(String(n))); // throws on hidden direction marks, reserved names
        }
        // rename: the new name is shown and enforced (a .jpg could otherwise become .exe unseen)
        const newName = kind === 'rename' && typeof sum.newName === 'string' ? safeName(sum.newName.trim()) : null;
        if (fmConfirm) {
          let items = abs;
          let text = `Оператор хочет ${kindLabels[kind]}:`;
          const extras = [];
          let danger = kind === 'delete';
          if (names) {
            const risky = names.filter((n) => RISKY_EXT.test(n));
            items = [...risky, ...names.filter((n) => !RISKY_EXT.test(n))];
            text = `Оператор хочет загрузить файлы в папку ${abs[0]}:`;
            if (risky.length) {
              danger = true;
              extras.push(`Среди них программы или скрипты (${[...new Set(risky.map((n) => '.' + extOf(n).toLowerCase()))].join(', ')}). Открывайте их, только если доверяете оператору.`);
            }
          } else if (kind === 'upload') {
            extras.push('Имена файлов не переданы: у оператора Z Admin старше 0.5.4.');
          }
          if (newName) {
            items = [`${path.basename(abs[0])}  →  ${newName}`];
            text = `Оператор хочет переименовать в папке ${path.dirname(abs[0])}:`;
            if (extOf(newName).toLowerCase() !== extOf(path.basename(abs[0])).toLowerCase()) {
              extras.push(`Меняется расширение: .${extOf(path.basename(abs[0])) || '(нет)'} → .${extOf(newName) || '(нет)'}`);
              if (RISKY_EXT.test(newName)) danger = true;
            }
          }
          if (Number.isFinite(sum.count)) extras.push(`Всего файлов: ${sum.count}, ${(Number(sum.bytes || 0) / 1048576).toFixed(1)} МБ`);
          const r = await askConsent({ title: 'Менеджер файлов', text, items, extra: extras.join(' '), danger });
          if (!r.ok || !grant) throw new Error('Пользователь отклонил операцию');
        }
        const token = crypto.randomBytes(16).toString('hex');
        auths.set(token, { kind, prefixes: abs, expires: Date.now() + AUTH_TTL_MS, names: names ? new Set(names.map((n) => n.toLowerCase())) : null, newName });
        log(`Файлы: разрешено «${kindLabels[kind]}» ${abs.length === 1 ? abs[0] : P.plural(abs.length, 'объект', 'объекта', 'объектов')}${names ? ': ' + names.slice(0, 20).join(', ') + (names.length > 20 ? ` и ещё ${names.length - 20}` : '') : ''}${newName ? ' → ' + newName : ''}`);
        return { token };
      }

      function getAuth(token, kind, p) {
        const a = auths.get(token);
        if (!a || a.kind !== kind || a.expires < Date.now()) throw new Error('Операция не разрешена пользователем');
        const abs = absPath(p);
        if (!a.prefixes.some((pre) => isInside(abs, pre))) throw new Error('Путь вне разрешённой области');
        return { abs, a };
      }
      const checkAuth = (token, kind, p) => getAuth(token, kind, p).abs;

      const ops = {
        roots: () => store.roots(),
        list: (dir) => store.list(dir),
        authorize: (kind, paths, summary) => authorize(kind, paths, summary),
        openRead: (token, p) => store.openRead(checkAuth(token, 'download', p)),
        read: (hid, offset) => store.read(hid, offset),
        close: (hid) => store.close(hid),
        openWrite: (token, dir, name, size) => {
          const { abs, a } = getAuth(token, 'upload', dir);
          if (a.names && !a.names.has(String(name).toLowerCase())) throw new Error('Этот файл пользователь не разрешал: ' + String(name).slice(0, 80));
          return store.openWrite(abs, name, size);
        },
        write: (hid, offset, bytes) => store.write(hid, offset, bytes),
        finishWrite: async (hid) => {
          const r = await store.finishWrite(hid);
          log(`Файлы: получен ${r.path}`);
          return { name: r.name };
        },
        abortWrite: (hid) => store.close(hid),
        // a new folder used to be created without asking even with "ask before every file operation" on.
        // Subfolders of a folder being uploaded are covered by that upload's permission (no popup each).
        mkdir: async (dir, name) => {
          const abs = absPath(dir);
          const inUpload = [...auths.values()].some((a) => a.kind === 'upload' && a.expires >= Date.now() && a.prefixes.some((pre) => isInside(abs, pre)));
          if (fmConfirm && !inUpload) {
            const r = await askConsent({ title: 'Менеджер файлов', text: 'Оператор хочет создать папку:', items: [path.join(abs, safeName(name))] });
            if (!r.ok || !grant) throw new Error('Пользователь отклонил операцию');
          }
          const made = await store.mkdir(dir, name);
          log(`Файлы: создана папка ${made.path}`);
          return made;
        },
        rename: (token, p, name) => {
          const { abs, a } = getAuth(token, 'rename', p);
          if (a.newName && String(name).trim() !== a.newName) throw new Error('Пользователь разрешал другое имя');
          return store.rename(abs, name);
        },
        trash: async (token, p) => {
          const abs = checkAuth(token, 'delete', p);
          await store.trash(abs);
          log(`Файлы: в корзину ${abs}`);
          return { ok: true };
        },
      };

      handleMain('host:fs', async (op, args) => {
        need('file_manager');
        touch();
        if (!P.FM_OPS.includes(op) || !Array.isArray(args) || args.length > 4) throw new Error('Некорректная операция');
        const r = await ops[op](...args);
        if (op === 'finishWrite') history.countFile(hist, 'up');
        else if (op === 'openRead') history.countFile(hist, 'down');
        return r;
      });

      // trusted operators management (settings dialog)
      handleMain('host:trusted-list', () => Object.entries(settings.get('trustedOperators', {}) || {})
        .map(([fp, v]) => ({ fp, id: v.id, deny: !!v.deny, auto: !v.deny && v.auto !== false, granted: v.granted || {}, at: v.at })));
      // "Подключаться без разрешения" for a remembered or a recent operator
      handleMain('host:trusted-set', ({ fp, id, auto, rights } = {}) => {
        if (typeof fp !== 'string' || !/^[A-Za-z0-9+/=:_-]{8,200}$/.test(fp)) return false;
        const t = { ...(settings.get('trustedOperators', {}) || {}) };
        if (t[fp]) {
          if (t[fp].deny) return false;
          t[fp] = { ...t[fp], auto: auto === true };
        } else {
          if (auto !== true || typeof id !== 'string') return false;
          const granted = {};
          for (const k of P.PERMS) granted[k] = Array.isArray(rights) && rights.includes(k);
          if (!Object.values(granted).some(Boolean)) return false;
          t[fp] = { id: id.slice(0, 40), granted, fmConfirm: true, forceControl: false, auto: true, at: Date.now() };
        }
        settings.set('trustedOperators', t);
        return true;
      });
      // operators that connected to this PC lately (from the session history), not remembered yet
      handleMain('host:recent-operators', () => {
        const t = settings.get('trustedOperators', {}) || {};
        const seen = new Set();
        const out = [];
        for (const e of history.list()) {
          if (e.role !== 'host' || !e.fp || t[e.fp] || seen.has(e.fp)) continue;
          seen.add(e.fp);
          out.push({ fp: e.fp, id: e.peer, at: e.start, rights: e.rights || [] });
          if (out.length >= 8) break;
        }
        return out;
      });
      handleMain('host:trusted-forget', (fp) => {
        const t = { ...(settings.get('trustedOperators', {}) || {}) };
        delete t[fp];
        settings.set('trustedOperators', t);
        return true;
      });
    },
  };
}

module.exports = { createHost };
