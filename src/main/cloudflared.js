'use strict';

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const REPO = 'cloudflare/cloudflared';
const EXE = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';

function assetName() {
  const arch = process.arch === 'x64' ? 'amd64' : process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : null;
  if (process.platform === 'win32') return `cloudflared-windows-${arch === 'arm64' ? 'amd64' : arch}.exe`; // arm64 Windows runs amd64 via emulation
  if (process.platform === 'linux' && arch) return `cloudflared-linux-${arch}`;
  return null; // macOS ships as .tgz - install via `brew install cloudflared`
}

async function isFile(p) {
  try { return (await fsp.stat(p)).isFile(); } catch { return false; }
}

function checkRuns(bin) {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { timeout: 10000, windowsHide: true }, (err, stdout, stderr) => {
      resolve(!err && /cloudflared version/i.test(String(stdout) + String(stderr)));
    });
  });
}

/**
 * Finds cloudflared by ABSOLUTE path only. We never call spawn('cloudflared'),
 * because on Windows that also searches the current working directory, so a
 * planted cloudflared.exe next to the app could get run.
 */
async function findCloudflared(binDir) {
  const candidates = [];
  const envPath = process.env.ZADMIN_CLOUDFLARED_PATH;
  if (envPath && path.isAbsolute(envPath)) candidates.push(envPath);
  candidates.push(path.join(binDir, EXE));
  if (process.platform === 'win32') {
    for (const base of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]) {
      if (base) candidates.push(path.join(base, 'cloudflared', EXE));
    }
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (dir && path.isAbsolute(dir)) candidates.push(path.join(dir, EXE));
  }
  for (const c of candidates) {
    if (await isFile(c)) return c;
  }
  return null;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'z-admin', Accept: 'application/vnd.github+json, text/html' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} для ${url}`);
  return { text: await res.text(), finalUrl: res.url };
}

/** Returns { tag, sha256 } of the latest release, from the API or (if rate-limited) the release page. */
async function latestReleaseInfo(asset) {
  const re = new RegExp(asset.replace(/[.]/g, '\\.') + ':\\s*([0-9a-f]{64})');
  try {
    const { text } = await fetchText(`https://api.github.com/repos/${REPO}/releases/latest`);
    const j = JSON.parse(text);
    const a = (j.assets || []).find((x) => x.name === asset);
    const digest = a && typeof a.digest === 'string' && a.digest.startsWith('sha256:') ? a.digest.slice(7) : null;
    const fromBody = (String(j.body || '').match(re) || [])[1];
    if (j.tag_name && (digest || fromBody)) return { tag: j.tag_name, sha256: (digest || fromBody).toLowerCase() };
  } catch { /* fall through to the HTML page (API rate limit etc.) */ }

  const { text, finalUrl } = await fetchText(`https://github.com/${REPO}/releases/latest`);
  const tag = (finalUrl.match(/\/releases\/tag\/([^/?#]+)/) || [])[1];
  const sha = (text.match(re) || [])[1];
  if (!tag || !sha) throw new Error('не удалось получить контрольную сумму релиза cloudflared');
  return { tag: decodeURIComponent(tag), sha256: sha.toLowerCase() };
}

async function downloadCloudflared(binDir, onLog, onProgress) {
  const asset = assetName();
  if (!asset) throw new Error('Для этой ОС cloudflared нужно установить вручную');

  onLog(`cloudflared не найден, скачиваю с GitHub (${REPO})…`);
  const { tag, sha256 } = await latestReleaseInfo(asset);
  const url = `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${asset}`;
  onLog(`Версия ${tag}, ожидаемый SHA-256 ${sha256}`);

  const res = await fetch(url, { headers: { 'User-Agent': 'z-admin' } });
  if (!res.ok || !res.body) throw new Error(`Ошибка загрузки cloudflared: HTTP ${res.status}`);
  if (!new URL(res.url).hostname.endsWith('githubusercontent.com') && new URL(res.url).hostname !== 'github.com') {
    throw new Error('Неожиданный адрес загрузки: ' + new URL(res.url).hostname);
  }

  await fsp.mkdir(binDir, { recursive: true });
  const tmp = path.join(binDir, `${EXE}.${crypto.randomBytes(4).toString('hex')}.part`);
  const total = Number(res.headers.get('content-length')) || 0;
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(tmp);
  let got = 0;
  let lastPct = -1;
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      const pct = total ? Math.floor((got / total) * 100) : 0;
      if (total && pct > lastPct) { lastPct = pct; onProgress(pct); if (pct % 25 === 0) onLog(`Загрузка cloudflared: ${pct}%`); }
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));

    const actual = hash.digest('hex');
    if (actual !== sha256) throw new Error(`Контрольная сумма не совпала (получено ${actual}), файл удалён`);

    if (process.platform !== 'win32') await fsp.chmod(tmp, 0o755);
    const finalPath = path.join(binDir, EXE);
    await fsp.rm(finalPath, { force: true });
    await fsp.rename(tmp, finalPath);
    if (!(await checkRuns(finalPath))) throw new Error('Скачанный cloudflared не запускается');
    onLog('cloudflared скачан и проверен: ' + finalPath);
    return finalPath;
  } catch (err) {
    out.destroy();
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

let inflight = null;
/** Finds an existing cloudflared or downloads + verifies the latest one into binDir. */
function ensureCloudflared(binDir, onLog = () => {}, onProgress = () => {}) {
  if (!inflight) {
    inflight = (async () => {
      const found = await findCloudflared(binDir);
      if (found) return found;
      return downloadCloudflared(binDir, onLog, onProgress);
    })().finally(() => { inflight = null; });
  }
  return inflight;
}

/** Where cloudflared would be found right now (null = will be downloaded). */
module.exports = { ensureCloudflared, findCloudflared };
