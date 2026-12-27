'use strict';

// Steam tunnel (test build). Same idea as Steam games that play over friends' accounts:
// the host opens a P2P listen socket of ISteamNetworkingSockets, the operator calls
// ConnectP2P(host SteamID). Steam finds a route (direct UDP or Valve's relays), so no
// ports, IPs or NAT matter. Runs as AppID 480 (Steamworks test app), so both need Steam
// running and the friends list shows "Spacewar".
//
// One Steam connection carries:
//   1 = bytes of ONE local TCP connection (reliable): the normal WebSocket signaling runs
//       through it unchanged, password check and encryption included
//   2 = WebRTC UDP datagrams (unreliable) when the direct WebRTC path can't be found
//   3 = the TCP side closed
// The DLL is Valve's official steam_api64.dll (vendor/steam), called through koffi.

const path = require('path');
const net = require('net');
const os = require('os');
const dgram = require('dgram');

const T_DATA = 1;
const T_MEDIA = 2;
const T_END = 3;

const CB_CONN_STATUS = 1221; // SteamNetConnectionStatusChangedCallback_t
const CB_JOIN_REQUESTED = 337; // GameRichPresenceJoinRequested_t (a friend's invite accepted in Steam)
const CFG_FORCE_RELAY_CLUSTER = 29; // SDRClient_ForceRelayCluster (checked by name at start)
const CB_SERVERS_CONNECTED = 101;
const CB_SERVERS_DISCONNECTED = 103; // Steam lost its servers (the internet dropped)
const CB_IPC_FAILURE = 117;          // the Steam client is gone (closed or crashed)
const CB_STEAM_SHUTDOWN = 704;       // Steam asks games to let it close
let inviteHandler = null;
let forcedPop = '';
const ST = { NONE: 0, CONNECTING: 1, FINDING_ROUTE: 2, CONNECTED: 3, CLOSED_BY_PEER: 4, PROBLEM: 5 };
const SEND_UNRELIABLE_NONAGLE = 1;
const SEND_RELIABLE_NONAGLE = 9;
const CFG = { SEND_BUFFER: 9, SEND_RATE_MIN: 10, SEND_RATE_MAX: 11 };
const IDENTITY_STEAMID = 16;
const CHUNK = 60 * 1024;
const MAX_PENDING_LINKS = 2;

let api = null;
let state = null; // { pipe, sockets, utils, friends, user, steamId, name }
let log = () => {};

function dllPath() {
  return path.join(__dirname, '..', '..', 'vendor', 'steam', 'steam_api64.dll').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
}

function lib() {
  if (api) return api;
  const koffi = require('koffi');
  const d = koffi.load(dllPath());
  const k32 = koffi.load('kernel32.dll');
  const f = (name, ret, args) => d.func(name, ret, args);
  api = {
    initFlat: f('SteamAPI_InitFlat', 'int', ['void *']),
    shutdown: f('SteamAPI_Shutdown', 'void', []),
    isRunning: f('SteamAPI_IsSteamRunning', 'bool', []),
    getPipe: f('SteamAPI_GetHSteamPipe', 'int32', []),
    mdInit: f('SteamAPI_ManualDispatch_Init', 'void', []),
    mdRun: f('SteamAPI_ManualDispatch_RunFrame', 'void', ['int32']),
    mdNext: f('SteamAPI_ManualDispatch_GetNextCallback', 'bool', ['int32', 'void *']),
    mdFree: f('SteamAPI_ManualDispatch_FreeLastCallback', 'void', ['int32']),
    sockets: f('SteamAPI_SteamNetworkingSockets_SteamAPI_v012', 'uintptr_t', []),
    utils: f('SteamAPI_SteamNetworkingUtils_SteamAPI_v004', 'uintptr_t', []),
    friendsI: f('SteamAPI_SteamFriends_v017', 'uintptr_t', []),
    userI: f('SteamAPI_SteamUser_v023', 'uintptr_t', []),
    loggedOn: f('SteamAPI_ISteamUser_BLoggedOn', 'bool', ['uintptr_t']),
    getSteamId: f('SteamAPI_ISteamUser_GetSteamID', 'uint64', ['uintptr_t']),
    personaName: f('SteamAPI_ISteamFriends_GetPersonaName', 'str', ['uintptr_t']),
    friendName: f('SteamAPI_ISteamFriends_GetFriendPersonaName', 'str', ['uintptr_t', 'uint64']),
    friendCount: f('SteamAPI_ISteamFriends_GetFriendCount', 'int', ['uintptr_t', 'int']),
    friendByIndex: f('SteamAPI_ISteamFriends_GetFriendByIndex', 'uint64', ['uintptr_t', 'int', 'int']),
    friendGame: f('SteamAPI_ISteamFriends_GetFriendGamePlayed', 'bool', ['uintptr_t', 'uint64', 'void *']),
    setRich: f('SteamAPI_ISteamFriends_SetRichPresence', 'bool', ['uintptr_t', 'str', 'str']),
    friendRich: f('SteamAPI_ISteamFriends_GetFriendRichPresence', 'str', ['uintptr_t', 'uint64', 'str']),
    initAuth: f('SteamAPI_ISteamNetworkingSockets_InitAuthentication', 'int', ['uintptr_t']),
    authStatus: f('SteamAPI_ISteamNetworkingSockets_GetAuthenticationStatus', 'int', ['uintptr_t', 'void *']),
    relayStatus: f('SteamAPI_ISteamNetworkingUtils_GetRelayNetworkStatus', 'int', ['uintptr_t', 'void *']),
    relayInit: f('SteamAPI_ISteamNetworkingUtils_InitRelayNetworkAccess', 'void', ['uintptr_t']),
    setCfgInt: f('SteamAPI_ISteamNetworkingUtils_SetGlobalConfigValueInt32', 'bool', ['uintptr_t', 'int', 'int32']),
    setCfgStr: f('SteamAPI_ISteamNetworkingUtils_SetGlobalConfigValueString', 'bool', ['uintptr_t', 'int', 'str']),
    cfgInfo: f('SteamAPI_ISteamNetworkingUtils_GetConfigValueInfo', 'str', ['uintptr_t', 'int', 'void *', 'void *']),
    popCount: f('SteamAPI_ISteamNetworkingUtils_GetPOPCount', 'int', ['uintptr_t']),
    popList: f('SteamAPI_ISteamNetworkingUtils_GetPOPList', 'int', ['uintptr_t', 'void *', 'int']),
    popPing: f('SteamAPI_ISteamNetworkingUtils_GetPingToDataCenter', 'int', ['uintptr_t', 'uint32', 'void *']),
    popDirect: f('SteamAPI_ISteamNetworkingUtils_GetDirectPingToPOP', 'int', ['uintptr_t', 'uint32']),
    pingFresh: f('SteamAPI_ISteamNetworkingUtils_CheckPingDataUpToDate', 'bool', ['uintptr_t', 'float']),
    utilsI: f('SteamAPI_SteamUtils_v010', 'uintptr_t', []),
    imageSize: f('SteamAPI_ISteamUtils_GetImageSize', 'bool', ['uintptr_t', 'int', 'void *', 'void *']),
    imageRGBA: f('SteamAPI_ISteamUtils_GetImageRGBA', 'bool', ['uintptr_t', 'int', 'void *', 'int']),
    friendState: f('SteamAPI_ISteamFriends_GetFriendPersonaState', 'int', ['uintptr_t', 'uint64']),
    friendAvatar: f('SteamAPI_ISteamFriends_GetMediumFriendAvatar', 'int', ['uintptr_t', 'uint64']),
    invite: f('SteamAPI_ISteamFriends_InviteUserToGame', 'bool', ['uintptr_t', 'uint64', 'str']),
    snRun: f('SteamAPI_ISteamNetworkingSockets_RunCallbacks', 'void', ['uintptr_t']),
    listenP2P: f('SteamAPI_ISteamNetworkingSockets_CreateListenSocketP2P', 'uint32', ['uintptr_t', 'int', 'int', 'void *']),
    closeListen: f('SteamAPI_ISteamNetworkingSockets_CloseListenSocket', 'bool', ['uintptr_t', 'uint32']),
    connectP2P: f('SteamAPI_ISteamNetworkingSockets_ConnectP2P', 'uint32', ['uintptr_t', 'void *', 'int', 'int', 'void *']),
    accept: f('SteamAPI_ISteamNetworkingSockets_AcceptConnection', 'int', ['uintptr_t', 'uint32']),
    closeConn: f('SteamAPI_ISteamNetworkingSockets_CloseConnection', 'bool', ['uintptr_t', 'uint32', 'int', 'str', 'bool']),
    send: f('SteamAPI_ISteamNetworkingSockets_SendMessageToConnection', 'int', ['uintptr_t', 'uint32', 'void *', 'uint32', 'int', 'void *']),
    recv: f('SteamAPI_ISteamNetworkingSockets_ReceiveMessagesOnConnection', 'int', ['uintptr_t', 'uint32', 'void *', 'int']),
    release: f('SteamAPI_SteamNetworkingMessage_t_Release', 'void', ['uintptr_t']),
    // copy native memory into our own Buffer (koffi.view over native memory kills Electron: V8 memory cage)
    copy: k32.func('__stdcall', 'RtlMoveMemory', 'void', ['void *', 'uintptr_t', 'uintptr_t']),
  };
  return api;
}

const big = (v) => BigInt.asUintN(64, BigInt(v));
function readNative(ptr, len) {
  const b = Buffer.alloc(len);
  if (len > 0) lib().copy(b, ptr, len);
  return b;
}
const cstr = (b, off, max) => { const s = b.subarray(off, off + max); const z = s.indexOf(0); return s.subarray(0, z < 0 ? max : z).toString('utf8'); };

function setLog(fn) { log = fn; }

const AVAIL = { '-102': 'нельзя', '-101': 'ошибка', '-100': 'было, пропало', '-10': 'повтор', 1: 'не начато', 2: 'ждёт', 3: 'идёт', 100: 'готово' };

/** Status of our Steam certificate and of Valve's network config (relays + trusted keys). */
function netStatus() {
  const a = lib();
  const ab = Buffer.alloc(4 + 256);
  const auth = a.authStatus(state.sockets, ab);
  const rb = Buffer.alloc(16 + 256);
  a.relayStatus(state.utils, rb);
  return {
    auth, authMsg: cstr(ab, 4, 256),
    relay: rb.readInt32LE(0), config: rb.readInt32LE(8), anyRelay: rb.readInt32LE(12), relayMsg: cstr(rb, 16, 256),
  };
}

/**
 * Wait until Steam gave us our certificate AND the network config (it carries the keys used to check
 * the other side's certificate). Connecting right after SteamAPI_Init failed live with
 * "Bad cert: CA key … is not known to us"; games never hit it because they sit in a menu first.
 */
async function ready(timeoutMs = 25000) {
  ensure();
  const t0 = Date.now();
  let last = '';
  for (;;) {
    if (!state) throw new Error('Steam закрыт. Запустите Steam и попробуйте ещё раз');
    const st = netStatus();
    const line = `сертификат: ${AVAIL[st.auth] || st.auth}${st.authMsg ? ' (' + st.authMsg + ')' : ''}, конфиг сети: ${AVAIL[st.config] || st.config}, серверы Valve: ${AVAIL[st.anyRelay] || st.anyRelay}`;
    if (line !== last) { log('steam: ' + line); last = line; }
    if (st.auth === 100 && st.config === 100) return true;
    if (st.auth <= -101 || Date.now() - t0 > timeoutMs) {
      log('steam: не дождались готовности Steam, пробуем всё равно');
      return false;
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Starts the Steam API once (AppID 480). Throws a readable error. */
function ensure(onLog) {
  if (onLog) log = onLog;
  if (state && health.stale && !links.size) reset('начинаем связь со Steam заново');
  wanted = true;
  startWatch();
  if (state) return { steamId: state.steamId, name: state.name };
  const a = lib();
  if (!a.isRunning()) throw new Error('Steam не запущен. Запустите Steam и войдите в аккаунт');
  process.env.SteamAppId = '480';
  process.env.SteamGameId = '480';
  const err = Buffer.alloc(1024);
  const r = a.initFlat(err);
  if (r !== 0) throw new Error('Не удалось подключиться к Steam: ' + (cstr(err, 0, 1024) || 'код ' + r));
  a.mdInit();
  const s = {
    pipe: a.getPipe(),
    sockets: a.sockets(),
    utils: a.utils(),
    friends: a.friendsI(),
    user: a.userI(),
  };
  s.steamId = big(a.getSteamId(s.user)).toString();
  s.name = a.personaName(s.friends) || '';
  a.relayInit(s.utils);
  a.initAuth(s.sockets); // our certificate from Steam; the trusted Valve keys come with the network config
  // Steam's default send rate (256 KB/s) is far too low for a screen picture
  a.setCfgInt(s.utils, CFG.SEND_RATE_MIN, 256 * 1024);
  a.setCfgInt(s.utils, CFG.SEND_RATE_MAX, 8 * 1024 * 1024);
  a.setCfgInt(s.utils, CFG.SEND_BUFFER, 4 * 1024 * 1024);
  a.setRich(s.friends, 'zadmin', '1');
  state = s;
  health = { pid: steamPid(), offline: !a.loggedOn(s.user), stale: false };
  log(`steam: вошли как ${s.name} (${s.steamId})`);
  if (forcedPop) setPop(forcedPop);
  startPolling();
  return { steamId: s.steamId, name: s.name };
}

// ---------------- Steam gone and back ----------------
// The Steam API is tied to the Steam client it was started with. When that client restarts, or loses its
// servers together with the internet, invites stop reaching this program (Steam no longer counts it as
// the running game) although everything here looks alive. So the watch below notices both and starts
// the API anew, as if Z Admin had been restarted. A connection that still works is never cut for it.

const WATCH_MS = 3000;
let wanted = false;   // Steam is used in this run: keep it working
let health = { pid: 0, offline: false, stale: false };
let watchTimer = null;
let watchNote = '';
let regGet = null;

/** Process ID of the running Steam client, 0 when it isn't running. */
function steamPid() {
  try {
    if (!regGet) regGet = require('koffi').load('advapi32.dll').func('__stdcall', 'RegGetValueW', 'int32', ['uintptr_t', 'str16', 'str16', 'uint32', 'void *', 'void *', 'void *']);
    const out = Buffer.alloc(4);
    const len = Buffer.alloc(4);
    len.writeUInt32LE(4, 0);
    const HKCU = 0x80000001;
    const RRF_RT_REG_DWORD = 0x10;
    return regGet(HKCU, 'Software\\Valve\\Steam\\ActiveProcess', 'pid', RRF_RT_REG_DWORD, null, out, len) === 0 ? out.readUInt32LE(0) : 0;
  } catch { return 0; }
}

function note(text) {
  if (text && text !== watchNote) log('steam: ' + text);
  watchNote = text;
}

/** Closes the API. A session waiting for its operator keeps waiting: relisten() opens its door again. */
function reset(why) {
  if (!state) return;
  log('steam: ' + why);
  for (const l of [...links.values()]) l.close('Steam перезапускается');
  if (listen) listen.socket = 0;
  try { lib().shutdown(); } catch (err) { log('steam: ' + err.message); }
  state = null;
}

let relistening = null;
function relisten() {
  if (!listen || listen.socket || relistening) return;
  relistening = ready().then(() => {
    if (!listen || listen.socket || !state) return;
    listen.socket = lib().listenP2P(state.sockets, 0, 0, null);
    log(listen.socket ? 'steam: снова ждём подключения' : 'steam: P2P-сокет не открылся, попробуем ещё раз');
  }).catch((err) => log('steam: ' + err.message)).finally(() => { relistening = null; });
}

function watch() {
  if (!wanted) return;
  try {
    const running = lib().isRunning();
    if (state) {
      const pid = steamPid();
      if (!running || (pid && health.pid && pid !== health.pid)) reset(running ? 'Steam перезапустился' : 'Steam закрыт, ждём, пока он снова запустится');
      else {
        const offline = !lib().loggedOn(state.user);
        if (offline && !health.offline) log('steam: нет связи с серверами Steam');
        if (!offline && health.offline) { log('steam: связь с серверами Steam вернулась'); health.stale = true; }
        health.offline = offline;
        // a live connection stays; the rest waits until it ends
        if (health.stale && !links.size) reset('начинаем связь со Steam заново, чтобы работали приглашения');
      }
    }
    if (!state && running) { ensure(); note(''); }
    if (state) relisten();
  } catch (err) { note(err.message); }
}

function startWatch() {
  if (watchTimer) return;
  watchTimer = setInterval(watch, WATCH_MS);
  if (watchTimer.unref) watchTimer.unref();
}

/** Z Admin should be reachable through Steam: also when Steam is started later than Z Admin. */
function keepAlive() {
  wanted = true;
  startWatch();
}

// ---------------- connections ----------------

const links = new Map(); // hConn -> Link
let listen = null;       // { socket, localPort }
let timer = null;
let idleSince = 0;

class Link {
  constructor(conn, role) {
    this.conn = conn;
    this.role = role; // 'host' | 'operator'
    this.peer = '';
    this.tcp = null;
    this.connected = false;
    this.closed = false;
    this.relay = null;
    this.onConnected = null;
    this.onClosed = null;
    this.created = Date.now();
  }

  sendRaw(type, payload, flags) {
    if (this.closed) return false;
    const b = Buffer.allocUnsafe(1 + payload.length);
    b[0] = type;
    payload.copy(b, 1);
    const r = lib().send(state.sockets, this.conn, b, b.length, flags, null);
    return r === 1;
  }

  sendData(buf) {
    for (let i = 0; i < buf.length; i += CHUNK) {
      if (!this.sendRaw(T_DATA, buf.subarray(i, i + CHUNK), SEND_RELIABLE_NONAGLE)) {
        log('steam: не удалось отправить данные (буфер полон), соединение закрыто');
        this.close('send failed');
        return;
      }
    }
  }

  attachTcp(sock) {
    this.tcp = sock;
    sock.setNoDelay(true);
    sock.on('data', (d) => this.sendData(d));
    sock.on('error', () => {});
    sock.on('close', () => {
      if (this.tcp !== sock) return;
      this.tcp = null;
      this.sendRaw(T_END, Buffer.alloc(0), SEND_RELIABLE_NONAGLE);
      setTimeout(() => this.close('tcp closed'), 300); // let the END reach the other side
    });
  }

  onMessage(b) {
    const type = b[0];
    if (type === T_DATA) { if (this.tcp) this.tcp.write(b.subarray(1)); }
    else if (type === T_MEDIA) { if (this.relay) this.relay.fromSteam(b.subarray(1)); }
    else if (type === T_END) { if (this.tcp) { const t = this.tcp; this.tcp = null; t.end(); } }
  }

  close(why) {
    if (this.closed) return;
    this.closed = true;
    links.delete(this.conn);
    try { lib().closeConn(state.sockets, this.conn, 0, String(why || '').slice(0, 100), true); } catch { /* gone */ }
    if (this.tcp) { const t = this.tcp; this.tcp = null; t.destroy(); }
    if (this.relay) { this.relay.close(); this.relay = null; }
    log(`steam: соединение ${this.conn} закрыто (${why || '-'})`);
    if (this.onClosed) this.onClosed(why);
  }
}

function peerLabel(id) {
  try {
    const n = lib().friendName(state.friends, big(id));
    if (n && n !== '[unknown]') return `Steam: ${n}`;
  } catch { /* ignore */ }
  return `Steam ID ${id}`;
}

function onStatus(b) {
  const hConn = b.readUInt32LE(0);
  const info = 8;
  const idType = b.readInt32LE(info);
  const peer = idType === IDENTITY_STEAMID ? b.readBigUInt64LE(info + 8).toString() : '';
  const listenSock = b.readUInt32LE(info + 144);
  const st = b.readInt32LE(info + 176);
  const endReason = b.readInt32LE(info + 180);
  const endDebug = cstr(b, info + 184, 128);
  let link = links.get(hConn);
  log(`steam: соединение ${hConn} состояние ${st}${peer ? ' от ' + peer : ''}${endReason ? ` (причина ${endReason} ${endDebug})` : ''}`);

  if (st === ST.CONNECTING && !link && listen && listenSock === listen.socket) {
    const pending = [...links.values()].filter((l) => l.role === 'host').length;
    if (pending >= MAX_PENDING_LINKS) {
      lib().closeConn(state.sockets, hConn, 0, 'busy', false);
      return;
    }
    link = new Link(hConn, 'host');
    link.peer = peer;
    links.set(hConn, link);
    const r = lib().accept(state.sockets, hConn);
    if (r !== 1) { log('steam: AcceptConnection вернул ' + r); link.close('accept failed'); }
    return;
  }
  if (!link) return;
  if (st === ST.CONNECTED && !link.connected) {
    link.connected = true;
    if (!link.peer) link.peer = peer;
    if (link.role === 'host' && listen) {
      const sock = net.connect({ host: '127.0.0.1', port: listen.localPort });
      link.attachTcp(sock);
      sock.once('connect', () => { if (listen) listen.labels.set(sock.localPort, peerLabel(link.peer)); });
    }
    if (link.onConnected) link.onConnected();
  } else if (st === ST.CLOSED_BY_PEER || st === ST.PROBLEM) {
    link.close(`${st === ST.CLOSED_BY_PEER ? 'закрыто другой стороной' : 'проблема со связью'}${endDebug || endReason ? `: ${endDebug || endReason}` : ''}`);
  }
}

const cbMsg = Buffer.alloc(24);
const msgPtrs = Buffer.alloc(8 * 64);

let tick = 0;
function poll() {
  if (!state) return;
  if (!links.size && !listen && ++tick % 25) return; // idle: ~10 times a second is enough
  const a = lib();
  try {
    a.mdRun(state.pipe);
    while (a.mdNext(state.pipe, cbMsg)) {
      const id = cbMsg.readInt32LE(4);
      const p = Number(cbMsg.readBigUInt64LE(8));
      const len = cbMsg.readInt32LE(16);
      try {
        if (id === CB_CONN_STATUS) {
          if (len !== 712) log(`steam: неожиданный размер колбэка ${len}`);
          onStatus(readNative(p, len));
        } else if (id === CB_JOIN_REQUESTED && len >= 8 + 1) {
          // a friend's invite was accepted here: GameRichPresenceJoinRequested_t { uint64 friend; char connect[256] }
          const b = readNative(p, Math.min(len, 264));
          const from = b.readBigUInt64LE(0).toString();
          const connect = cstr(b, 8, Math.min(256, b.length - 8));
          log(`steam: принято приглашение от ${from}`);
          if (inviteHandler) inviteHandler({ from, name: peerLabel(from).replace(/^Steam: /, ''), connect });
        } else if (id === CB_SERVERS_DISCONNECTED) {
          if (!health.offline) log('steam: нет связи с серверами Steam');
          health.offline = true;
        } else if (id === CB_SERVERS_CONNECTED) {
          if (health.offline) { log('steam: связь с серверами Steam вернулась'); health.stale = true; }
          health.offline = false;
        } else if (id === CB_IPC_FAILURE || id === CB_STEAM_SHUTDOWN) {
          log('steam: Steam закрывается');
          health.pid = -1; // the watch starts over with the next Steam
        }
      } finally {
        a.mdFree(state.pipe);
      }
    }
    a.snRun(state.sockets);
    for (const link of [...links.values()]) {
      if (!link.connected || link.closed) continue;
      for (;;) {
        const n = a.recv(state.sockets, link.conn, msgPtrs, 64);
        if (n <= 0) break;
        for (let i = 0; i < n; i++) {
          const m = Number(msgPtrs.readBigUInt64LE(i * 8));
          try {
            const head = readNative(m, 16);
            const data = Number(head.readBigUInt64LE(0));
            const size = head.readInt32LE(8);
            if (size > 0 && size <= 1024 * 1024) link.onMessage(readNative(data, size));
          } finally {
            a.release(m);
          }
        }
        if (n < 64) break;
      }
    }
  } catch (err) {
    log('steam: ошибка опроса ' + err.message);
  }
  if (links.size || listen) idleSince = 0;
  else if (!idleSince) idleSince = Date.now();
}

function startPolling() {
  if (timer) return;
  timer = setInterval(poll, 4);
}

// ---------------- host ----------------

/** Host: accept Steam connections and pipe each to the local signaling port. Returns the link for the operator. */
async function listenOn(localPort) {
  ensure();
  await ready();
  stopListening();
  const sock = lib().listenP2P(state.sockets, 0, 0, null);
  if (!sock) throw new Error('Steam не открыл P2P-сокет');
  listen = { socket: sock, localPort, labels: new Map() };
  startPolling();
  log(`steam: ждём подключения на ${state.steamId}`);
  return { steamId: state.steamId, name: state.name };
}

function stopListening() {
  if (!listen) return;
  try { if (state && listen.socket) lib().closeListen(state.sockets, listen.socket); } catch { /* ignore */ }
  listen = null;
  for (const l of [...links.values()]) if (l.role === 'host') l.close('сеанс остановлен');
}

/** Name shown to the host for a signaling TCP connection that came through Steam. */
function labelForLocalPort(port) {
  return listen ? listen.labels.get(port) || null : null;
}

// ---------------- operator ----------------

/** Operator: connect to a host's SteamID. Resolves with a 127.0.0.1 port that leads to the host's signaling. */
async function dial(steamId) {
  ensure();
  await ready();
  for (let attempt = 1; ; attempt++) {
    try {
      return await dialOnce(steamId);
    } catch (err) {
      if (attempt >= 3 || !/cert/i.test(err.message)) throw err;
      log(`steam: ошибка сертификата, попытка ${attempt + 1} через 3 с`);
      await new Promise((r) => setTimeout(r, 3000));
      await ready(10000);
    }
  }
}

function dialOnce(steamId, { timeoutMs = 30000 } = {}) {
  if (!/^\d{17}$/.test(steamId)) return Promise.reject(new Error('Неверный Steam ID'));
  if (steamId === state.steamId && !process.env.ZADMIN_STEAM_SELFTEST) return Promise.reject(new Error('Это ваш собственный Steam: подключаться нужно с другого аккаунта'));
  for (const l of [...links.values()]) if (l.role === 'operator') l.close('новое подключение');
  const id = Buffer.alloc(136);
  id.writeInt32LE(IDENTITY_STEAMID, 0);
  id.writeInt32LE(8, 4);
  id.writeBigUInt64LE(BigInt(steamId), 8);
  const conn = lib().connectP2P(state.sockets, id, 0, 0, null);
  if (!conn) return Promise.reject(new Error('Steam не создал соединение'));
  const link = new Link(conn, 'operator');
  link.peer = steamId;
  links.set(conn, link);
  startPolling();
  log(`steam: подключаемся к ${steamId}…`);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { link.close('тайм-аут'); reject(new Error('Steam не смог соединиться с пользователем за 30 секунд. У него должен быть запущен Z Admin в режиме Steam')); }, timeoutMs);
    link.onClosed = (why) => { clearTimeout(t); reject(new Error('Steam: ' + why)); };
    link.onConnected = () => {
      clearTimeout(t);
      link.onClosed = null;
      const srv = net.createServer({ noDelay: true }, (sock) => {
        srv.close();
        if (link.closed || link.tcp) return sock.destroy();
        link.attachTcp(sock);
      });
      srv.on('error', (err) => { link.close('local ' + err.message); reject(err); });
      srv.listen(0, '127.0.0.1', () => {
        log(`steam: соединение с ${steamId} установлено`);
        setTimeout(() => srv.close(), 15000); // one connection only
        resolve({ port: srv.address().port, close: () => link.close('оператор закрыл') });
      });
    };
  });
}

// ---------------- WebRTC media relay ----------------
// Chromium never sends WebRTC to 127.0.0.1, so the relay listens on this PC's LAN/VPN address and each side
// gives its OWN WebRTC an extra remote candidate <own LAN IP>:<relay port>. Everything WebRTC sends
// there goes through Steam to the other relay, which hands it to that side's WebRTC. ICE, DTLS and
// SRTP stay end-to-end; Steam just carries opaque datagrams.

function ownIps() {
  const set = new Set(['127.0.0.1']);
  let best = null;
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4') continue;
      set.add(a.address);
      if (!a.internal && !a.address.startsWith('169.254.') && !best) best = a.address;
    }
  }
  return { set, best };
}

class MediaRelay {
  constructor(link) {
    this.link = link;
    this.local = null;
    this.ips = ownIps();
    this.sock = dgram.createSocket('udp4');
    this.sock.on('error', (err) => log('steam relay: ' + err.message));
    this.sock.on('message', (msg, rinfo) => {
      if (!this.ips.set.has(rinfo.address)) return; // only this PC's own WebRTC
      if (!this.local || this.local.port !== rinfo.port || this.local.address !== rinfo.address) {
        if (!this.local) log(`steam relay: WebRTC найден на ${rinfo.address}:${rinfo.port}`);
        this.local = { address: rinfo.address, port: rinfo.port };
      }
      this.link.sendRaw(T_MEDIA, msg, SEND_UNRELIABLE_NONAGLE);
    });
    // bound to the one address WebRTC is told about, so replies come FROM that address (ICE checks it)
    this.ready = new Promise((r) => this.sock.bind(0, this.ips.best || '0.0.0.0', r));
  }

  fromSteam(buf) {
    if (this.local) this.sock.send(buf, this.local.port, this.local.address);
  }

  close() { try { this.sock.close(); } catch { /* ignore */ } }
}

/** For the renderer: where its WebRTC should send to reach the other side through Steam, or null. */
async function relayInfo(role) {
  const link = [...links.values()].filter((l) => l.connected && !l.closed && (!role || l.role === role)).pop();
  if (!link) return null;
  if (!link.relay) {
    link.relay = new MediaRelay(link);
    await link.relay.ready;
    log(`steam relay: порт ${link.relay.sock.address().port}`);
  }
  const ip = link.relay.ips.best;
  if (!ip) return null;
  return { ip, port: link.relay.sock.address().port };
}

function active() { return !!(listen || links.size); }

// ---------------- Valve relay servers ----------------

const CITIES = {
  ams: 'Амстердам', atl: 'Атланта', bom: 'Мумбаи', can: 'Гуанчжоу', dfw: 'Даллас', dxb: 'Дубай', eat: 'Мозес-Лейк (США)',
  eze: 'Буэнос-Айрес', fjr: 'Фуджейра', fra: 'Франкфурт', fsn: 'Фалькенштайн', gru: 'Сан-Паулу', gum: 'Гуам', hel: 'Хельсинки',
  hkg: 'Гонконг', iad: 'Вашингтон', jnb: 'Йоханнесбург', lax: 'Лос-Анджелес', lhr: 'Лондон', lim: 'Лима', maa: 'Ченнаи',
  mad: 'Мадрид', man: 'Манила', ord: 'Чикаго', par: 'Париж', scl: 'Сантьяго', sea: 'Сиэтл', seo: 'Сеул', sgp: 'Сингапур',
  sha: 'Шанхай', sto: 'Стокгольм', syd: 'Сидней', tsn: 'Тяньцзинь', tyo: 'Токио', vie: 'Вена', waw: 'Варшава',
};

/** SteamNetworkingPOPID -> "sto" / "sto2": three letters, an optional fourth one in the top byte. */
function popCode(id) {
  const c = [(id >>> 16) & 255, (id >>> 8) & 255, id & 255].map((x) => String.fromCharCode(x)).join('');
  const extra = (id >>> 24) & 255;
  return (c + (extra ? String.fromCharCode(extra) : '')).replace(/[^a-z0-9]/gi, '');
}

function popCity(code) {
  const base = code.slice(0, 3);
  if (CITIES[base]) return CITIES[base] + (code.length > 3 ? ` ${code.slice(3)}` : '');
  if (code.length === 4 && code[0] === 'd' && CITIES[code.slice(1)]) return CITIES[code.slice(1)] + ' (резерв)';
  return code.toUpperCase();
}

/** Valve relay servers with the ping from this PC (ms), best first. Waits up to `waitMs` for fresh pings. */
async function pops(waitMs = 8000) {
  ensure();
  const a = lib();
  const t0 = Date.now();
  while (!a.pingFresh(state.utils, 600) && Date.now() - t0 < waitMs) await new Promise((r) => setTimeout(r, 300));
  const n = a.popCount(state.utils);
  if (n <= 0) return [];
  const buf = Buffer.alloc(4 * n);
  const got = a.popList(state.utils, buf, n);
  const via = Buffer.alloc(4);
  const list = [];
  for (let i = 0; i < got; i++) {
    const id = buf.readUInt32LE(i * 4);
    const code = popCode(id);
    const ping = a.popPing(state.utils, id, via);
    if (code && ping >= 0) list.push({ code, city: popCity(code), ping });
  }
  return list.sort((x, y) => x.ping - y.ping);
}

/** '' = automatic (Steam picks), else a server code from pops(). Applies to new connections. */
function setPop(code) {
  const c = String(code || '').toLowerCase();
  if (c && !/^[a-z0-9]{3,4}$/.test(c)) return false;
  forcedPop = c;
  if (!state) return true;
  const a = lib();
  if (a.cfgInfo(state.utils, CFG_FORCE_RELAY_CLUSTER, null, null) !== 'SDRClient_ForceRelayCluster') return false;
  a.setCfgStr(state.utils, CFG_FORCE_RELAY_CLUSTER, c);
  log(`steam: сервер Valve ${c ? c + ' (' + popCity(c) + ')' : 'авто'}`);
  return true;
}

// ---------------- friends and invites ----------------

const STATES = ['не в сети', 'в сети', 'занят', 'отошёл', 'спит', 'хочет обменяться', 'хочет поиграть'];

function avatarUrl(steamId) {
  try {
    const a = lib();
    const img = a.friendAvatar(state.friends, BigInt(steamId));
    if (img <= 0) return null;
    const u = a.utilsI();
    const w = Buffer.alloc(4); const h = Buffer.alloc(4);
    if (!a.imageSize(u, img, w, h)) return null;
    const W = w.readUInt32LE(0); const H = h.readUInt32LE(0);
    if (!W || !H || W > 256 || H > 256) return null;
    const rgba = Buffer.alloc(W * H * 4);
    if (!a.imageRGBA(u, img, rgba, rgba.length)) return null;
    for (let i = 0; i < rgba.length; i += 4) { const r = rgba[i]; rgba[i] = rgba[i + 2]; rgba[i + 2] = r; } // -> BGRA
    return require('electron').nativeImage.createFromBitmap(rgba, { width: W, height: H }).toDataURL();
  } catch { return null; }
}

/** Steam friends: who is online and who has Z Admin open (rich presence zadmin=1), those first. */
function friends() {
  ensure();
  const a = lib();
  const n = a.friendCount(state.friends, 4); // k_EFriendFlagImmediate
  const list = [];
  for (let i = 0; i < n; i++) {
    const id = big(a.friendByIndex(state.friends, i, 4)).toString();
    const st = a.friendState(state.friends, BigInt(id));
    const zadmin = a.friendRich(state.friends, BigInt(id), 'zadmin') === '1';
    list.push({ id, name: a.friendName(state.friends, BigInt(id)) || id, online: st > 0, status: zadmin ? 'Z Admin открыт' : STATES[st] || '', zadmin, avatar: st > 0 ? avatarUrl(id) : null });
  }
  return list.sort((x, y) => (y.zadmin - x.zadmin) || (y.online - x.online) || x.name.localeCompare(y.name, 'ru'));
}

const CONNECT_PREFIX = 'zadmin1 ';

/** Host: send a private Steam invite carrying the link and password to one friend. */
function invite(steamId, link, password) {
  ensure();
  if (!/^\d{17}$/.test(String(steamId))) throw new Error('Неверный Steam ID');
  const connect = `${CONNECT_PREFIX}${link} ${password}`;
  if (Buffer.byteLength(connect) > 255) throw new Error('Приглашение не помещается в Steam');
  return lib().invite(state.friends, BigInt(steamId), connect);
}

/** Operator: fn({ from, name, link, password }) for an accepted invite whose link points to the inviter's own PC. */
function onInvite(fn) {
  inviteHandler = ({ from, name, connect }) => {
    if (!connect.startsWith(CONNECT_PREFIX)) return;
    const [link, password] = connect.slice(CONNECT_PREFIX.length).trim().split(/\s+/);
    const m = /^zsteam:\/\/(\d{17})\/s\/[0-9a-f]{24}$/i.exec(link || '');
    if (!m || m[1] !== from || !/^[A-Za-z0-9-]{6,40}$/.test(password || '')) { log('steam: приглашение отклонено (ссылка не на компьютер пригласившего)'); return; }
    fn({ from, name, link, password });
  };
}

/** ⚙ → Экспериментальное «Картинка только через Steam»: the switch is on and this is a Steam session. */
function steamOnly(settings) {
  return !!(settings && active() && (settings.get('lab', null) || {}).steamOnly === true);
}

/**
 * With «только через Steam» this side neither sends nor accepts normal ICE candidates, so WebRTC
 * can only use the Steam relay candidate (works when only ONE of the two turned it on).
 */
function filterSignal(data, settings) {
  if (!data || typeof data !== 'object' || !steamOnly(settings)) return data;
  if (data.candidate) return null;
  if (data.sdp && typeof data.sdp.sdp === 'string') {
    const sdp = data.sdp.sdp.split(/\r?\n/).filter((l) => !l.startsWith('a=candidate')).join('\r\n');
    return { ...data, sdp: { ...data.sdp, sdp } };
  }
  return data;
}

module.exports = { keepAlive, _test: { lib, watch, reset, get health() { return health; }, get state() { return state; }, get listen() { return listen; } }, pops, setPop, friends, invite, onInvite, steamOnly, filterSignal, setLog, ready, ensure, listenOn, stopListening, labelForLocalPort, dial, relayInfo, active, peerLabel };
