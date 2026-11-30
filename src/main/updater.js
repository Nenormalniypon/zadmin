'use strict';

const { app, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

/**
 * Updates from the public GitHub repo (no source there, only releases):
 * check = the latest release's version; install = download its exe, verify the SHA-256 GitHub keeps
 * for that file, put it in place of the exe the user started, restart through it.
 * The portable launcher tells us where it lives (PORTABLE_EXECUTABLE_FILE) and exits after starting
 * the app, so that file can be replaced while Z Admin runs.
 */
const REPO = 'Nenormalniypon/zadmin';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES = `https://github.com/${REPO}/releases`;
const DOWNLOAD_PREFIX = `https://github.com/${REPO}/releases/download/`;
const MAX_SIZE = 600 * 1024 * 1024;
// its own in-memory session: the default one blocks every network request (the windows must not go online)
let ses = null;
const fetchNet = (url, opts) => { if (!ses) ses = session.fromPartition('zadmin-updater', { cache: false }); return ses.fetch(url, opts); };

function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
function newer(a, b) { // a > b
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

function createUpdater({ handleMain, send, isBusy, quitForUpdate, appLog, settings }) {
  let latest = null; // the last check: { version, asset, sha256, size, page }
  let installing = false;

  async function check() {
    const res = await fetchNet(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Z-Admin-Updater' } });
    if (res.status === 404) throw new Error('На GitHub пока нет релизов');
    if (res.status === 403 || res.status === 429) throw new Error('GitHub просит подождать (лимит запросов), попробуйте через час');
    if (!res.ok) throw new Error(`GitHub ответил ${res.status}`);
    const r = await res.json();
    const ver = parseVersion(r.tag_name);
    if (!ver) throw new Error('Не понял номер версии на GitHub: ' + String(r.tag_name).slice(0, 40));
    const mine = parseVersion(process.env.ZADMIN_TEST_VERSION || app.getVersion()) || [0, 0, 0];
    const version = ver.join('.');
    const assets = Array.isArray(r.assets) ? r.assets : [];
    const asset = assets.find((a) => a && a.name === `ZAdmin-Portable-${version}.exe`) || assets.find((a) => a && a.name === 'ZAdmin-Portable.exe');
    let sha256 = asset && typeof asset.digest === 'string' && /^sha256:[0-9a-f]{64}$/i.test(asset.digest) ? asset.digest.slice(7).toLowerCase() : null;
    if (!sha256) { // older releases: the hash written in the notes
      const m = /SHA-256[^0-9A-Fa-f]*([0-9A-Fa-f]{64})/.exec(String(r.body || ''));
      if (m) sha256 = m[1].toLowerCase();
    }
    const page = typeof r.html_url === 'string' && r.html_url.startsWith(RELEASES + '/') ? r.html_url : RELEASES;
    const url = asset && typeof asset.browser_download_url === 'string' && asset.browser_download_url.startsWith(DOWNLOAD_PREFIX) ? asset.browser_download_url : null;
    latest = { version, url, sha256, size: asset ? Number(asset.size) || 0 : 0, page };
    const notes = String(r.body || '').split('### Что нового')[1] || '';
    return {
      current: process.env.ZADMIN_TEST_VERSION || app.getVersion(),
      latest: version,
      newer: newer(ver, mine),
      notes: notes.replace(/©[^\n]*/g, '').trim().slice(0, 1500),
      canInstall: !!(url && sha256 && process.env.PORTABLE_EXECUTABLE_FILE),
      why: !process.env.PORTABLE_EXECUTABLE_FILE ? 'Z Admin запущен не из exe (режим разработки): откройте страницу релиза'
        : !url ? 'В релизе нет файла ZAdmin-Portable' : !sha256 ? 'У файла в релизе нет SHA-256, скачайте его вручную' : '',
    };
  }

  // where the new exe goes: next to the one the user started; a versioned name gets the new version
  function targetFor(version) {
    const cur = process.env.PORTABLE_EXECUTABLE_FILE;
    const dir = path.dirname(cur);
    const base = path.basename(cur);
    const versioned = /^ZAdmin-Portable-\d+\.\d+\.\d+\.exe$/i.test(base);
    return { cur, dir, final: versioned ? path.join(dir, `ZAdmin-Portable-${version}.exe`) : cur };
  }

  async function download(url, file, expectSize) {
    const res = await fetchNet(url, { headers: { 'User-Agent': 'Z-Admin-Updater' } });
    if (!res.ok || !res.body) throw new Error(`Скачивание: GitHub ответил ${res.status}`);
    const total = Number(res.headers.get('content-length')) || expectSize || 0;
    if (total > MAX_SIZE) throw new Error('Файл обновления подозрительно большой');
    const h = crypto.createHash('sha256');
    const out = fs.createWriteStream(file, { flags: 'wx' });
    let got = 0;
    let lastPct = -1;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        got += value.length;
        if (got > MAX_SIZE) throw new Error('Файл обновления подозрительно большой');
        h.update(value);
        if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct !== lastPct) { lastPct = pct; send('app:update-progress', { phase: 'download', pct, got, total }); }
      }
    } finally {
      await new Promise((r) => out.end(r));
    }
    return h.digest('hex');
  }

  async function install() {
    if (installing) throw new Error('Обновление уже идёт');
    if (isBusy()) throw new Error('Сначала завершите сеанс, потом обновляйтесь');
    const info = latest || (await check(), latest);
    if (!info || !info.url || !info.sha256 || !process.env.PORTABLE_EXECUTABLE_FILE) throw new Error('Обновиться отсюда нельзя, скачайте новую версию со страницы релиза');
    installing = true;
    const { cur, dir, final } = targetFor(info.version);
    const part = path.join(dir, `.ZAdmin-update-${crypto.randomBytes(4).toString('hex')}.part`);
    try {
      appLog(`обновление: качаю ${info.version} в ${dir}`);
      let sha;
      try {
        sha = await download(info.url, part, info.size);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) throw new Error(`Нет прав на запись в папку ${dir}. Перенесите Z Admin, например, на рабочий стол или в «Загрузки»`);
        throw err;
      }
      send('app:update-progress', { phase: 'verify' });
      if (sha !== info.sha256) throw new Error('Скачанный файл не совпал с SHA-256 из релиза, обновление отменено');
      // replace: the old exe is not running (the launcher exits after starting us), so it can be moved
      const old = cur + '.old';
      try { fs.rmSync(old, { force: true }); } catch { /* none */ }
      fs.renameSync(cur, old);
      try {
        fs.renameSync(part, final);
      } catch (err) {
        fs.renameSync(old, cur); // put the old one back
        throw err;
      }
      try { fs.rmSync(old, { force: true }); } catch { /* removed on the next start */ }
      appLog(`обновление: ${info.version} готово (${final}), перезапуск`);
      send('app:update-progress', { phase: 'restart' });
      // the new launcher unpacks the new version and starts it; it waits for this copy to quit
      const child = spawn(final, ['--zadmin-relaunch'], { detached: true, stdio: 'ignore', cwd: dir });
      child.unref();
      setTimeout(quitForUpdate, 300);
      return { ok: true, version: info.version };
    } catch (err) {
      try { fs.rmSync(part, { force: true }); } catch { /* none */ }
      appLog('обновление не удалось: ' + (err && err.message));
      installing = false;
      throw err;
    }
  }

  // leftovers of an earlier update
  try {
    const cur = process.env.PORTABLE_EXECUTABLE_FILE;
    if (cur) fs.rmSync(cur + '.old', { force: true });
  } catch { /* still locked, next time */ }

  handleMain('app:update-check', () => check());

  // quiet check at start (and every 12 h while running): only tells the window, never downloads
  let auto = null; // last automatic result with a newer version
  const autoOn = () => !settings || settings.get('updateAuto', true) !== false;
  async function autoCheck() {
    if (!autoOn() || installing) return;
    try {
      const r = await check();
      if (r.newer) {
        auto = r;
        appLog(`Обновления: вышла версия ${r.latest} (у вас ${r.current})`);
        send('app:update-available', r);
      }
    } catch (err) { appLog('Обновления: проверка при запуске не удалась: ' + err.message); }
  }
  setTimeout(autoCheck, 8000);
  setInterval(autoCheck, 12 * 3600 * 1000).unref();
  handleMain('app:update-auto-get', () => ({ on: autoOn(), available: auto }));
  handleMain('app:update-auto-set', (on) => { if (settings) settings.set('updateAuto', on === true); if (on === true) autoCheck(); return true; });
  handleMain('app:update-install', () => install());
  handleMain('app:update-page', () => { shell.openExternal(latest && latest.page ? latest.page : RELEASES); return true; });
}

module.exports = { createUpdater, parseVersion, newer };
