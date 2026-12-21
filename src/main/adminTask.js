'use strict';

// «Всегда с правами администратора»: a Task Scheduler task with the highest run level.
// Creating or deleting it asks Windows once (UAC). After that a normal start of Z Admin
// just runs the task (schtasks /run needs no UAC) and quits; the task starts Z Admin elevated.
// The elevated copy keeps the task pointed at the current exe (the file name changes with updates).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawnSync } = require('child_process');
const { app } = require('electron');

const SYS = process.env.SystemRoot || 'C:\\Windows';
const SCHTASKS = path.join(SYS, 'System32', 'schtasks.exe');
const PS = path.join(SYS, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const ELEVATED_FLAG = '--zadmin-elevated';

function product() {
  try { return require('../../package.json').build.productName || 'Z Admin'; } catch { return 'Z Admin'; }
}
const taskName = () => `${product()} (администратор)`;

/** What the task starts: the portable exe (its launcher unpacks / finds the app), or this exe in development. */
function target() {
  const portable = process.env.PORTABLE_EXECUTABLE_FILE;
  if (portable && fs.existsSync(portable)) return { exe: portable, args: `--zadmin-relaunch ${ELEVATED_FLAG}`, dir: path.dirname(portable) };
  const dev = app.isPackaged ? '' : `"${app.getAppPath()}" `;
  return { exe: process.execPath, args: `${dev}--zadmin-relaunch ${ELEVATED_FLAG}`, dir: path.dirname(process.execPath) };
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function taskXml(t) {
  const user = `${process.env.USERDOMAIN || os.hostname()}\\${process.env.USERNAME || os.userInfo().username}`;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Запускает ${xmlEsc(product())} с правами администратора без окна UAC (включено в настройках программы).</Description></RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEsc(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>false</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEsc(t.exe)}</Command>
      <Arguments>${xmlEsc(t.args)}</Arguments>
      <WorkingDirectory>${xmlEsc(t.dir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

const run = (file, args) => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, encoding: 'buffer' }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: stdout, err: stderr });
  });
});

/** The command the existing task runs, or null when there is no task. */
async function query() {
  const r = await run(SCHTASKS, ['/query', '/tn', taskName(), '/xml']);
  if (r.code !== 0) return null;
  const buf = r.out;
  const text = buf[0] === 0xff && buf[1] === 0xfe ? buf.toString('utf16le') : buf.toString('utf8');
  const m = /<Command>([^<]*)<\/Command>/.exec(text);
  const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return m ? unesc(m[1]) : '';
}

/** schtasks with these arguments, through one UAC prompt when this copy is not elevated. */
async function schtasks(args, elevated) {
  if (elevated) return run(SCHTASKS, args);
  const q = (v) => "'" + String(v).replace(/'/g, "''") + "'";
  const quoted = args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
  const cmd = `$p = Start-Process -FilePath ${q(SCHTASKS)} -ArgumentList ${q(quoted)} -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode`;
  return run(PS, ['-NoProfile', '-NonInteractive', '-Command', cmd]);
}

async function create(elevated) {
  const file = path.join(app.getPath('userData'), 'admin-task.xml');
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(target()), 'utf16le')]));
  try {
    const r = await schtasks(['/create', '/tn', taskName(), '/xml', file, '/f'], elevated);
    if (r.code !== 0) throw new Error(elevated ? 'Планировщик заданий не создал задачу' : 'Windows не дала разрешение (окно UAC закрыто или «Нет»)');
  } finally {
    fs.rmSync(file, { force: true });
  }
  if ((await query()) === null) throw new Error('Задача не появилась в Планировщике заданий');
}

async function remove(elevated) {
  if ((await query()) === null) return;
  const r = await schtasks(['/delete', '/tn', taskName(), '/f'], elevated);
  if (r.code !== 0 && (await query()) !== null) throw new Error('Не удалось удалить задачу (окно UAC закрыто или «Нет»)');
}

/**
 * At start, before any window: when the switch is on and this copy is not elevated, start the task
 * and tell the caller to quit. Never loops: the elevated copy carries --zadmin-elevated.
 */
function relaunchElevatedSync() {
  if (process.argv.includes(ELEVATED_FLAG)) return false;
  const r = spawnSync(SCHTASKS, ['/run', '/tn', taskName()], { windowsHide: true, timeout: 8000 });
  return r.status === 0;
}

/** Elevated copy: point the task at the current exe if it moved (update, other folder). No UAC needed. */
async function keepCurrent() {
  const cmd = await query();
  if (cmd === null) return 'missing';
  if (path.resolve(cmd).toLowerCase() === path.resolve(target().exe).toLowerCase()) return 'ok';
  await create(true);
  return 'updated';
}

module.exports = { taskXml, target, taskName, query, create, remove, relaunchElevatedSync, keepCurrent, ELEVATED_FLAG };
