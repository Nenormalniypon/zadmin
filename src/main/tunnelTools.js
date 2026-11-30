'use strict';

// What each tunnel needs on this PC, and installing / removing it from ⚙ → Туннели.
//  - cloudflared is downloaded from its GitHub release (SHA-256 from GitHub is checked);
//  - the SSH ones use Windows' own OpenSSH client (enabling it needs admin rights);
//  - srv.us also needs an SSH key: we make one just for it;
//  - localtunnel and the direct mode need nothing.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { ensureCloudflared, findCloudflared } = require('./cloudflared');
const tunnels = require('./tunnel');

const sys32 = (...p) => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', ...p);

function createTunnelTools({ userData }) {
  const binDir = path.join(userData, 'bin');
  const keyFile = path.join(userData, 'ssh', 'zadmin_srvus_ed25519');
  const exists = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const size = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
  const sshOk = () => exists(sys32('OpenSSH', 'ssh.exe'));

  async function status() {
    const cf = await findCloudflared(binDir);
    const ownCf = !!cf && path.dirname(cf) === binDir;
    return tunnels.providerList().map((p) => {
      const kind = tunnels.PROVIDERS[p.id].kind;
      const st = { ...p, kind, installed: true, canInstall: false, canRemove: false, detail: '' };
      if (p.id === 'cloudflare') {
        st.installed = !!cf;
        st.canInstall = !cf;
        st.canRemove = ownCf;
        st.detail = cf ? (ownCf ? `скачан, ${(size(cf) / 1048576).toFixed(1)} МБ` : 'найден в системе') : 'не скачан, около 60 МБ';
      } else if (kind === 'ssh') {
        const needKey = !!tunnels.PROVIDERS[p.id].needsKey;
        const key = !needKey || exists(keyFile);
        st.installed = sshOk() && key;
        st.canInstall = !st.installed;
        st.canRemove = needKey && exists(keyFile);
        st.detail = !sshOk() ? 'нужен SSH-клиент Windows (установка попросит права администратора)'
          : needKey ? (key ? 'SSH есть, ключ для srv.us создан' : 'SSH есть, нужен ключ для srv.us') : 'SSH-клиент Windows установлен';
      } else {
        st.detail = 'ничего устанавливать не нужно';
      }
      return st;
    });
  }

  function run(file, args, timeout = 120000) {
    return new Promise((resolve, reject) => {
      execFile(file, args, { timeout, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve(String(stdout))));
    });
  }

  async function installOpenSsh() {
    if (sshOk()) return;
    // Add-WindowsCapability needs admin: run it in an elevated PowerShell and wait
    const inner = 'Add-WindowsCapability -Online -Name OpenSSH.Client~~~~0.0.1.0';
    const ps = sys32('WindowsPowerShell', 'v1.0', 'powershell.exe');
    const cmd = `Start-Process -FilePath '${ps.replace(/'/g, "''")}' -ArgumentList '-NoProfile','-Command','${inner}' -Verb RunAs -Wait -WindowStyle Hidden`;
    try { await run(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], 10 * 60000); } catch (err) {
      throw new Error('Установка SSH отменена или не удалась: ' + err.message);
    }
    if (!sshOk()) throw new Error('SSH-клиент так и не появился. Включите его вручную: Параметры → Приложения → Дополнительные компоненты → «Клиент OpenSSH»');
  }

  async function makeKey() {
    if (exists(keyFile)) return;
    await fsp.mkdir(path.dirname(keyFile), { recursive: true });
    await run(sys32('OpenSSH', 'ssh-keygen.exe'), ['-q', '-t', 'ed25519', '-N', '', '-C', 'z-admin srv.us', '-f', keyFile]);
    if (!exists(keyFile)) throw new Error('ssh-keygen не создал ключ');
  }

  async function install(id, onProgress = () => {}) {
    const p = tunnels.PROVIDERS[id];
    if (!p) throw new Error('Неизвестный туннель');
    if (id === 'cloudflare') return ensureCloudflared(binDir, () => {}, onProgress);
    if (p.kind === 'ssh') {
      await installOpenSsh();
      if (p.needsKey) await makeKey();
      return true;
    }
    return true;
  }

  async function remove(id) {
    const p = tunnels.PROVIDERS[id];
    if (!p) throw new Error('Неизвестный туннель');
    if (id === 'cloudflare') { await fsp.rm(path.join(binDir, 'cloudflared.exe'), { force: true }); return true; }
    if (p.kind === 'ssh' && p.needsKey) { await fsp.rm(keyFile, { force: true }); await fsp.rm(keyFile + '.pub', { force: true }); return true; }
    throw new Error('Этот туннель нечего удалять: он встроен в Windows или в программу');
  }

  return { status, install, remove, binDir, keyFile };
}

module.exports = { createTunnelTools };
