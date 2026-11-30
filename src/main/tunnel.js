'use strict';

const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const net = require('net');
const https = require('https');
const { EventEmitter } = require('events');

/**
 * Free tunnel providers that need no account. Cloudflare uses its own binary;
 * the others use the OpenSSH client built into Windows 10/11 (reverse port
 * forward). TLS ends at the provider in every case - that's fine, the
 * signaling protocol authenticates and signs everything end-to-end itself.
 *
 * `host` is the ONLY set of hostnames an operator will ever connect to.
 * `ipHeader` is where the provider puts the real client IP (display only).
 */
const PROVIDERS = {
  cloudflare: {
    label: 'Cloudflare',
    note: 'Самый надёжный. Программа cloudflared скачивается один раз.',
    kind: 'cloudflared',
    host: /^[a-z0-9-]+\.trycloudflare\.com$/,
    ipHeader: 'cf-connecting-ip',
  },
  localtunnel: {
    label: 'localtunnel',
    note: 'Ничего не нужно скачивать. Иногда работает медленно.',
    kind: 'localtunnel',
    host: /^[a-z0-9-]+\.loca\.lt$/,
    ipHeader: 'x-forwarded-for',
  },
  localhostrun: {
    label: 'localhost.run',
    note: 'Через SSH-клиент Windows.',
    kind: 'ssh',
    host: /^[a-z0-9-]+\.lhr\.life$/,
    args: (port) => ['-R', `80:127.0.0.1:${port}`, 'nokey@localhost.run'],
    ipHeader: 'x-forwarded-for',
  },
  pinggy: {
    label: 'Pinggy',
    note: 'Через SSH-клиент Windows. Ссылка живёт до 60 минут.',
    kind: 'ssh',
    host: /^[a-z0-9-]+(\.a)?\.free\.pinggy\.(link|online|net)$/,
    args: (port) => ['-p', '443', '-R', `0:127.0.0.1:${port}`, 'a.pinggy.io'],
    ipHeader: 'x-forwarded-for',
  },
  srvus: {
    label: 'srv.us',
    note: 'Через SSH-клиент Windows и отдельный ключ, который программа создаёт сама.',
    kind: 'ssh',
    needsKey: true,
    host: /^[a-z0-9-]+\.srv\.us$/,
    args: (port, { keyFile }) => ['-i', keyFile, '-o', 'IdentitiesOnly=yes', '-R', `1:127.0.0.1:${port}`, 'srv.us'],
    ipHeader: 'x-forwarded-for',
  },
  steam: {
    label: 'Steam',
    note: 'Через серверы Steam, как игры по сети. У обоих должен быть запущен Steam, в профиле будет видно «Spacewar». Ссылка вида zsteam://.',
    kind: 'steam',
    host: /(?!)/,
    ipHeader: null,
  },
  direct: {
    label: 'Radmin VPN / локальная сеть',
    note: 'Без туннеля, если вы оба в одной сети Radmin VPN, Hamachi, Tailscale или дома. При первом запуске разрешите Z Admin в брандмауэре Windows.',
    kind: 'direct',
    host: /(?!)/, // direct links are ws://<VPN/LAN IP>:<port>
    ipHeader: null,
  },
};

const isTunnelHost = (host) => Object.values(PROVIDERS).some((p) => p.host.test(host));

function providerList() {
  return Object.entries(PROVIDERS).map(([id, p]) => ({ id, label: p.label, note: p.note }));
}

/** Absolute path to Windows' own OpenSSH client (never looked up via PATH / current dir). */
function sshPath() {
  const root = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(root, 'System32', 'OpenSSH', 'ssh.exe');
  if (!fs.existsSync(p)) {
    throw new Error('В Windows не найден SSH-клиент. Включите «Клиент OpenSSH» в Параметры → Приложения → Дополнительные компоненты или выберите Cloudflare в настройках.');
  }
  return p;
}

function waitForUrl(child, provider, onLog, timeoutMs) {
  return new Promise((resolve, reject) => {
    let done = false;
    let buf = '';
    const finish = (fn, arg) => { if (done) return; done = true; clearTimeout(timer); fn(arg); };
    const onData = (chunk) => {
      const text = chunk.toString();
      onLog && onLog(text);
      // search before trimming: localhost.run sends the URL and a ~9 KB ANSI QR code in one chunk
      const all = buf + text;
      buf = all.slice(-8000);
      for (const m of all.matchAll(/https:\/\/([a-z0-9.-]+)/gi)) {
        const host = m[1].toLowerCase();
        if (provider.host.test(host)) return finish(resolve, { url: `https://${host}`, process: child });
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => finish(reject, new Error('Не удалось запустить туннель: ' + err.message)));
    child.on('exit', (code) => finish(reject, new Error(`Туннель ${provider.label} завершился (код ${code}). ${buf.trim().split('\n').slice(-2).join(' ').slice(0, 200)}`)));
    const timer = setTimeout(() => {
      child.kill();
      finish(reject, new Error(`Тайм-аут ожидания туннеля ${provider.label}`));
    }, timeoutMs);
  });
}

/** Cloudflare quick tunnel: `bin` is an absolute path to cloudflared. */
function startQuickTunnel(bin, localPort, { onLog } = {}) {
  const child = spawn(bin, ['tunnel', '--url', `http://127.0.0.1:${localPort}`, '--no-autoupdate'], { windowsHide: true });
  return waitForUrl(child, PROVIDERS.cloudflare, onLog, 30000);
}

/** SSH reverse tunnel (localhost.run / Pinggy / srv.us). */
function startSshTunnel(providerId, localPort, { knownHostsFile, keyFile, onLog } = {}) {
  const provider = PROVIDERS[providerId];
  if (!provider || provider.kind !== 'ssh') throw new Error('Неизвестный туннель');
  const args = [
    '-T',                                          // no PTY; the provider prints the URL into the session
    '-F', 'NUL',                                   // ignore user ssh config (no ProxyCommand surprises)
    '-o', 'BatchMode=yes',                         // never prompt
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ServerAliveInterval=20',
    '-o', 'ServerAliveCountMax=3',
    '-o', 'ConnectTimeout=15',
    '-o', 'StrictHostKeyChecking=accept-new',      // pin provider host key on first use
    '-o', `UserKnownHostsFile=${knownHostsFile}`,
    '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no',
    ...provider.args(localPort, { keyFile }),
  ];
  const child = spawn(sshPath(), args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  return waitForUrl(child, provider, onLog, 30000);
}

/** Best address for a direct link: Radmin VPN (26.x) first, then Hamachi, Tailscale/ZeroTier, home LAN. */
function directAddress() {
  const all = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) all.push({ name, ip: a.address });
  }
  const rank = ({ ip }) => {
    const [a, b] = ip.split('.').map(Number);
    if (a === 26) return 0;
    if (a === 25) return 1;
    if (a === 100 && b >= 64 && b <= 127) return 2;
    if (a === 192 && b === 168) return 3;
    if (a === 10) return 4;
    if (a === 172 && b >= 16 && b <= 31) return 5;
    return 99;
  };
  const best = all.filter((x) => rank(x) < 99).sort((x, y) => rank(x) - rank(y))[0];
  if (!best) throw new Error('Не нашёл сеть Radmin VPN или локальную сеть. Подключитесь к сети Radmin и запустите снова');
  return { ...best, radmin: best.ip.startsWith('26.') };
}

function getJson(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'user-agent': 'zadmin' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; if (body.length > 64 * 1024) req.destroy(new Error('ответ слишком большой')); });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error('сервер ответил ' + res.statusCode));
        try { resolve(JSON.parse(body)); } catch { reject(new Error('непонятный ответ')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('тайм-аут')));
    req.on('error', reject);
  });
}

/**
 * localtunnel (https://<id>.loca.lt): the server gives us a TCP port; we keep a few connections to it
 * open and pipe each one to the local signaling port (the same thing its official client does).
 */
async function startLocalTunnel(localPort, { onLog } = {}) {
  let info;
  try { info = await getJson('https://localtunnel.me/?new', 15000); } catch (err) {
    throw new Error('localtunnel не ответил: ' + err.message);
  }
  const url = String(info.url || '').toLowerCase();
  const host = (() => { try { return new URL(url).hostname; } catch { return ''; } })();
  if (!PROVIDERS.localtunnel.host.test(host) || !Number.isInteger(info.port)) throw new Error('localtunnel дал непонятный адрес');
  const remoteHost = /^[0-9.]+$/.test(String(info.ip || '')) ? info.ip : 'localtunnel.me';
  const want = Math.max(1, Math.min(10, Number(info.max_conn_count) || 4));
  const handle = new EventEmitter();
  let stopped = false;
  let live = 0;
  let failures = 0;
  const sockets = new Set();
  const openOne = () => {
    if (stopped) return;
    const remote = net.connect({ host: remoteHost, port: info.port });
    sockets.add(remote);
    let local = null;
    remote.setKeepAlive(true, 15000);
    remote.once('connect', () => {
      live++;
      failures = 0;
      local = net.connect({ host: '127.0.0.1', port: localPort });
      local.on('error', () => remote.destroy());
      remote.pipe(local).pipe(remote);
    });
    remote.on('error', () => {});
    remote.once('close', (hadErr) => {
      sockets.delete(remote);
      if (local) { local.destroy(); live--; } else failures++;
      if (stopped) return;
      if (failures > 20) { stopped = true; handle.emit('exit', 1); return; }
      setTimeout(openOne, hadErr ? 1000 : 50);
    });
  };
  for (let i = 0; i < want; i++) openOne();
  onLog && onLog(`localtunnel: ${url}, соединений ${want}`);
  handle.kill = () => {
    if (stopped) return;
    stopped = true;
    for (const s of sockets) s.destroy();
    handle.emit('exit', 0);
  };
  handle.live = () => live;
  return { url: 'https://' + host, process: handle };
}

module.exports = { PROVIDERS, providerList, isTunnelHost, startQuickTunnel, startSshTunnel, startLocalTunnel, directAddress };
