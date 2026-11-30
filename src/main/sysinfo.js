'use strict';

// Host PC facts for the operator (⚙ "Сведения о ПК") and a small process manager.
// Everything is read-only except killProcess, which the host user confirms in the consent window.

const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { app, screen } = require('electron');

const PS = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function ps(script, timeout = 15000) {
  return new Promise((resolve, reject) => {
    // UTF-8 output, otherwise Cyrillic names (Майкрософт Windows, process titles) arrive garbled
    const full = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ' + script;
    execFile(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', full], { windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(String(stdout).trim() || 'null')); } catch (e) { reject(e); }
    });
  });
}
const arr = (x) => (Array.isArray(x) ? x : x ? [x] : []);

// whole-machine CPU load over a short window
function cpuLoad(ms = 500) {
  const snap = () => os.cpus().map((c) => c.times);
  const a = snap();
  return new Promise((resolve) => setTimeout(() => {
    const b = snap();
    let idle = 0;
    let total = 0;
    b.forEach((t, i) => {
      const d = (k) => t[k] - a[i][k];
      const all = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
      idle += d('idle');
      total += all;
    });
    resolve(total ? Math.round((1 - idle / total) * 100) : null);
  }, ms));
}

let wmiCache = null;
async function wmi() {
  if (wmiCache && Date.now() - wmiCache.at < 60000) return wmiCache.data;
  const script = [
    '$g = Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion, AdapterRAM, CurrentHorizontalResolution, CurrentVerticalResolution;',
    '$d = Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object DeviceID, VolumeName, Size, FreeSpace;',
    '$b = Get-CimInstance Win32_BaseBoard | Select-Object Manufacturer, Product;',
    '$o = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber, LastBootUpTime;',
    '$m = Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed;',
    '@{ gpu = @($g); disks = @($d); board = $b; os = $o; mem = @($m) } | ConvertTo-Json -Depth 4 -Compress',
  ].join(' ');
  const data = await ps(script).catch(() => null);
  wmiCache = { at: Date.now(), data };
  return data;
}

async function systemInfo() {
  const [w, load] = await Promise.all([wmi(), cpuLoad()]);
  const cpus = os.cpus();
  const o = (w && w.os) || {};
  const sticks = arr(w && w.mem);
  return {
    computer: os.hostname(),
    user: os.userInfo().username,
    os: o.Caption ? `${o.Caption} (сборка ${o.BuildNumber || o.Version})` : `${os.type()} ${os.release()}`,
    arch: os.arch(),
    uptimeSec: Math.round(os.uptime()),
    cpu: { model: (cpus[0] && cpus[0].model || '').trim(), threads: cpus.length, mhz: cpus[0] ? cpus[0].speed : 0, load },
    ram: {
      total: os.totalmem(), free: os.freemem(),
      sticks: sticks.length, speed: sticks.length ? Math.max(...sticks.map((s) => Number(s.Speed) || 0)) : 0,
    },
    gpus: arr(w && w.gpu).map((g) => ({ name: g.Name, driver: g.DriverVersion, vram: Number(g.AdapterRAM) || 0 })),
    disks: arr(w && w.disks).map((d) => ({ id: d.DeviceID, label: d.VolumeName || '', size: Number(d.Size) || 0, free: Number(d.FreeSpace) || 0 })),
    board: w && w.board ? `${w.board.Manufacturer || ''} ${w.board.Product || ''}`.trim() : '',
    displays: screen.getAllDisplays().map((d) => ({
      width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
      hz: d.displayFrequency || 0, scale: Math.round(d.scaleFactor * 100), primary: d.id === screen.getPrimaryDisplay().id,
    })),
    zadmin: app.getVersion(),
  };
}

// ---- processes ----
let prev = null; // { at, cpu: Map(pid -> cpu seconds) }
async function processes() {
  const list = arr(await ps('Get-Process | Select-Object Id, ProcessName, CPU, WorkingSet64, MainWindowTitle | ConvertTo-Json -Compress', 20000));
  const now = Date.now();
  const cores = os.cpus().length || 1;
  const cpuNow = new Map();
  const out = list.map((p) => {
    const cpu = Number(p.CPU) || 0;
    cpuNow.set(p.Id, cpu);
    let pct = null;
    if (prev && prev.cpu.has(p.Id)) {
      const dt = (now - prev.at) / 1000;
      pct = dt > 0 ? Math.max(0, Math.min(100, ((cpu - prev.cpu.get(p.Id)) / dt / cores) * 100)) : null;
    }
    return { pid: p.Id, name: String(p.ProcessName || '').slice(0, 80), title: String(p.MainWindowTitle || '').slice(0, 120), ram: Number(p.WorkingSet64) || 0, cpu: pct == null ? null : Math.round(pct * 10) / 10 };
  });
  prev = { at: now, cpu: cpuNow };
  return out.filter((p) => p.pid !== 0);
}

function nameOf(pid) {
  return processes().then((l) => (l.find((p) => p.pid === pid) || {}).name || '');
}

function killProcess(pid) {
  if (!Number.isInteger(pid) || pid <= 4) throw new Error('Этот процесс завершать нельзя');
  if (pid === process.pid) throw new Error('Z Admin не завершает сам себя');
  try { process.kill(pid); } catch (err) {
    throw new Error(err.code === 'EPERM' ? 'Нет прав: процесс запущен от администратора' : err.message);
  }
  return true;
}

module.exports = { systemInfo, processes, killProcess, nameOf };
