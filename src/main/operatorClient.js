'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const P = require('../shared/protocol');
const A = require('./authProto');
const { verifyPeer } = require('./identity');

const { isTunnelHost } = require('./tunnel');

/** VPN / LAN ranges a direct link may point to: Radmin 26/8, Hamachi 25/8, CGNAT 100.64/10 (Tailscale, ZeroTier), private LANs. */
function isPrivateIp(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([m[1], m[2], m[3], m[4]].some((x) => Number(x) > 255)) return false;
  return a === 26 || a === 25 || a === 10 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Accepts only https://<known free tunnel host>/s/<24 hex> (no port, credentials, query or fragment),
 * or a direct ws://<VPN/LAN IPv4>:<port>/s/<24 hex> made by the "Radmin VPN / локальная сеть" mode.
 * Returns [scheme, host(:port), channel].
 */
function parseLink(link) {
  let u;
  try { u = new URL(String(link || '').trim()); } catch { return null; }
  const host = u.hostname.toLowerCase();
  if (u.username || u.password || u.search || u.hash) return null;
  const m = u.pathname.toLowerCase().match(/^\/s\/([0-9a-f]{24})$/);
  if (!m) return null;
  if (u.protocol === 'zsteam:' && /^\d{17}$/.test(host) && !u.port) return ['steam', host, m[1]];
  if (u.protocol === 'https:' && !u.port && isTunnelHost(host)) return ['wss', host, m[1]];
  if (u.protocol === 'ws:' && u.port && isPrivateIp(host)) return ['ws', `${host}:${u.port}`, m[1]];
  return null;
}

/**
 * Operator-side signaling client. Runs in the MAIN process (Node `ws`), so:
 *  - it sends no Origin header (the host refuses anything that looks like a browser),
 *  - TLS certificates are verified by Node,
 *  - the password-derived keys never enter the renderer.
 * Events: 'permission' (granted), 'signal' (data), 'closed' (reason).
 */
class OperatorClient extends EventEmitter {
  constructor(identity) {
    super();
    this.identity = identity;
    this.ws = null;
    this.channel = null;
    this.closedByUs = false;
    this.host = null;
  }

  static validLink(link) {
    return !!parseLink(link);
  }

  /** `link` is a tunnel URL or a direct ws:// link. */
  async connect({ link, password, requested, encrypt = false }) {
    const m = parseLink(link);
    if (!m) throw new Error('Неверная ссылка. Скопируйте ссылку из Z Admin друга целиком');
    if (A.normalizePassword(password).length !== 12) throw new Error('Пароль состоит из 12 символов, например ABCD-EFGH-JKLM');

    let url = OperatorClient.urlFor(m[1], m[2], m[0]);
    if (m[0] === 'steam') {
      // Steam carries the same WebSocket bytes; locally it looks like ws://127.0.0.1:<port>
      const steamNet = require('./steamNet');
      const s = await steamNet.dial(m[1]);
      this.steamClose = s.close;
      if (this.closedByUs) { s.close(); throw new Error('Отменено'); }
      url = `ws://127.0.0.1:${s.port}/s/${m[2]}`;
    }
    return this.connectWs(url, { password, requested, encrypt });
  }

  connectWs(url, { password, requested, encrypt }) {
    const ws = new WebSocket(url, [A.APP_PROTOCOL], {
      headers: { [A.CLIENT_HEADER]: '2', 'bypass-tunnel-reminder': '1' },
      handshakeTimeout: 15000,
      maxPayload: 256 * 1024,
    });
    this.ws = ws;

    return new Promise((resolve, reject) => {
      let settled = false;
      let key = null;
      let useEnc = false;
      let encK = null;
      let sN = null;
      let cN = null;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try { ws.terminate(); } catch { /* ignore */ }
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error('Тайм-аут подключения')), 25000);

      ws.on('unexpected-response', (_req, res) => fail(new Error(res.statusCode === 404
        ? 'Сеанс не найден. Ссылка устарела или его уже остановили'
        : `Сервер ответил ${res.statusCode}`)));
      ws.on('error', (err) => fail(new Error('Не удалось подключиться: ' + err.message)));
      // tunnels drop a silent WebSocket; the host pings too, both directions keep it alive
      // and when the answers stop coming (the internet dropped), the socket is dead even if TCP doesn't know yet.
      // Only counted once a pong came at all: some tunnel could swallow them.
      let lastPong = 0;
      ws.on('pong', () => { lastPong = Date.now(); });
      const keepalive = typeof ws.ping === 'function' ? setInterval(() => {
        if (lastPong && Date.now() - lastPong > 30000) { try { ws.terminate(); } catch { /* gone */ } return; }
        try { ws.ping(); } catch { /* closing */ }
      }, 10000) : null;
      ws.on('close', () => {
        clearInterval(keepalive);
        if (!settled) return fail(new Error('Соединение закрыто'));
        if (!this.closedByUs) this.emit('closed', 'Пользователь завершил сеанс');
      });

      let queue = Promise.resolve();
      ws.on('message', (raw, isBinary) => {
        queue = queue.then(async () => {
          if (isBinary) return ws.terminate();
          let msg;
          try { msg = JSON.parse(raw.toString()); } catch { return ws.terminate(); }
          if (!msg || typeof msg !== 'object') return ws.terminate();

          if (!this.channel) {
            if (msg.type === P.WS_HELLO && !key) {
              if (!A.isHex(msg.nonce, 16) || !A.isHex(msg.salt, 16) || msg.iterations !== A.KDF_ITERATIONS) {
                return fail(new Error('Неверный ответ сервера'));
              }
              sN = msg.nonce;
              cN = crypto.randomBytes(16).toString('hex');
              // encrypted when this side or the host turned it on, and the host's version can do it
              const canEnc = Array.isArray(msg.caps) && msg.caps.includes(A.ENC_CAP);
              useEnc = encrypt || msg.enc === true;
              if (useEnc && !canEnc) {
                return fail(new Error('У пользователя старая версия Z Admin без шифрования служебного канала. Обновитесь оба до 0.5.0 или выключите шифрование в «Экспериментальном».'));
              }
              key = await A.deriveKey(password, Buffer.from(msg.salt, 'hex'));
              const proof = A.hmac(key, A.transcript.joinProof(sN, cN)).toString('hex');
              const ident = { pub: this.identity.pubB64, sig: this.identity.sign(A.transcript.operatorId(sN, cN, proof)), requested };
              if (useEnc) {
                encK = A.encKeys(key, sN, cN);
                ws.send(JSON.stringify({ type: P.WS_JOIN, cnonce: cN, proof, enc: 1, box: A.boxSeal(encK.box, 'join-c2s', 0, ident) }));
              } else {
                ws.send(JSON.stringify({ type: P.WS_JOIN, cnonce: cN, proof, ...ident }));
              }
              return;
            }
            if (msg.type === P.WS_JOIN_OK && key) {
              // Mutual auth: the host must prove it knows the password too.
              if (!A.safeEqualHex(msg.proof, A.hmac(key, A.transcript.serverProof(sN, cN)))) {
                return fail(new Error('Другая сторона не подтвердила пароль, соединение прервано'));
              }
              let ident = msg;
              if (useEnc) {
                ident = msg.enc === 1 ? A.boxOpen(encK.box, 'join-s2c', 0, msg.box) : null;
                if (!ident) return fail(new Error('Ответ пользователя не расшифровался, соединение прервано'));
              }
              const host = verifyPeer(ident.pub, A.transcript.hostId(sN, cN, msg.proof), ident.sig);
              if (!host) return fail(new Error('Не удалось проверить ID пользователя'));
              this.host = host;
              this.channel = new A.SecureChannel(A.hmac(key, A.transcript.session(sN, cN)), 'c2s', 's2c', useEnc ? encK.channel : null);
              settled = true;
              clearTimeout(timer);
              resolve({ hostId: host.id, hostFp: host.fingerprint, encrypted: useEnc });
              return;
            }
            if (msg.type === P.WS_JOIN_REJECTED) {
              return fail(new Error(typeof msg.reason === 'string' ? msg.reason.slice(0, 200).replace('Сессия больше недействительна', 'Сеанс больше недействителен') : 'Отклонено'));
            }
            return ws.terminate();
          }

          const inner = this.channel.open(msg);
          if (!inner) return ws.terminate();
          if (inner.type === P.WS_PERMISSION_RESPONSE && inner.granted && typeof inner.granted === 'object') {
            this.emit('permission', P.normalizeGrant(inner.granted));
          } else if (inner.type === P.WS_SIGNAL && inner.data && typeof inner.data === 'object') {
            this.emit('signal', inner.data);
          }
        }).catch((err) => fail(err));
      });
    });
  }

  sas() {
    return this.channel ? A.sasEmoji(this.channel.key) : [];
  }

  sendSignal(data) {
    if (!this.channel || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(this.channel.seal({ type: P.WS_SIGNAL, data }));
  }

  close() {
    this.closedByUs = true;
    if (this.ws) { try { this.ws.close(); } catch { /* ignore */ } }
    if (this.steamClose) { const f = this.steamClose; this.steamClose = null; setTimeout(f, 500); }
  }
}

/** wss URL for a validated tunnel host + channel (overridable only by in-process test harnesses). */
OperatorClient.urlFor = (host, channel, scheme = 'wss') => `${scheme === 'ws' ? 'ws' : 'wss'}://${host}/s/${channel}`;

module.exports = { OperatorClient, parseLink, isPrivateIp };
