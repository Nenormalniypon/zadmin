'use strict';

const { clipboard, screen } = require('electron');
const { OperatorClient } = require('./operatorClient');
const { FileStore } = require('./files');
const P = require('../shared/protocol');
const { createKbHook } = require('./kbhook');
const history = require('./history');

/**
 * Operator role ("Оператор - создание сеанса"). The signaling connection
 * lives here in the main process; the renderer only gets SDP/ICE relayed.
 * The local "My computer" pane of the file manager is only reachable while
 * a session with the file_manager grant is active.
 */
function createOperator({ identity, ui, handleMain, popups, isHostBusy, settings, chatFiles }) {
  let client = null;
  let granted = null;
  const store = new FileStore();
  const kb = createKbHook();
  let hist = null; // this session's history entry
  let hostId = '';
  let conn = null;   // link, password and rights of this session: used again to reconnect
  let relink = null; // { until, tries, timer, client } while the connection is being brought back

  const RESUME_WAIT_MS = 10 * 60 * 1000; // the host waits as long
  const RELINK_EVERY_MS = 3000;
  // answers that mean the session is really over (no point in trying again)
  const FINAL = /^(Неверный пароль|Эта ссылка уже использована|Сеанс больше недействителен|Другая сторона не подтвердила|Не удалось проверить ID|Ответ пользователя не расшифровался|Неверная ссылка|Пароль состоит)/;

  function end(reason, why = '') {
    const live = !!client || !!relink;
    if (relink) {
      clearTimeout(relink.timer);
      const rc = relink.client;
      relink = null;
      if (rc && rc !== client) { rc.removeAllListeners(); rc.close(); }
    }
    conn = null;
    if (popups) popups.close('reply');
    kb.stop();
    compactOff();
    if (hist) { history.finish(hist, reason || why || 'Сеанс завершён'); hist = null; }
    const c = client;
    client = null;
    granted = null;
    store.closeAll().catch(() => {});
    if (c) {
      c.removeAllListeners();
      try { c.sendSignal({ bye: true }); } catch { /* closed already */ } // the host stops waiting for us
      c.close();
    }
    if (live) ui.send('op:ended', reason || null);
  }

  // events of one signaling connection; `mine()` says whether it is still the one in use
  function wire(c, mine) {
    c.on('permission', (g) => {
      if (!mine()) return;
      if (!Object.values(g).some(Boolean)) return end('Пользователь отклонил подключение');
      granted = g;
      if (c.resumed) { // came back after a drop: same session, same window
        if (!c.host || c.host.id !== hostId) return end('После переподключения ответил другой компьютер (другой ID), сеанс завершён');
        if (relink) { clearTimeout(relink.timer); relink = null; }
        client = c;
        ui.send('op:link', { up: true, granted: g });
        return;
      }
      if (!hist) hist = history.start({ role: 'op', peer: hostId, rights: P.PERMS.filter((k) => g[k]) });
      ui.send('op:permission', g);
    });
    c.on('signal', (data) => {
      if (!mine()) return;
      if (data && data.bye) return end(typeof data.bye === 'string' ? data.bye.slice(0, 200) : 'Пользователь завершил сеанс');
      if (!granted) return;
      const d = require('./steamNet').filterSignal(data, settings);
      if (d) ui.send('op:signal', d);
    });
    c.on('closed', (reason) => {
      if (client !== c) return;
      if (granted && conn) lost(); // in the middle of the session: the internet dropped, wait for it
      else end(reason);
    });
  }

  function lost() {
    const c = client;
    client = null;
    if (c) { c.removeAllListeners(); c.close(); }
    kb.stop();
    relink = { until: Date.now() + RESUME_WAIT_MS, tries: 0, timer: null, client: null };
    ui.send('op:link', { up: false, waitMs: RESUME_WAIT_MS });
    tryRelink();
  }
  async function tryRelink() {
    const r = relink;
    if (!r || !conn) return;
    if (Date.now() > r.until) return end('Связь с пользователем не вернулась за 10 минут');
    r.tries += 1;
    const c = new OperatorClient(identity);
    c.resumed = true;
    r.client = c;
    wire(c, () => client === c || (relink === r && r.client === c));
    try {
      const res = await c.connect(conn);
      if (relink !== r) { c.close(); return; }
      if (res.hostId !== hostId) return end('После переподключения ответил другой компьютер (другой ID), сеанс завершён');
      // the host answers with the rights right away ('permission' above)
    } catch (err) {
      c.removeAllListeners();
      c.close();
      if (relink !== r) return;
      if (FINAL.test(err.message)) return end(err.message);
      ui.send('op:link', { up: false, error: err.message, tries: r.tries });
      r.timer = setTimeout(tryRelink, RELINK_EVERY_MS);
    }
  }

  handleMain('op:connect', async ({ link, password, viewOnly } = {}) => {
    if (client || relink) return { ok: false, error: 'Подключение уже идёт' };
    if (isHostBusy()) return { ok: false, error: 'Сначала остановите свой сеанс: одновременно может быть только один' };
    if (chatFiles) await chatFiles.clear(); // files from the last session's chat (kept until now so they could still be saved)

    const requested = { view_screen: true, control_input: !viewOnly, force_control: !viewOnly, file_manager: !viewOnly, clipboard: !viewOnly, voice_chat: !viewOnly, system_audio: true, draw: true, pointer: true, ghost: true, screenshot: true };
    const c = new OperatorClient(identity);
    client = c;
    wire(c, () => client === c); // before connecting: a remembered operator gets its rights right away
    try {
      const lab = settings ? settings.get('lab', null) || {} : {};
      if (settings && /^zsteam:/i.test(String(link || '').trim())) settings.set('steamUsed', true);
      const opts = { link, password, requested, encrypt: lab.encSignal !== false };
      const { hostId: hid, encrypted } = await c.connect(opts);
      if (client === c) conn = opts;
      if (encrypted) ui.send('op:notice', 'Служебный канал зашифрован (AES-256-GCM)');
      hostId = hid;
      if (client !== c) { c.close(); return { ok: false, error: 'Отменено' }; }
      return { ok: true, hostId: hid, myId: identity.id };
    } catch (err) {
      if (client === c) { client = null; c.removeAllListeners(); c.close(); }
      return { ok: false, error: err.message };
    }
  });

  // the remote screen has the keyboard: Win, Alt+Tab etc. go there instead of this PC's Windows
  handleMain('op:kb-capture', (on) => {
    if (!on || !client || !granted || !granted.control_input) return kb.stop();
    return kb.set(true, ui.window(), (k) => ui.send('op:syskey', k));
  });

  // screenshot of the remote screen (made in the page from the video) into my clipboard
  handleMain('op:screenshot', (dataUrl) => {
    if (!client || !granted || !granted.screenshot) return false; // the host's "Скриншоты" right (older hosts: came with view_screen)
    return clip.writeImage(dataUrl, 64 * 1024 * 1024);
  });

  // compact window: small, on top of everything; the old size comes back after.
  // It takes the remote screen's shape (ratio = width/height), so there are no black bars.
  // BrowserWindow.setAspectRatio can't leave out our 28px title bar on Windows (extraSize is macOS only),
  // so the shape is kept by hand while the user drags an edge.
  const PIP_BAR = 28; // the thin title bar in the compact window (styles.css: body.compact --title-h)
  const PIP_MIN_W = 200;
  let beforeCompact = null;
  let pipR = 16 / 9;
  const pipRatio = (r) => (typeof r === 'number' && Number.isFinite(r) && r >= 0.3 && r <= 4 ? r : 16 / 9);
  // new bounds of the same shape; the side opposite the dragged edge stays where it was
  function pipShape(nb, edge) {
    const e = String(edge || 'right');
    let width, height;
    if (e === 'top' || e === 'bottom') { height = Math.max(nb.height, PIP_MIN_W / pipR + PIP_BAR); width = Math.round((height - PIP_BAR) * pipR); }
    else { width = Math.max(nb.width, PIP_MIN_W); height = Math.round(width / pipR) + PIP_BAR; }
    const x = e.includes('left') ? nb.x + nb.width - width : nb.x;
    const y = e.includes('top') ? nb.y + nb.height - height : nb.y;
    return { x, y, width, height };
  }
  function onPipResize(evt, nb, details) {
    if (!beforeCompact) return;
    const w = ui.window();
    if (!w || w.isDestroyed()) return;
    evt.preventDefault();
    w.setBounds(pipShape(nb, details && details.edge));
  }
  function compactOff() {
    const w = ui.window();
    const b = beforeCompact;
    beforeCompact = null;
    if (!b || !w || w.isDestroyed()) return false;
    w.removeListener('will-resize', onPipResize);
    w.setAlwaysOnTop(false);
    w.setMinimumSize(b.min[0], b.min[1]);
    w.setBounds(b.bounds, true);
    if (b.max) w.maximize();
    return false;
  }
  function pipSize(wa) {
    let width = 520, height = Math.round(width / pipR);
    const maxH = Math.min(420, Math.round(wa.height * 0.6));
    if (height > maxH) { height = maxH; width = Math.round(height * pipR); }
    if (height < 160) { height = 160; width = Math.round(height * pipR); }
    return { width, height: height + PIP_BAR };
  }
  handleMain('op:compact', (on, ratio) => {
    const w = ui.window();
    if (!w || w.isDestroyed()) return false;
    if (on !== true || !client) return compactOff();
    pipR = pipRatio(ratio);
    const wa = screen.getDisplayMatching(w.getBounds()).workArea;
    if (beforeCompact) { // already small: the remote screen changed shape; same width, the bottom edge stays put
      const b = w.getBounds();
      const height = Math.round(b.width / pipR) + PIP_BAR;
      w.setBounds({ x: b.x, y: Math.max(wa.y, b.y + b.height - height), width: b.width, height }, true);
      return true;
    }
    if (w.isFullScreen()) w.setFullScreen(false);
    beforeCompact = { bounds: w.getNormalBounds(), max: w.isMaximized(), min: w.getMinimumSize() };
    if (w.isMaximized()) w.unmaximize();
    w.setMinimumSize(PIP_MIN_W, 100);
    const { width, height } = pipSize(wa);
    w.setBounds({ x: wa.x + wa.width - width - 16, y: wa.y + wa.height - height - 16, width, height }, true);
    w.on('will-resize', onPipResize);
    w.setAlwaysOnTop(true, 'floating');
    return true;
  });

  // rights changed during the session (sent by the host over the encrypted DataChannel)
  handleMain('op:update-grant', (g) => {
    if (!client || !granted || !g || typeof g !== 'object') return false;
    const next = P.normalizeGrant(g);
    granted = next;
    history.addRights(hist, P.PERMS.filter((k) => next[k]));
    return true;
  });
  // a message came while Z Admin isn't in front: small corner window to answer right away
  handleMain('op:quick-reply', (text) => {
    if (!client || typeof text !== 'string' || !popups) return false;
    const t = text.slice(0, 2000);
    if (popups.isOpen('reply')) { popups.send('reply', 'msg', t); return true; }
    popups.open('reply', {
      width: 380, height: 230, corner: true, focus: false,
      payload: { title: 'Пользователь', text: t },
      onMessage: (type, data) => {
        if (type === 'open') { popups.close('reply'); ui.focus(); ui.send('op:open-chat'); return true; }
        if (type !== 'send' || !client || typeof data !== 'string' || !data.trim()) return false;
        ui.send('op:chat-send', data.slice(0, 2000)); // the data channel lives in the main window
        return true;
      },
    });
    return true;
  });
  // ---- clipboard: text, images and files ----
  const clip = require('./clipstate');
  let clipDir = null;
  const needClip = () => { if (!client || !granted || !granted.clipboard) throw new Error('Буфер обмена не разрешён'); };
  handleMain('op:clip-state', (lastSeq) => { needClip(); return clip.clipState(lastSeq); });
  handleMain('op:clip-write-text', (t) => { needClip(); return clip.writeText(t); });
  handleMain('op:clip-write-image', (d) => { needClip(); return clip.writeImage(d); });
  handleMain('op:clip-dir', () => {
    needClip();
    if (!clipDir) clipDir = clip.makeClipDir('from-host');
    return clipDir.path;
  });
  handleMain('op:clip-write-files', async (names) => {
    needClip();
    if (!clipDir) return false;
    const paths = clipDir.resolve(names);
    if (!paths.length) return false;
    await require('./winclip').writeFiles(paths);
    return require('./winclip').sequence();
  });
  handleMain('op:sas', () => (client ? client.sas() : []));
  handleMain('op:clip-read', async () => {
    if (!client || !granted || !granted.clipboard) throw new Error('Буфер обмена не разрешён');
    return String((await clipboard.readText()) || '').slice(0, 256 * 1024); // may be a Promise in Electron 45
  });
  handleMain('op:clip-write', async (text) => {
    if (!client || !granted || !granted.clipboard || typeof text !== 'string' || text.length > 256 * 1024) return false;
    await clipboard.writeText(text);
    return true;
  });

  handleMain('op:cancel', () => { end('Отменено'); return true; });
  handleMain('op:disconnect', (reason) => { end(null, typeof reason === 'string' ? reason.slice(0, 200) : ''); return true; });

  handleMain('op:send-signal', (data) => {
    if (!client || !granted) return false;
    if (!data || typeof data !== 'object' || JSON.stringify(data).length > 64 * 1024) return false;
    const d = require('./steamNet').filterSignal(data, settings);
    if (d) client.sendSignal(d);
    return true;
  });

  // local filesystem for the left pane ("Мой компьютер")
  const LOCAL_OPS = ['roots', 'list', 'stat', 'openRead', 'read', 'close', 'openWrite', 'write', 'finishWrite', 'abortWrite', 'mkdir', 'rename', 'trash'];
  handleMain('op:fs', async (op, args) => {
    if (!client || !granted || !granted.file_manager) throw new Error('Менеджер файлов не разрешён в этом сеансе');
    if (!LOCAL_OPS.includes(op) || !Array.isArray(args) || args.length > 4) throw new Error('Некорректная операция');
    if (op === 'abortWrite') return store.close(...args);
    const r = await store[op](...args);
    if (op === 'finishWrite') history.countFile(hist, 'down'); // came from the host
    else if (op === 'openRead') history.countFile(hist, 'up');
    return r;
  });

  return { isBusy: () => !!client || !!relink, grant: () => granted, end };
}

module.exports = { createOperator, PERMS: P.PERMS };
