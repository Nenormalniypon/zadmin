'use strict';
// Helpers for test/run.js: DevTools connection to a running copy, a network that can go silent,
// starting and stopping copies of the app.
const { spawn, execFileSync } = require('child_process');
const dgram = require('dgram');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const WebSocket = require('ws');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Repeats fn until it returns something truthy; errors count as "not yet". */
async function until(what, fn, ms = 15000, step = 250) {
  const end = Date.now() + ms;
  let last = '';
  for (;;) {
    try { const v = await fn(); if (v) return v; last = ''; } catch (err) { last = err.message; }
    if (Date.now() > end) throw new Error(`не дождались: ${what}${last ? ` (${last})` : ''}`);
    await sleep(step);
  }
}

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer().on('error', rej);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); });
});

const targets = (port) => new Promise((res, rej) => {
  http.get(`http://127.0.0.1:${port}/json`, (r) => {
    let b = '';
    r.on('data', (c) => { b += c; });
    r.on('end', () => { try { res(JSON.parse(b)); } catch (err) { rej(err); } });
  }).on('error', rej);
});

/** One window of the app: ev(code) runs code in it, send(method) is a raw DevTools call. */
function attach(url) {
  return new Promise((res, rej) => {
    const ws = new WebSocket(url);
    const wait = new Map();
    let id = 0;
    const send = (method, params = {}) => new Promise((ok, fail) => {
      if (ws.readyState !== WebSocket.OPEN) { fail(new Error('окно закрыто')); return; }
      const i = ++id;
      wait.set(i, { ok, fail });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    ws.on('message', (m) => {
      const d = JSON.parse(m);
      const w = d.id && wait.get(d.id);
      if (!w) return;
      wait.delete(d.id);
      if (d.error) w.fail(new Error(d.error.message)); else w.ok(d.result);
    });
    ws.on('close', () => { for (const w of wait.values()) w.fail(new Error('окно закрыто')); wait.clear(); });
    ws.on('error', rej);
    ws.on('open', () => res({
      send,
      close: () => ws.close(),
      ev: async (code) => {
        const r = await send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
        return r.result.value;
      },
    }));
  });
}

/** A copy of Z Admin with its own profile, temp folder and downloads. */
class Copy {
  constructor(name, root, { exe, electron, app }) {
    this.name = name;
    this.dir = path.join(root, name);
    this.downloads = path.join(this.dir, 'downloads');
    this.start = { exe, electron, app, tmp: path.join(root, 'tmp') };
  }

  async launch() {
    fs.mkdirSync(this.downloads, { recursive: true });
    fs.mkdirSync(this.start.tmp, { recursive: true });
    fs.writeFileSync(path.join(this.dir, 'settings.json'), JSON.stringify({ onboarded: true, tunnel: 'direct', updateAuto: false }));
    this.port = await freePort();
    const { exe, electron, app, tmp } = this.start;
    const args = [`--user-data-dir=${this.dir}`, `--remote-debugging-port=${this.port}`,
      // nothing is heard and the real microphone is not used
      '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
      // the two windows cover each other, a covered one must keep working at full speed
      '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'];
    const env = { ...process.env, TEMP: tmp, TMP: tmp, ZADMIN_E2E: this.downloads };
    delete env.ELECTRON_RUN_AS_NODE;
    spawn(exe || electron, exe ? args : [app, ...args], { env, stdio: 'ignore' });
    this.page = await this.window((u) => u.includes('index.html'), 60000);
    await until('главное окно', () => this.page.ev('!!window.zadmin && !!customElements.get("m3e-button")'), 30000);
    // the microphone can be "unplugged": unplugMic() / plugMic()
    await this.page.ev(`(() => {
      const md = navigator.mediaDevices, real = md.getUserMedia.bind(md);
      const mics = [];
      let gone = false, quiet = false;
      md.getUserMedia = async (c) => {
        if (gone && c.audio) throw new DOMException('Requested device not found', 'NotFoundError');
        const s = await real(c);
        mics.push(...s.getAudioTracks());
        if (!quiet || !c.audio || c.video) return s;
        const ctx = new AudioContext(), g = ctx.createGain(), d = ctx.createMediaStreamDestination();
        g.gain.value = 0.1;
        ctx.createMediaStreamSource(s).connect(g).connect(d);
        mics.push(...d.stream.getAudioTracks());
        return d.stream;
      };
      window.__unplugMic = () => { gone = true; for (const t of mics.splice(0)) { t.stop(); t.dispatchEvent(new Event('ended')); } };
      window.__quietMic = () => { quiet = true; window.__unplugMic(); gone = false; };
      window.__plugMic = () => { gone = false; };
    })()`);
    await sleep(1500);
  }

  /** How loud the other side's voice arrives in this copy (energy per second, before this copy's own volume). */
  async heard(element, ms = 2500) {
    const energy = () => this.page.ev(`(async () => {
      const s = document.getElementById(${JSON.stringify(element)}).srcObject;
      const r = s && window.__pc.getReceivers().find((x) => x.track === s.getAudioTracks()[0]);
      if (!r) throw new Error('нет дорожки голоса');
      let e = null;
      (await r.getStats()).forEach((x) => { if (x.type === 'inbound-rtp') e = [x.totalAudioEnergy, x.totalSamplesDuration]; });
      return e;
    })()`);
    const a = await energy();
    await sleep(ms);
    const b = await energy();
    return b[1] > a[1] ? (b[0] - a[0]) / (b[1] - a[1]) : 0;
  }

  /** A window of this copy by its address. */
  window(test, ms = 15000) {
    return until(`окно (${this.name})`, async () => {
      const t = (await targets(this.port)).find((x) => x.type === 'page' && test(x.url));
      return t && attach(t.webSocketDebuggerUrl);
    }, ms);
  }

  async windows(test) {
    const list = (await targets(this.port)).filter((x) => x.type === 'page' && test(x.url));
    return Promise.all(list.map((t) => attach(t.webSocketDebuggerUrl)));
  }

  log() { try { return fs.readFileSync(path.join(this.dir, 'zadmin.log'), 'utf8'); } catch { return ''; } }
}

/** Processes whose command line contains text: [{ pid, line }]. */
function processes() {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-CimInstance Win32_Process | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress'],
  { encoding: 'utf8', maxBuffer: 1 << 26, windowsHide: true });
  return JSON.parse(out).map((p) => ({ pid: p.ProcessId, name: p.Name || '', line: p.CommandLine || '' }));
}

/** Stops only the copies started from this run folder. */
function killAll(root) {
  for (const p of processes()) {
    if (p.pid !== process.pid && p.line.includes(`--user-data-dir=${root}`)) { try { process.kill(p.pid); } catch { /* gone already */ } }
  }
}

/** Is the sound helper of a copy running? Its argument is the process ID of that copy. */
function soundHelper(copy) {
  const all = processes();
  const own = new Set(all.filter((p) => p.line.includes(`--user-data-dir=${copy.dir}`)).map((p) => String(p.pid)));
  return all.some((p) => /^zaudiocap/i.test(p.name) && own.has(p.line.trim().split(/\s+/).pop()));
}

/**
 * The network between the two copies: signaling (TCP) and picture/sound (UDP) go through here.
 * down = true loses every packet without telling anyone, like a dropped Wi-Fi.
 */
class Network {
  constructor() { this.down = false; this.tcp = new Set(); this.udp = new Map(); this.socks = []; }

  link(url) {
    const u = new URL(url);
    this.ip = u.hostname;
    const port = Number(u.port); // u.port becomes ours below
    return new Promise((res, rej) => {
      const srv = net.createServer((c) => {
        if (this.down) { c.destroy(); return; }
        const s = net.connect(port, this.ip);
        const pair = [c, s];
        this.tcp.add(pair);
        c.on('data', (d) => { if (!this.down) s.write(d); });
        s.on('data', (d) => { if (!this.down) c.write(d); });
        const kill = () => { c.destroy(); s.destroy(); this.tcp.delete(pair); };
        for (const x of pair) { x.on('error', kill); x.on('close', kill); }
      }).on('error', rej);
      this.socks.push(srv);
      srv.listen(0, this.ip, () => { u.port = String(srv.address().port); res(u.href); });
    });
  }

  udpPort(port) {
    if (!this.udp.has(port)) {
      this.udp.set(port, new Promise((res) => {
        const front = dgram.createSocket('udp4');
        const back = dgram.createSocket('udp4');
        this.socks.push(front, back);
        let peer = null;
        front.on('message', (m, r) => { peer = r; if (!this.down) back.send(m, port, this.ip); });
        back.on('message', (m) => { if (!this.down && peer) front.send(m, peer.port, peer.address); });
        front.on('error', () => {});
        back.on('error', () => {});
        back.bind(0, this.ip, () => front.bind(0, this.ip, () => res(front.address().port)));
      }));
    }
    return this.udp.get(port);
  }

  /** Puts itself between the two: the host gets no addresses, the operator gets ours instead of the host's. */
  async wire(host, op) {
    await host.page.ev(`(() => {
      const P = RTCPeerConnection.prototype, srd = P.setRemoteDescription;
      P.addIceCandidate = () => Promise.resolve();
      P.setRemoteDescription = function (d) {
        window.__pc = this;
        return srd.call(this, d && d.sdp ? { type: d.type, sdp: d.sdp.split('\\r\\n').filter((l) => !l.startsWith('a=candidate')).join('\\r\\n') } : d);
      };
    })()`);
    await op.page.ev(`(() => {
      const make = RTCPeerConnection.prototype.createDataChannel;
      RTCPeerConnection.prototype.createDataChannel = function (label, o) { const c = make.call(this, label, o); if (label === 'control') window.__control = c; return c; };
      window.__cands = [];
      const P = RTCPeerConnection.prototype, add = P.addIceCandidate, srd = P.setRemoteDescription;
      P.addIceCandidate = function (c) {
        const s = (c && c.candidate) || '';
        if (/ udp /i.test(s)) window.__cands.push({ s, pc: this, mid: c.sdpMid, idx: c.sdpMLineIndex });
        return Promise.resolve();
      };
      P.setRemoteDescription = function (d) {
        window.__pc = this;
        if (!d || !d.sdp) return srd.call(this, d);
        const lines = d.sdp.split('\\r\\n');
        for (const l of lines) if (l.startsWith('a=candidate') && / udp /i.test(l)) window.__cands.push({ s: l.slice(2), pc: this, idx: 0 });
        return srd.call(this, { type: d.type, sdp: lines.filter((l) => !l.startsWith('a=candidate')).join('\\r\\n') });
      };
      window.__addCand = (i, s) => { const c = window.__cands[i]; const pc = c.pc; c.pc = null; if (s) add.call(pc, { candidate: s, sdpMid: c.mid, sdpMLineIndex: c.idx }).catch(() => { c.pc = pc; }); };
    })()`);
    this.timer = setInterval(() => this.pump(op).catch(() => {}), 400);
  }

  async pump(op) {
    const list = await op.page.ev('window.__cands.map((c, i) => (c.pc && c.pc.remoteDescription ? [i, c.s] : null)).filter(Boolean)');
    for (const [i, s] of list) {
      const f = s.split(' '); // candidate:… 1 udp <prio> <addr> <port> typ host …
      let line = '';
      if (f[7] === 'host' && Number(f[5])) { f[5] = String(await this.udpPort(Number(f[5]))); f[4] = this.ip; line = f.join(' '); }
      await op.page.ev(`window.__addCand(${i}, ${JSON.stringify(line)})`);
    }
  }

  drop() { this.down = true; }

  restore() {
    this.down = false;
    for (const pair of [...this.tcp]) for (const s of pair) s.destroy(); // the router forgot the old connections
  }

  close() {
    clearInterval(this.timer);
    for (const pair of this.tcp) for (const s of pair) s.destroy();
    for (const s of this.socks) { try { s.close(); } catch { /* closed */ } }
  }
}

module.exports = { sleep, until, Copy, Network, killAll, soundHelper };
