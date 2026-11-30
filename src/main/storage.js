'use strict';

// original-fs: Electron's patched fs treats *.asar files as folders, which breaks
// deleting/measuring the unpacked app in %TEMP%\zacache
const fs = require('original-fs').promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const { app, session } = require('electron');

const CACHE_NAME = 'zacache'; // must match the cache folder written by scripts/pack-launcher.js into the launcher
const EXE = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

const cacheDir = () => path.join(os.tmpdir(), CACHE_NAME);
const cloudflaredPath = () => path.join(app.getPath('userData'), 'bin', EXE);

function inside(child, parent) {
  const rel = path.relative(parent.toLowerCase(), child.toLowerCase());
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** true when this process was unpacked by the portable .exe into %TEMP%\zacache */
const runningFromCache = () => inside(path.resolve(app.getAppPath()), cacheDir());

async function dirSize(dir, budget = { n: 0 }) {
  let total = 0;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (++budget.n > 50000) break;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) total += await dirSize(p, budget);
    else if (e.isFile()) { try { total += (await fs.stat(p)).size; } catch { /* locked */ } }
  }
  return total;
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

/**
 * Deletes %TEMP%\zacache after this process exits (its files are in use while
 * the app runs). The path is fixed by the app, never taken from the renderer.
 */
function scheduleCacheRemovalAfterExit() {
  const dir = cacheDir();
  if (path.basename(dir) !== CACHE_NAME || /["%^&|<>]/.test(dir)) throw new Error('Неожиданный путь кэша');
  const script = `for /l %i in (1,1,40) do @(rmdir /s /q "${dir}" 2>nul & if not exist "${dir}" exit /b 0 & ping -n 2 127.0.0.1 >nul)`;
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${script}"`], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
    cwd: os.tmpdir(),
  });
  child.unref();
}

function createStorage({ handleMain, settings, isSessionActive }) {
  handleMain('storage:info', async () => {
    const zc = cacheDir();
    const cf = cloudflaredPath();
    const cfExists = await exists(cf);
    return {
      cacheDir: zc,
      cacheExists: await exists(zc),
      cacheBytes: await dirSize(zc),
      runningFromCache: runningFromCache(),
      browserCacheBytes: await session.defaultSession.getCacheSize().catch(() => 0),
      cloudflaredPath: cf,
      cloudflaredExists: cfExists,
      cloudflaredBytes: cfExists ? (await fs.stat(cf)).size : 0,
    };
  });

  handleMain('storage:clear-cache', async () => {
    if (isSessionActive()) throw new Error('Сначала завершите текущий сеанс');
    // reset to a fresh look: default theme and the welcome screen again
    settings.set('onboarded', false);
    settings.set('tunnel', null); // back to Cloudflare
    await session.defaultSession.clearCache();
    await session.defaultSession.clearCodeCaches({}).catch(() => {});
    await session.defaultSession.clearStorageData({ storages: ['shadercache', 'cachestorage', 'serviceworkers'] }).catch(() => {});

    const dir = cacheDir();
    if (!(await exists(dir))) return { done: true, restartNeeded: false };
    if (!runningFromCache()) {
      try {
        await fs.rm(dir, { recursive: true, force: true });
      } catch {
        // another copy of Z Admin (started from the portable exe) is using it right now
        return { done: true, restartNeeded: false, cacheBusy: true };
      }
      return { done: true, restartNeeded: false };
    }
    // the libraries we are running right now live there -> remove after exit
    if (process.platform === 'win32') scheduleCacheRemovalAfterExit();
    setTimeout(() => app.quit(), 300);
    return { done: true, restartNeeded: true };
  });

  handleMain('storage:delete-cloudflared', async () => {
    if (isSessionActive()) throw new Error('cloudflared сейчас используется, сначала остановите сессию');
    const cf = cloudflaredPath();
    if (!(await exists(cf))) return { deleted: false };
    await fs.rm(cf, { force: true });
    return { deleted: true };
  });
}

module.exports = { createStorage, CACHE_NAME };
