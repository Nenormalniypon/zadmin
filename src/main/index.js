'use strict';

const { app, BrowserWindow, ipcMain, Menu, nativeImage, session, systemPreferences, shell, dialog, clipboard } = require('electron');
const { createTray } = require('./tray');
const { execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const crypto = require('crypto');
const { Settings } = require('./settings');
const { loadIdentity } = require('./identity');
const { createHost } = require('./host');
const { createOperator } = require('./operator');
const { findCloudflared } = require('./cloudflared');
const { createStorage } = require('./storage');
const tunnels = require('./tunnel');
const { getBuildInfo } = require('./buildInfo');

const RENDERER_DIR = path.join(__dirname, '../renderer');
const PRELOAD_DIR = path.join(__dirname, '../preload');
const INDEX_URL = pathToFileURL(path.join(RENDERER_DIR, 'index.html')).href;
const ICON = path.join(__dirname, '../../assets/icon.ico');
const TRAY_ICON = path.join(__dirname, '../../assets/icon.png');

// automatic tests (test/run.js): files received in the chat go to the test's folder, not to the real Downloads
if (process.env.ZADMIN_E2E) app.setPath('downloads', process.env.ZADMIN_E2E);

// Support log: %APPDATA%\z-admin\zadmin.log (session steps, WebRTC states).
// Only local; no passwords or keys are ever written there.
let logFile = null;
function appLog(line) {
  try {
    if (!logFile) logFile = path.join(app.getPath('userData'), 'zadmin.log');
    try { if (fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old'); } catch { /* none yet */ }
    const t = new Date();
    const stamp = `${t.toLocaleDateString('ru-RU')} ${t.toLocaleTimeString('ru-RU')}.${String(t.getMilliseconds()).padStart(3, '0')}`;
    fs.appendFileSync(logFile, `${stamp} ${String(line).replace(/\s+$/, '')}
`);
  } catch { /* never break the app because of the log */ }
}
// Errors used to show only Electron's "A JavaScript error occurred" box and were lost once closed:
// now the full text goes to the support log, and the box says where to find it.
let lastErrorBox = 0;
function logCrash(kind, err) {
  const text = err && err.stack ? err.stack : String(err);
  appLog(`[ошибка ${kind}] ${text}`);
  return text;
}
process.on('uncaughtException', (err) => {
  const text = logCrash('main', err);
  if (Date.now() - lastErrorBox < 60000) return; // one box a minute at most
  lastErrorBox = Date.now();
  try {
    dialog.showErrorBox('Z Admin: ошибка', `${text.split('\n').slice(0, 6).join('\n')}\n\nПолный текст записан в журнал: %APPDATA%\\z-admin\\zadmin.log (⚙ → Хранилище → «Показать журнал»).`);
  } catch { /* app not ready for a dialog */ }
});
process.on('unhandledRejection', (err) => { logCrash('main, promise', err); });
// The taskbar button ignores WM_SETICON (win.setIcon) and keeps the exe icon.
// It does follow the window's relaunch icon property, so the themed logo is
// written as an .ico (PNG entries) and handed over via setAppDetails. A new
// file name per colour set, otherwise Windows keeps the cached old icon.
function pngIco(img) {
  const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
  const pngs = sizes.map((s) => img.resize({ width: s, height: s, quality: 'best' }).toPNG());
  const head = Buffer.alloc(6 + 16 * sizes.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(sizes.length, 4);
  let off = head.length;
  sizes.forEach((s, i) => {
    const e = 6 + 16 * i;
    head[e] = s >= 256 ? 0 : s;
    head[e + 1] = s >= 256 ? 0 : s;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(pngs[i].length, e + 8);
    head.writeUInt32LE(off, e + 12);
    off += pngs[i].length;
  });
  return Buffer.concat([head, ...pngs]);
}
let lastIcon = null; // { key, ico, win }
let iconKick = 0;
function writeTaskbarIcon(win, key, ico, n) {
  const dir = path.join(app.getPath('userData'), 'icons');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `taskbar-${key}${n ? '-' + n : ''}.ico`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, ico);
  win.setAppDetails({
    // Explorer remembers a taskbar button's icon per app ID until it restarts and never reads a new
    // file for that ID again, so every colour set gets its own ID (same colours: same ID, same icon)
    appId: `dev.zkito.zadmin.${key}`,
    appIconPath: file,
    appIconIndex: 0,
    relaunchCommand: `"${process.execPath}"`,
    relaunchDisplayName: 'Z Admin',
  });
  // Old icons are NOT deleted right away: Windows remembers the taskbar group's icon by its path,
  // and once that file was gone the next start showed a blank page instead of the logo.
  // Only the 10 newest are kept.
  try { fs.utimesSync(file, new Date(), new Date()); } catch { /* ignore */ }
  const old = fs.readdirSync(dir)
    .filter((name) => /^taskbar-[0-9a-f]+(-\d+)?\.ico$/.test(name))
    .map((name) => ({ name, t: fs.statSync(path.join(dir, name)).mtimeMs }))
    .sort((a, b) => b.t - a.t)
    .slice(10);
  for (const { name } of old) {
    try { fs.unlinkSync(path.join(dir, name)); } catch { /* still in use */ }
  }
}
function setTaskbarIcon(win, img) {
  if (process.platform !== 'win32') return;
  try {
    const ico = pngIco(img);
    const key = require('crypto').createHash('sha1').update(ico).digest('hex').slice(0, 12);
    if (lastIcon && lastIcon.key === key && lastIcon.win === win) return;
    const first = !lastIcon;
    writeTaskbarIcon(win, key, ico, 0);
    lastIcon = { key, ico, win };
    // the colours changed while the window is open: Windows doesn't read the icon of an existing
    // taskbar button again, so the button is taken off the taskbar and put back (it reads it then)
    if (!first && win.isVisible()) {
      win.setSkipTaskbar(true);
      setTimeout(() => { if (!win.isDestroyed()) win.setSkipTaskbar(false); }, 60);
    }
    // first start: the taskbar button may still be settling (window shown late, launcher just finished),
    // so the icon is handed over once more a bit later under a new file name
    if (first) setTimeout(() => kickTaskbarIcon(win), 2500);
  } catch (err) { appLog('taskbar icon: ' + (err && err.message)); }
}
// the same icon again under a new file name: Windows caches icons by path and may skip a repeated one
function kickTaskbarIcon(win) {
  if (process.platform !== 'win32' || !lastIcon || !win || win.isDestroyed()) return;
  try { writeTaskbarIcon(win, lastIcon.key, lastIcon.ico, ++iconKick); } catch (err) { appLog('taskbar icon: ' + (err && err.message)); }
}
// ⚙ "Проверить микрофон":the mic is allowed only while the user runs that test
let micTestUntil = 0;
function main() {
  appLog(`--- Z Admin ${app.getVersion()} запущен`);
  let mainWindow = null;
  let tray = null;
  let quitting = false;
  let hostBusy = () => false;
  let opBusy = () => false;
  let settings;
  let identity;

  const ui = {
    window: () => mainWindow,
    send: (ch, data) => {
      if (tray) {
        if (ch === 'host:status' && data && data.stage === 'ready') tray.setStatus('ожидание оператора');
        if (ch === 'host:active') tray.setStatus(`идёт сеанс с ID ${data.operatorId}`);
        if (ch === 'host:ended') tray.setStatus('');
      }
      if (ch === 'host:notice') appLog('[хост] ' + String(data).slice(0, 2000));
      if (ch === 'host:ended' || ch === 'op:ended') appLog(`[${ch}] ${data || ''}`);
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ch, data);
    },
    focus: () => {
      if (!mainWindow) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    },
    lockDown,
  };

  function lockDown(wc) {
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', (e) => e.preventDefault());
    wc.on('will-redirect', (e) => e.preventDefault());
    wc.on('will-attach-webview', (e) => e.preventDefault());
    if (app.isPackaged) wc.on('devtools-opened', () => wc.closeDevTools());
  }

  /** IPC only from the top frame of our own main window. */
  function handleMain(channel, fn) {
    ipcMain.handle(channel, (evt, ...args) => {
      if (!mainWindow || evt.sender !== mainWindow.webContents || !evt.senderFrame || evt.senderFrame !== mainWindow.webContents.mainFrame || evt.senderFrame.url !== INDEX_URL) {
        throw new Error('forbidden');
      }
      return fn(...args);
    });
  }

  app.on('second-instance', () => ui.focus());

  app.whenReady().then(() => {
    setTimeout(() => getBuildInfo(), 1500); // hash this build in the background, peers compare it
    // errors in the other windows (popups, banner, overlay) and crashed pages go to the support log too;
    // the main window logs its console errors itself (see createWindow)
    app.on('web-contents-created', (_e, wc) => {
      wc.on('console-message', (ev) => {
        if (mainWindow && wc === mainWindow.webContents) return;
        if (ev.level === 'error') appLog(`[ошибка окна ${String(wc.getURL()).split('/').pop().slice(0, 40)}] ${String(ev.message || '').slice(0, 2000)}`);
      });
      wc.on('render-process-gone', (_ev, d) => appLog(`[окно упало ${String(wc.getURL()).split('/').pop().slice(0, 40)}] ${d && d.reason} (код ${d && d.exitCode})`));
    });
    Menu.setApplicationMenu(null); // no Alt-menu, no Ctrl+R reload while playing remotely
    settings = new Settings();
    // ⚙ «Всегда с правами администратора»: a normal start hands over to the elevated task and quits
    if (settings.get('alwaysAdmin', false) === true && !isAdmin()) {
      if (require('./adminTask').relaunchElevatedSync()) {
        appLog('запуск через задачу администратора');
        quitting = true;
        app.releaseSingleInstanceLock();
        app.quit();
        return;
      }
      appLog('задача администратора не запустилась, работаем без прав администратора');
    }
    require('./startMenu').initStartMenu(appLog);
    identity = loadIdentity(settings);

    let host;
    let operator;
    // Capture/mic permissions exist ONLY while the matching right is granted in a live session.
    const ALWAYS = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock', 'keyboardLock', 'speaker-selection']);
    const isMain = (wc) => !!mainWindow && wc === mainWindow.webContents;
    const allowed = (permission, details = {}) => {
      if (ALWAYS.has(permission)) return true;
      const hg = host && host.grant();
      const og = operator && operator.grant();
      if (permission === 'display-capture') return !!hg && (hg.view_screen || hg.system_audio);
      if (permission === 'media') {
        const types = details.mediaTypes || [];
        if (types.includes('video')) return false; // no webcam, ever
        return !!((hg && hg.voice_chat) || (og && og.voice_chat)) || Date.now() < micTestUntil;
      }
      return false;
    };
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => cb(isMain(wc) && allowed(permission, details)));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => isMain(wc) && (ALWAYS.has(permission) || permission === 'media' || permission === 'display-capture'));
    session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
      // the renderer has no business talking to the network at all
      cb({ cancel: !/^(file|devtools|data|blob):/i.test(details.url) });
    });

    // the main window reports the theme it resolved (wallpaper colour etc.), popups reuse it
    let resolvedTheme = null;
    const popups = require('./popups').createPopups({ preloadDir: PRELOAD_DIR, rendererDir: RENDERER_DIR, lockDown, getTheme: () => resolvedTheme });
    handleMain('app:theme-resolved', (t) => {
      if (!t || typeof t !== 'object') return false;
      const pick = (v, re) => (typeof v === 'string' && re.test(v) ? v : undefined);
      resolvedTheme = {
        scheme: pick(t.scheme, /^(auto|light|dark)$/), variant: pick(t.variant, /^[a-z-]{3,20}$/),
        contrast: pick(t.contrast, /^[a-z-]{3,20}$/), color: pick(t.color, /^#[0-9a-f]{6}$/i), dark: t.dark === true,
        style: t.style === 'xp' ? 'xp' : 'm3', // popups follow the main window's style
      };
      popups.broadcastTheme();
      return true;
    });
    // files sent through the chat (both roles); leftovers of a crashed session are wiped at start
    const chatFiles = require('./chatFiles').createChatFiles({ userData: app.getPath('userData'), log: appLog });
    chatFiles.clear();
    const inSession = () => (host && host.isBusy()) || (operator && operator.isBusy());
    const cf = (fn) => (...args) => { if (!inSession()) throw new Error('Нет активного сеанса'); return fn(...args); };
    handleMain('chatfile:pick', cf(() => chatFiles.pick(mainWindow)));
    handleMain('chatfile:add-path', cf((p) => chatFiles.addPath(p)));
    handleMain('chatfile:add-data', cf((name, data) => chatFiles.addData(name, data)));
    handleMain('chatfile:read', cf((id, off, len) => chatFiles.read(id, off, len)));
    handleMain('chatfile:in-begin', cf((m) => chatFiles.inBegin(m)));
    handleMain('chatfile:in-chunk', cf((id, data) => chatFiles.inChunk(id, data)));
    handleMain('chatfile:in-end', cf((id) => chatFiles.inEnd(id)));
    handleMain('chatfile:in-abort', (id) => chatFiles.inAbort(id));
    handleMain('chatfile:save', (id) => chatFiles.save(id, mainWindow));
    handleMain('chatfile:reveal', (id) => chatFiles.reveal(id));

    host = createHost({
      settings, identity, ui, handleMain, popups, chatFiles,
      isOperatorBusy: () => operator.isBusy(),
      rendererDir: RENDERER_DIR, preloadDir: PRELOAD_DIR,
    });
    operator = createOperator({ identity, ui, handleMain, popups, isHostBusy: () => host.isBusy(), settings, chatFiles });
    host.registerRest();
    createStorage({ handleMain, settings, isSessionActive: () => host.isBusy() || operator.isBusy() });
    // ⚙ → Информация → «Проверить обновления»: releases of the public GitHub repo
    require('./updater').createUpdater({
      handleMain,
      appLog,
      settings,
      send: (ch, data) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ch, data); },
      isBusy: () => host.isBusy() || operator.isBusy(),
      quitForUpdate: () => { app.releaseSingleInstanceLock(); quitting = true; app.quit(); },
    });

    ipcMain.handle('banner:end', (evt) => {
      if (!host.isBannerSender(evt.sender)) throw new Error('forbidden');
      host.stop('Сессия завершена кнопкой на баннере');
      return true;
    });
    ipcMain.handle('banner:chat', (evt) => {
      if (!host.isBannerSender(evt.sender)) throw new Error('forbidden');
      host.bannerChat();
      return true;
    });
    ipcMain.handle('banner:pen', (evt) => {
      if (!host.isBannerSender(evt.sender)) throw new Error('forbidden');
      return host.togglePen();
    });
    ipcMain.handle('banner:collapse', (evt, collapsed) => {
      if (!host.isBannerSender(evt.sender)) throw new Error('forbidden');
      return host.setBannerCollapsed(collapsed === true);
    });

    hostBusy = () => host.isBusy();
    opBusy = () => operator.isBusy();
    registerAppIpc();
    createWindow();

    tray = createTray({
      iconPath: TRAY_ICON,
      showWindow: () => ui.focus(),
      isHostBusy: () => host.isBusy(),
      endHostSession: () => host.stop('Сессия завершена из трея'),
      quit: () => { quitting = true; app.quit(); },
      popups,
      getId: () => identity.id,
      version: app.getVersion(),
    });

    app.on('before-quit', () => { quitting = true; });
    app.on('window-all-closed', () => {
      host.stop('Приложение закрыто');
      operator.end(null);
      app.quit();
    });
    app.on('will-quit', () => tray && tray.destroy());
  });

  function createWindow() {
    mainWindow = new BrowserWindow({
      width: 1180,
      height: 780,
      minWidth: 900,
      minHeight: 620,
      backgroundColor: '#141218',
      icon: fs.existsSync(ICON) ? ICON : undefined,
      title: 'Z Admin',
      // own title bar (M3 buttons in the page); Windows keeps the resize edges, snapping and shadow
      titleBarStyle: 'hidden',
      webPreferences: {
        preload: path.join(PRELOAD_DIR, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
        backgroundThrottling: false, // keep streaming while minimized
        autoplayPolicy: 'no-user-gesture-required', // UI sounds work from the first hover
      },
    });
    lockDown(mainWindow.webContents);
    // renderer lines tagged [operator]/[host]/[rtc] go to the support log too
    mainWindow.webContents.on('console-message', (e) => {
      const msg = String(e.message || '');
      if (/^\[(operator|host|rtc)\]/.test(msg) || e.level === 'error') appLog(msg.slice(0, 2000));
    });
    mainWindow.loadURL(INDEX_URL);
    // closing the window hides it to the tray (setting, on by default); "Выход" in the tray quits
    mainWindow.on('close', (e) => {
      if (quitting || settings.get('closeToTray', true) === false || !tray) return;
      e.preventDefault();
      // a short fade first, then into the tray
      const w = mainWindow;
      if (!w.isVisible() || w.isMinimized()) { w.hide(); tray.hintOnce(); return; }
      w.webContents.send('app:win-anim', 'out');
      setTimeout(() => { if (!w.isDestroyed()) { w.hide(); tray.hintOnce(); } }, 170);
    });
    mainWindow.on('show', () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('app:win-anim', 'in');
      kickTaskbarIcon(mainWindow); // back from the tray: a new taskbar button, give it the themed icon again
    });
    mainWindow.on('closed', () => { mainWindow = null; });
    const winState = () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('app:win-state', { max: mainWindow.isMaximized(), focused: mainWindow.isFocused(), full: mainWindow.isFullScreen() });
    };
    for (const ev of ['maximize', 'unmaximize', 'focus', 'blur', 'enter-full-screen', 'leave-full-screen', 'enter-html-full-screen', 'leave-html-full-screen', 'restore']) mainWindow.on(ev, winState);
    mainWindow.webContents.on('did-finish-load', winState);
  }

  // ---- administrator rights (Windows blocks input into elevated windows otherwise) ----
  let adminCache = null;
  function isAdmin() {
    if (process.platform !== 'win32') return false;
    if (adminCache !== null) return adminCache;
    try {
      const koffi = require('koffi');
      adminCache = !!koffi.load('shell32.dll').func('__stdcall', 'IsUserAnAdmin', 'bool', [])();
    } catch { adminCache = false; }
    return adminCache;
  }

  const TURN_URL = /^turns?:[^\s,]{3,200}$/i;
  const IDLE_CHOICES = [0, 5, 15, 30, 60];

  function registerAppIpc() {
    // ⚙ → Информация → «Лицензия»: our license, then the third-party notices (both are packed with the app)
    handleMain('app:license', () => {
      // src/main -> the app root (the project folder, or the root of app.asar in the built exe)
      const read = (f) => { try { return fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8'); } catch { return ''; } };
      return [read('NOTICE.txt'), read('LICENSE'), read('THIRD-PARTY-NOTICES.txt')].filter(Boolean).join('\n\n');
    });
    // a Z Admin link (and password) a friend sent and that is now in this PC's clipboard.
    // Only a valid link is handed to the page, never the rest of the clipboard.
    handleMain('app:clip-link', async () => {
      if (hostBusy() || opBusy()) return null;
      const text = String((await clipboard.readText()) || '').slice(0, 4000);
      const { parseLink } = require('./operatorClient');
      const link = (text.match(/\b(?:https|ws|zsteam):\/\/[^\s"'<>]+/gi) || []).find((u) => parseLink(u.replace(/[).,;]+$/, '')));
      if (!link) return null;
      const pw = (text.match(/Пароль:\s*([A-Za-z0-9-]{6,40})/i) || text.match(/\b([A-Z0-9]{4}(?:-[A-Z0-9]{4}){2,5})\b/) || [])[1] || null;
      return { link: link.replace(/[).,;]+$/, ''), password: pw };
    });
    // title bar buttons
    handleMain('app:win', (action) => {
      const w = mainWindow;
      if (!w || w.isDestroyed()) return false;
      if (action === 'min') w.minimize();
      else if (action === 'max') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
      else if (action === 'close') w.close();
      return w.isMaximized();
    });
    // compact main screen (⚙ → Оформление → Главный экран): a small window like old remote-help utilities.
    // The normal size comes back for a remote session and when the option is turned off.
    let beforeHomeCompact = null;
    handleMain('app:home-compact', (on) => {
      const w = mainWindow;
      if (!w || w.isDestroyed()) return false;
      if (on === true) {
        if (beforeHomeCompact) return true;
        beforeHomeCompact = { bounds: w.getNormalBounds(), max: w.isMaximized() };
        if (w.isMaximized()) w.unmaximize();
        w.setMinimumSize(720, 470);
        const b = w.getBounds();
        w.setBounds({ x: b.x + Math.round((b.width - 720) / 2), y: b.y + Math.round((b.height - 470) / 2), width: 720, height: 470 });
        // a fixed size, like old utilities: no resizing, no maximize (also not by double-clicking the title)
        w.setResizable(false);
        w.setMaximizable(false);
        return true;
      }
      if (!beforeHomeCompact) return false;
      const prev = beforeHomeCompact;
      beforeHomeCompact = null;
      w.setResizable(true);
      w.setMaximizable(true);
      w.setMinimumSize(900, 620);
      w.setBounds(prev.bounds);
      if (prev.max) w.maximize();
      return true;
    });
    handleMain('app:is-admin', () => isAdmin());
    // «Всегда с правами администратора» (Task Scheduler task, one UAC prompt to switch it on or off)
    const adminTask = require('./adminTask');
    if (settings.get('alwaysAdmin', false) === true && isAdmin()) {
      adminTask.keepCurrent().then((s) => { if (s !== 'ok') appLog('задача администратора: ' + s); }).catch((err) => appLog('задача администратора: ' + err.message));
    }
    handleMain('app:always-admin-get', async () => ({ on: settings.get('alwaysAdmin', false) === true, task: (await adminTask.query()) !== null, admin: isAdmin() }));
    handleMain('app:always-admin-set', async (on) => {
      try {
        if (on === true) {
          await adminTask.create(isAdmin());
          settings.set('alwaysAdmin', true);
        } else {
          await adminTask.remove(isAdmin());
          settings.set('alwaysAdmin', false);
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    });
    // switched on in a copy without rights: start the elevated one right away (no UAC now)
    handleMain('app:always-admin-relaunch', () => {
      if (isAdmin() || hostBusy() || opBusy()) return false;
      app.releaseSingleInstanceLock();
      if (!adminTask.relaunchElevatedSync()) { app.requestSingleInstanceLock(); return false; }
      setTimeout(() => { quitting = true; app.quit(); }, 200);
      return true;
    });
    handleMain('app:restart-admin', () => new Promise((resolve) => {
      if (isAdmin()) return resolve({ ok: false, error: 'Z Admin уже запущен с правами администратора' });
      if (hostBusy() || opBusy()) return resolve({ ok: false, error: 'Сначала завершите текущий сеанс' });
      const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
      const args = app.isPackaged ? [] : [app.getAppPath()];
      const cmd = `Start-Process -FilePath ${q(process.execPath)}${args.length ? ' -ArgumentList ' + args.map((a) => q('"' + a + '"')).join(',') : ''} -Verb RunAs`;
      const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      app.releaseSingleInstanceLock(); // let the elevated copy start
      execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true }, (err) => {
        if (err) {
          app.requestSingleInstanceLock();
          return resolve({ ok: false, error: 'Запуск от администратора отменён' });
        }
        resolve({ ok: true });
        setTimeout(() => { quitting = true; app.quit(); }, 300);
      });
    }));

    // Steam tunnel: where this side's WebRTC can reach the other side through Steam (null = not a Steam session)
    handleMain('app:steam-relay', async (role) => {
      const steamNet = require('./steamNet');
      if (!steamNet.active()) return null;
      const r = await steamNet.relayInfo(role === 'host' || role === 'operator' ? role : undefined);
      return r && { ...r, only: steamNet.steamOnly(settings) };
    });
    handleMain('app:ice-servers', () => {
      const list = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];
      const t = settings.get('turn', null);
      if (t && t.enabled && Array.isArray(t.urls) && t.urls.length) list.push({ urls: t.urls, username: t.username || '', credential: t.credential || '' });
      return list;
    });
    handleMain('app:turn-get', () => {
      const t = settings.get('turn', null) || {};
      return { enabled: !!t.enabled, urls: Array.isArray(t.urls) ? t.urls.join(', ') : '', username: t.username || '', credential: t.credential || '' };
    });
    handleMain('app:turn-set', (t) => {
      if (!t || typeof t !== 'object') return { ok: false, error: 'Некорректные данные' };
      const urls = String(t.urls || '').split(/[\s,]+/).filter(Boolean);
      if (t.enabled && (!urls.length || urls.length > 5 || !urls.every((u) => TURN_URL.test(u)))) {
        return { ok: false, error: 'Адрес должен начинаться с turn: или turns:, например turn:example.com:3478' };
      }
      const clip = (v) => String(v || '').slice(0, 256);
      settings.set('turn', { enabled: !!t.enabled, urls, username: clip(t.username), credential: clip(t.credential) });
      return { ok: true };
    });
    handleMain('app:idle-get', () => settings.get('idleMinutes', 0));
    handleMain('app:idle-set', (m) => {
      const v = Number(m);
      if (!IDLE_CHOICES.includes(v)) return false;
      settings.set('idleMinutes', v);
      return true;
    });
    handleMain('app:relaunch', () => {
      if (hostBusy() || opBusy()) return { ok: false, error: 'Сначала завершите текущий сеанс' };
      app.releaseSingleInstanceLock(); // the new copy must not lose the lock race to this one
      app.relaunch({ args: process.argv.slice(1).filter((a) => a !== '--zadmin-relaunch').concat('--zadmin-relaunch') });
      quitting = true;
      setTimeout(() => app.quit(), 100);
      return { ok: true };
    });
    handleMain('app:audio-get', () => {
      const v = settings.get('audioDevices', null) || {};
      return { mic: typeof v.mic === 'string' ? v.mic : '', speaker: typeof v.speaker === 'string' ? v.speaker : '', processing: v.processing !== false };
    });
    handleMain('app:audio-set', (v) => {
      if (!v || typeof v !== 'object') return false;
      const id = (x) => (typeof x === 'string' && x.length <= 256 ? x : '');
      settings.set('audioDevices', { mic: id(v.mic), speaker: id(v.speaker), processing: v.processing !== false });
      return true;
    });
    // only this one fixed address, never a URL from the page
    handleMain('app:open-telegram', () => { shell.openExternal('https://t.me/zkito'); return true; });
    handleMain('app:open-log', () => {
      const f = path.join(app.getPath('userData'), 'zadmin.log');
      if (fs.existsSync(f)) shell.showItemInFolder(f); else shell.openPath(app.getPath('userData'));
      return true;
    });
    handleMain('app:mic-test', (on) => {
      micTestUntil = on === true ? Date.now() + 60 * 1000 : 0; // never longer than a minute
      return true;
    });
    handleMain('app:sounds-get', () => {
      const v = settings.get('uiSounds', null);
      return { enabled: v ? v.enabled !== false : true, volume: v && Number.isFinite(v.volume) ? v.volume : 0.7, events: v ? v.events !== false : true };
    });
    handleMain('app:sounds-set', (v) => {
      if (!v || typeof v !== 'object') return false;
      settings.set('uiSounds', { enabled: v.enabled === true, volume: Math.max(0, Math.min(1, Number(v.volume) || 0)), events: v.events !== false });
      return true;
    });
    // ⚙ → Экспериментальное (operator side)
    handleMain('app:history', () => require('./history').list());
    handleMain('app:history-clear', () => { require('./history').clear(); return true; });
    handleMain('app:lab-get', () => {
      const v = settings.get('lab', null) || {};
      return { opus: v.opus === true, av1: v.av1 === true, game: v.game === true, encSignal: v.encSignal !== false, steamOnly: v.steamOnly === true }; // encryption: on by default since 0.5.4
    });
    handleMain('app:lab-set', (v) => {
      if (!v || typeof v !== 'object') return false;
      settings.set('lab', { opus: v.opus === true, av1: v.av1 === true, game: v.game === true, encSignal: v.encSignal === true, steamOnly: v.steamOnly === true });
      return true;
    });
    // ⚙ → Общее: show the verification code at the start of every session and ask to compare it
    handleMain('app:autosas-get', () => settings.get('autoSas', false) === true);
    handleMain('app:autosas-set', (on) => { settings.set('autoSas', on === true); return true; });
    handleMain('app:tray-get', () => settings.get('closeToTray', true) !== false);
    handleMain('app:tray-set', (on) => { settings.set('closeToTray', on === true); return true; });
    // themed logo rendered by the page -> window, taskbar and tray icon
    handleMain('app:set-icon', (dataUrl) => {
      if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length > 1024 * 1024) return false;
      const img = nativeImage.createFromDataURL(dataUrl);
      const { width, height } = img.getSize();
      if (img.isEmpty() || width > 512 || height > 512) return false;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setIcon(img);
        setTaskbarIcon(mainWindow, img);
      }
      if (tray) tray.setImage(img);
      writeIfChanged(path.join(app.getPath('userData'), 'launcher-logo.png'), img.toPNG());
      return true;
    });
    // colours and logo for the portable launcher's unpacking window (launcher/src/ui.rs reads them)
    function writeIfChanged(file, data) {
      try {
        if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), Buffer.from(data)) === 0) return;
        fs.writeFileSync(file, data);
      } catch { /* not important */ }
    }
    handleMain('app:launcher-colors', (c) => {
      const keys = ['surface', 'outline', 'text', 'text2', 'primary', 'track', 'hover'];
      if (!c || typeof c !== 'object' || !keys.every((k) => /^#[0-9a-fA-F]{6}$/.test(String(c[k])))) return false;
      writeIfChanged(path.join(app.getPath('userData'), 'launcher-colors.txt'), keys.map((k) => `${k}=${c[k]}`).join('\n') + '\n');
      return true;
    });
    // in-app navigation is blocked (will-navigate), so the page asks main to reload it
    handleMain('app:reload', () => { setTimeout(() => mainWindow && mainWindow.webContents.reload(), 50); return true; });
    handleMain('app:onboarded-get', () => settings.get('onboarded', false) === true);
    handleMain('app:onboarded-set', () => { settings.set('onboarded', true); return true; });
    handleMain('app:tunnels', () => ({ list: tunnels.providerList(), selected: tunnels.PROVIDERS[settings.get('tunnel')] ? settings.get('tunnel') : 'cloudflare' }));
    // ⚙ → Туннели: what each one needs, install / remove
    const tunnelTools = require('./tunnelTools').createTunnelTools({ userData: app.getPath('userData') });
    let tunnelJob = null;
    handleMain('tunnels:status', () => tunnelTools.status());
    handleMain('tunnels:install', async (id) => {
      if (tunnelJob) throw new Error('Уже идёт установка, подождите');
      tunnelJob = id;
      try {
        await tunnelTools.install(String(id), (pct) => ui.send('tunnels:progress', { id, pct }));
        appLog(`туннель ${id}: установлен`);
        return tunnelTools.status();
      } finally { tunnelJob = null; }
    });
    handleMain('tunnels:remove', async (id) => {
      if (hostBusy()) throw new Error('Сначала остановите сессию');
      await tunnelTools.remove(String(id));
      appLog(`туннель ${id}: удалён`);
      return tunnelTools.status();
    });
    // Steam tunnel: start Steam networking early, so the certificate and Valve's keys are ready by the time someone connects
    function warmSteam() {
      setTimeout(() => {
        try { const s = require('./steamNet'); s.ensure(); s.ready().catch(() => {}); } catch (err) { appLog('[steam] ' + err.message); }
      }, 0);
    }
    const steamNet = require('./steamNet');
    steamNet.setLog((s) => appLog(s)); // both roles (the DLL itself loads only when Steam is used)
    steamNet.setPop(settings.get('steamPop', '')); // applied when Steam starts
    // Steam on at start: the Steam tunnel is chosen, or this PC once used Steam (then it can receive invites)
    if (settings.get('tunnel') === 'steam' || settings.get('steamUsed', false) === true) warmSteam();
    const steamCall = (fn) => async (...args) => {
      try { const r = await fn(...args); settings.set('steamUsed', true); return { ok: true, ...((r && typeof r === 'object' && !Array.isArray(r)) ? r : { value: r }) }; } catch (err) { return { ok: false, error: err.message }; }
    };
    handleMain('steam:pops', steamCall(async () => ({ list: await steamNet.pops(), selected: settings.get('steamPop', '') })));
    handleMain('steam:pop-set', steamCall((code) => {
      const c = typeof code === 'string' ? code : '';
      if (!steamNet.setPop(c)) throw new Error('Steam не дал выбрать этот сервер');
      settings.set('steamPop', c);
      return {};
    }));
    handleMain('steam:friends', steamCall(() => ({ list: steamNet.friends() })));
    const ownSteamLink = (link) => {
      const me = steamNet.ensure();
      const { parseLink } = require('./operatorClient');
      const m = parseLink(link);
      if (!m || m[0] !== 'steam' || m[1] !== me.steamId) throw new Error('Сначала запустите сессию через туннель Steam');
    };
    handleMain('steam:invite', steamCall(({ friend, link, password } = {}) => {
      ownSteamLink(link);
      if (!steamNet.invite(String(friend), link, String(password || ''))) throw new Error('Steam не отправил приглашение');
      return {};
    }));
    // operator: a friend's invite was accepted in Steam -> show it here
    steamNet.onInvite((inv) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (!mainWindow.isVisible()) mainWindow.show();
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.webContents.send('op:steam-invite', inv);
      }
    });
    handleMain('app:tunnel-set', (id) => {
      if (!tunnels.PROVIDERS[id]) return false;
      settings.set('tunnel', id);
      if (id === 'steam') warmSteam();
      return true;
    });

    handleMain('app:info', async () => ({
      myId: identity.id,
      ...(await getBuildInfo()), // version + build
      platform: process.platform,
      cloudflaredReady: !!(await findCloudflared(path.join(app.getPath('userData'), 'bin'))),
    }));

    const THEME_KEYS = {
      scheme: ['auto', 'light', 'dark'],
      variant: ['tonal-spot', 'vibrant', 'expressive', 'fidelity', 'content', 'rainbow', 'fruit-salad', 'neutral', 'monochrome'],
      contrast: ['standard', 'medium', 'high'],
      source: ['wallpaper', 'accent', 'preset', 'custom', 'mono', 'image'],
      bg: ['none', 'image'],            // own wallpaper behind the app
      style: ['m3', 'xp'],              // test version: Material 3 Expressive or Windows XP
      layout: ['normal', 'compact'],    // test version: main screen normal or compact (like old remote-help utilities)
      bgFit: ['fill', 'fit', 'stretch', 'center', 'tile'], // like Windows: Заполнение, По размеру, Растянуть, По центру, Замостить
    };
    handleMain('app:theme-get', () => settings.get('theme', null));
    handleMain('app:theme-set', (t) => {
      if (!t || typeof t !== 'object') return false;
      const clean = {};
      for (const [k, allowed] of Object.entries(THEME_KEYS)) if (allowed.includes(t[k])) clean[k] = t[k];
      if (typeof t.color === 'string' && /^#[0-9a-f]{6}$/i.test(t.color)) clean.color = t.color;
      if (Number.isFinite(Number(t.bgDim))) clean.bgDim = Math.max(0, Math.min(85, Math.round(Number(t.bgDim))));
      if (Number.isFinite(Number(t.bgBlur))) clean.bgBlur = Math.max(0, Math.min(40, Math.round(Number(t.bgBlur))));
      // the part of the wallpaper that is shown (⚙ → Оформление → «Изменить»), fractions of the picture
      const c = t.bgCrop;
      if (c && typeof c === 'object' && ['x', 'y', 'w', 'h'].every((k) => Number.isFinite(Number(c[k])))) {
        const f = (v) => Math.round(Math.max(0, Math.min(1, Number(v))) * 10000) / 10000;
        const w = Math.max(0.02, f(c.w)), h = Math.max(0.02, f(c.h));
        clean.bgCrop = { x: Math.min(f(c.x), 1 - w), y: Math.min(f(c.y), 1 - h), w, h };
      }
      settings.set('theme', clean);
      return true;
    });

    handleMain('app:accent', () => {
      try {
        const c = systemPreferences.getAccentColor();
        return /^[0-9a-f]{6,8}$/i.test(c) ? '#' + c.slice(0, 6) : null;
      } catch { return null; }
    });

    // Monet: the renderer extracts the source color from the wallpaper (m3e getColorFromImage).
    // own wallpaper for the app background: the user's file is copied AS IS into userData/wallpaper
    // (Chromium shows it: animated GIF/WebP/AVIF and MP4/WebM videos keep moving). The type is taken
    // from the file's first bytes, not from its name.
    const bgDir = () => path.join(app.getPath('userData'), 'wallpaper');
    const BG_TYPES = [
      // [ext, kind, test(first 16 bytes)]
      ['jpg', 'image', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
      ['png', 'image', (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
      ['gif', 'image', (b) => b.subarray(0, 4).toString('latin1') === 'GIF8'],
      ['webp', 'image', (b) => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
      ['bmp', 'image', (b) => b.subarray(0, 2).toString('latin1') === 'BM'],
      ['avif', 'image', (b) => b.subarray(4, 8).toString('latin1') === 'ftyp' && /^avi[fs]$/.test(b.subarray(8, 12).toString('latin1'))],
      ['mp4', 'video', (b) => b.subarray(4, 8).toString('latin1') === 'ftyp'],
      ['webm', 'video', (b) => b.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))],
    ];
    const BG_MAX = { image: 80 * 1024 * 1024, video: 400 * 1024 * 1024 };
    const bgCurrent = () => {
      try {
        const f = fs.readdirSync(bgDir()).find((n) => /^bg-[0-9a-f]{8}\.(jpg|png|gif|webp|bmp|avif|mp4|webm)$/.test(n));
        if (!f) return null;
        const ext = f.split('.').pop();
        return { file: path.join(bgDir(), f), kind: ['mp4', 'webm'].includes(ext) ? 'video' : 'image', ext };
      } catch { return null; }
    };
    const bgInfo = () => {
      const c = bgCurrent();
      return c ? { url: pathToFileURL(c.file).href, kind: c.kind, ext: c.ext } : null;
    };
    // the old downscaled JPEG (before 0.5.8) becomes the new kind of wallpaper
    try {
      const old = path.join(app.getPath('userData'), 'background.jpg');
      if (fs.existsSync(old) && !bgCurrent()) {
        fs.mkdirSync(bgDir(), { recursive: true });
        fs.renameSync(old, path.join(bgDir(), `bg-${crypto.randomBytes(4).toString('hex')}.jpg`));
      }
    } catch { /* keep going without it */ }
    handleMain('app:bg-get', () => bgInfo());
    handleMain('app:bg-pick', async () => {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: 'Свои обои для Z Admin',
        properties: ['openFile'],
        filters: [
          { name: 'Картинки и видео', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif', 'mp4', 'm4v', 'webm'] },
          { name: 'Картинки', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'avif'] },
          { name: 'Видео', extensions: ['mp4', 'm4v', 'webm'] },
        ],
      });
      if (r.canceled || !r.filePaths[0]) return null;
      const src = r.filePaths[0];
      const head = Buffer.alloc(16);
      const fd = fs.openSync(src, 'r');
      try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
      const type = BG_TYPES.find(([, , test]) => test(head));
      if (!type) throw new Error('Этот файл не похож на картинку или видео (подходят JPG, PNG, WebP, GIF, BMP, AVIF, MP4, WebM)');
      const [ext, kind] = type;
      const size = fs.statSync(src).size;
      if (size > BG_MAX[kind]) throw new Error(`Слишком большой файл для обоев: до ${BG_MAX[kind] / 1048576} МБ`);
      fs.mkdirSync(bgDir(), { recursive: true });
      const dest = path.join(bgDir(), `bg-${crypto.randomBytes(4).toString('hex')}.${ext}`);
      fs.copyFileSync(src, dest);
      // only one wallpaper is kept
      for (const n of fs.readdirSync(bgDir())) if (path.join(bgDir(), n) !== dest) fs.rmSync(path.join(bgDir(), n), { force: true });
      return bgInfo();
    });
    handleMain('app:bg-clear', () => { try { fs.rmSync(bgDir(), { recursive: true, force: true }); } catch { /* none */ } return true; });
    handleMain('app:wallpaper', () => {
      const candidates = [];
      if (process.platform === 'win32' && process.env.APPDATA) {
        candidates.push(path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Themes', 'TranscodedWallpaper'));
        const cached = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Themes', 'CachedFiles');
        try { for (const f of fs.readdirSync(cached)) candidates.push(path.join(cached, f)); } catch { /* none */ }
      }
      for (const file of candidates) {
        try {
          const img = nativeImage.createFromBuffer(fs.readFileSync(file));
          if (img.isEmpty()) continue;
          return img.resize({ width: 192, quality: 'good' }).toDataURL();
        } catch { /* try next */ }
      }
      return null;
    });

    // Button 1 "Загрузить / Сохранить" - operator screen preferences
    handleMain('app:screen-prefs-get', () => settings.get('screenPrefs', null));
    handleMain('app:screen-prefs-set', (p) => {
      if (!p || typeof p !== 'object') return false;
      const clean = {
        scale: p.scale === 'fit' || !/^\d{1,3}$/.test(String(p.scale)) ? 'fit' : String(Math.max(1, Math.min(100, Number(p.scale)))),
        cursor: ['dot', 'arrow', 'none'].includes(p.cursor) ? p.cursor : 'dot',
        fullscreen: !!p.fullscreen,
        pointerLock: !!p.pointerLock,
        sensitivity: Number.isFinite(p.sensitivity) ? Math.min(3, Math.max(0.2, p.sensitivity)) : 1,
        autoBar: !!p.autoBar,
      };
      // video quality and volumes are remembered too (operator side, restored on the next session)
      const e = p.encoder;
      if (e && typeof e === 'object') {
        clean.encoder = {
          fps: [15, 30, 60, 120].includes(Number(e.fps)) ? Number(e.fps) : 30,
          kbps: Number.isFinite(Number(e.kbps)) ? Math.min(50000, Math.max(300, Math.round(Number(e.kbps)))) : 4000,
          scale: [1, 1.333, 2, 3].includes(Number(e.scale)) ? Number(e.scale) : 1,
          prefer: ['balanced', 'motion', 'detail'].includes(e.prefer) ? e.prefer : 'balanced',
          codec: typeof e.codec === 'string' && /^(auto|video\/[A-Za-z0-9]{2,6})$/.test(e.codec) ? e.codec : 'auto',
          hw: ['auto', 'hw', 'sw'].includes(e.hw) ? e.hw : 'auto',
        };
      }
      const v = p.volumes;
      if (v && typeof v === 'object') {
        const n = (x) => (Number.isFinite(Number(x)) ? Math.min(1, Math.max(0, Number(x))) : 1);
        clean.volumes = { system: n(v.system), voice: n(v.voice) };
      }
      settings.set('screenPrefs', clean);
      return true;
    });
  }
}

// Only one copy of Z Admin may run -> only one session on this PC.
// (called last, after every declaration above has run)
if (app.requestSingleInstanceLock()) {
  main();
} else if (process.argv.includes('--zadmin-relaunch')) {
  // started by our own restart: the old copy may still be shutting down, wait for it a bit
  let tries = 0;
  const wait = setInterval(() => {
    if (app.requestSingleInstanceLock()) { clearInterval(wait); main(); } else if (++tries > 50) { clearInterval(wait); app.quit(); }
  }, 100);
} else {
  app.quit();
}
