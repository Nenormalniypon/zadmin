'use strict';

const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const P = require('../shared/protocol');
const A = require('./authProto');
const { verifyPeer } = require('./identity');

const MAX_FAILED_ATTEMPTS = 10;
const MIN_ATTEMPT_INTERVAL_MS = 1500;
const UNAUTH_SOCKET_TIMEOUT_MS = 20000;
const MAX_FRAME = 256 * 1024;
// Tunnels (Cloudflare ~100 s, SSH ones too) drop a WebSocket that stays silent. Once the video goes
// over WebRTC nothing else travels here, so keep it busy with ping frames.
const KEEPALIVE_MS = 20000;

/**
 * Host-side signaling server. Bound to 127.0.0.1 and reachable from the
 * internet ONLY through the Cloudflare quick tunnel.
 *
 * Every connection comes from cloudflared (127.0.0.1), so the peer address
 * proves nothing - nothing on the socket is trusted until the password proof
 * passes. The host's own UI talks to the main process over IPC, never here.
 *
 * Browsers are refused before the WebSocket upgrade: a browser ALWAYS sends an
 * `Origin` header on WebSocket requests and cannot add custom headers, while
 * Z Admin's client (Node `ws` in the main process) sends no Origin and does
 * send `x-zadmin-client`. Plain HTTP requests get a 404.
 */
class SignalingServer {
  constructor({ identity, ipHeader = 'cf-connecting-ip', onPermissionRequest, onOperatorBack, onOperatorSignal, onOperatorLeft, onInvalidated, onLog }) {
    this.identity = identity;
    this.ipHeader = ipHeader;
    this.onPermissionRequest = onPermissionRequest;
    this.onOperatorBack = onOperatorBack;
    this.onOperatorSignal = onOperatorSignal;
    this.onOperatorLeft = onOperatorLeft;
    this.onInvalidated = onInvalidated || (() => {});
    this.onLog = onLog || (() => {});

    this.channelPath = '/s/' + crypto.randomBytes(12).toString('hex');
    this.password = A.generatePassword();
    this.salt = crypto.randomBytes(16);
    this.key = null;

    this.operatorSocket = null;
    this.used = false;
    this.failedAttempts = 0;
    this.lastAttemptAt = 0;
    this.invalidated = false;
    // ID of the operator who already has the rights: only it may come back (its internet dropped)
    this.resumeId = null;
  }

  /** `bindHost`: 127.0.0.1 behind a tunnel, or this PC's Radmin/LAN address for a direct link. */
  async start({ bindHost = '127.0.0.1' } = {}) {
    this.direct = bindHost !== '127.0.0.1';
    this.key = await A.deriveKey(this.password, this.salt);

    this.httpServer = http.createServer((req, res) => {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
    });
    this.httpServer.headersTimeout = 10000;
    this.httpServer.requestTimeout = 10000;

    this.wss = new WebSocketServer({
      server: this.httpServer,
      path: this.channelPath,
      maxPayload: MAX_FRAME,
      handleProtocols: (protocols) => (protocols.has(A.APP_PROTOCOL) ? A.APP_PROTOCOL : false),
      verifyClient: ({ req }, cb) => {
        if (req.headers.origin !== undefined) return cb(false, 404, 'Not found'); // any browser
        if (req.headers[A.CLIENT_HEADER] !== '2') return cb(false, 404, 'Not found');
        cb(true);
      },
    });
    this.wss.on('connection', (ws, req) => this.handleConnection(ws, req));

    await new Promise((resolve, reject) => {
      this.httpServer.once('error', reject);
      this.httpServer.listen(0, bindHost, resolve);
    });
    this.port = this.httpServer.address().port;
    this.keepalive = setInterval(() => {
      for (const c of this.wss ? this.wss.clients : []) { try { c.ping(); } catch { /* closing */ } }
    }, KEEPALIVE_MS);
    return { port: this.port, channelPath: this.channelPath, password: this.password };
  }

  handleConnection(ws, req) {
    if (ws.protocol !== A.APP_PROTOCOL) return ws.close(1002);

    // Real client IP as reported by the tunnel provider (display only). For X-Forwarded-For the
    // provider APPENDS the address it saw, so the last entry is the one a client can't forge.
    const raw = this.direct
      ? String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '')
      : String(req.headers[this.ipHeader] || '').split(',').map((s) => s.trim()).filter(Boolean).pop() || '';
    if (!req.peerLabel && this.labelFor) req.peerLabel = this.labelFor(req);
    ws.remoteIp = /^[0-9a-fA-F:.]{2,45}$/.test(raw) ? raw : (req.peerLabel || 'неизвестен');
    ws.state = 'hello';
    ws.serverNonce = crypto.randomBytes(16).toString('hex');
    ws.authTimer = setTimeout(() => { if (ws.state !== 'authed') ws.terminate(); }, UNAUTH_SOCKET_TIMEOUT_MS);

    // caps: this version can encrypt the channel; enc: the host user turned it on (⚙ → Экспериментальное)
    ws.send(JSON.stringify({ type: P.WS_HELLO, nonce: ws.serverNonce, salt: this.salt.toString('hex'), iterations: A.KDF_ITERATIONS, caps: [A.ENC_CAP], enc: this.wantEnc() }));

    ws.on('message', (raw, isBinary) => {
      try {
        if (isBinary) return ws.terminate();
        this.handleMessage(ws, raw);
      } catch (err) {
        this.onLog('Ошибка обработки сообщения: ' + err.message);
        ws.terminate();
      }
    });
    ws.on('close', () => {
      clearTimeout(ws.authTimer);
      if (ws === this.operatorSocket) {
        this.operatorSocket = null;
        this.onLog('Оператор отключился');
        this.onOperatorLeft && this.onOperatorLeft();
      }
    });
  }

  handleMessage(ws, raw) {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return ws.terminate(); }
    if (!msg || typeof msg !== 'object') return ws.terminate();

    if (ws.state === 'hello') {
      if (msg.type !== P.WS_JOIN) return ws.terminate();
      return this.handleJoin(ws, msg);
    }
    if (ws.state !== 'authed' || ws !== this.operatorSocket) return ws.terminate();

    const inner = ws.channel.open(msg);
    if (!inner) {
      this.onLog('Сообщение с неверной подписью, соединение разорвано');
      return ws.terminate();
    }
    if (inner.type === P.WS_SIGNAL && inner.data && typeof inner.data === 'object') {
      this.onOperatorSignal && this.onOperatorSignal(inner.data);
    }
  }

  reject(ws, reason) {
    ws.send(JSON.stringify({ type: P.WS_JOIN_REJECTED, reason }));
    ws.close();
  }

  failAttempt(ws, why) {
    this.failedAttempts += 1;
    this.onLog(`${why} (${ws.remoteIp}), попытка ${this.failedAttempts}/${MAX_FAILED_ATTEMPTS}`);
    if (this.failedAttempts >= MAX_FAILED_ATTEMPTS) {
      this.invalidated = true;
      this.onLog('Слишком много неверных попыток, сеанс закрыт');
      setImmediate(() => this.onInvalidated());
    }
  }

  handleJoin(ws, msg) {
    ws.state = 'joining';
    // the words stay as they are: operators up to 0.9.2 know by them that trying again is useless (operatorClient.js shows «Сеанс…»)
    if (this.invalidated) return this.reject(ws, 'Сессия больше недействительна. Попросите новую ссылку.');
    const resuming = !!this.resumeId;
    if (!resuming && (this.used || this.operatorSocket)) return this.reject(ws, 'Эта ссылка уже использована. Попросите новую.');

    const now = Date.now();
    if (now - this.lastAttemptAt < MIN_ATTEMPT_INTERVAL_MS) return this.reject(ws, 'Слишком частые попытки, подождите пару секунд.');
    this.lastAttemptAt = now;

    const sN = ws.serverNonce;
    const cN = A.isHex(msg.cnonce, 16) ? msg.cnonce : null;
    if (!cN || !A.safeEqualHex(msg.proof, A.hmac(this.key, A.transcript.joinProof(sN, cN)))) {
      this.failAttempt(ws, 'Неверный пароль');
      return this.reject(ws, 'Неверный пароль');
    }

    // encrypted join: the operator's ID and the rights it asks for are in a box
    const enc = msg.enc === 1;
    const keys = enc ? A.encKeys(this.key, sN, cN) : null;
    if (!enc && this.wantEnc()) {
      return this.reject(ws, 'У пользователя включено шифрование служебного канала, а ваша версия Z Admin его не поддерживает. Обновитесь до 0.5.0 или новее.');
    }
    if (enc) {
      const inner = A.boxOpen(keys.box, 'join-c2s', 0, msg.box);
      if (!inner) {
        this.failAttempt(ws, 'Зашифрованное приглашение не расшифровалось');
        return this.reject(ws, 'Не удалось расшифровать данные оператора');
      }
      msg = { ...msg, pub: inner.pub, sig: inner.sig, requested: inner.requested };
    }

    const peer = verifyPeer(msg.pub, A.transcript.operatorId(sN, cN, msg.proof), msg.sig);
    if (!peer) {
      this.failAttempt(ws, 'Неверная подпись ID оператора');
      return this.reject(ws, 'Не удалось проверить ID оператора');
    }

    if (resuming && peer.id !== this.resumeId) return this.reject(ws, 'Эта ссылка уже использована. Попросите новую.');

    // an operator older than 0.5.3 doesn't list drawing/pointer/cursor: they came with "view screen"
    const asked = msg.requested && typeof msg.requested === 'object' ? msg.requested : {};
    const requested = {};
    for (const k of P.PERMS) requested[k] = asked[k] === true;
    if (requested.control_input) requested.view_screen = true;
    for (const [k, base] of Object.entries(P.IMPLIED_PERMS)) {
      if (asked[k] === undefined) requested[k] = base ? requested[base] : requested.control_input; // force: the host decides anyway
    }

    clearTimeout(ws.authTimer);
    ws.state = 'authed';
    ws.channel = new A.SecureChannel(A.hmac(this.key, A.transcript.session(sN, cN)), 's2c', 'c2s', enc ? keys.channel : null);
    this.used = true;
    const old = this.operatorSocket;
    this.operatorSocket = ws; // set first: closing the old socket must not count as "the operator left"
    if (old && old !== ws) { try { old.terminate(); } catch { /* gone */ } }

    const serverProof = A.hmac(this.key, A.transcript.serverProof(sN, cN)).toString('hex');
    const hostIdent = { pub: this.identity.pubB64, sig: this.identity.sign(A.transcript.hostId(sN, cN, serverProof)) };
    ws.send(JSON.stringify(enc
      ? { type: P.WS_JOIN_OK, proof: serverProof, enc: 1, box: A.boxSeal(keys.box, 'join-s2c', 0, hostIdent) }
      : { type: P.WS_JOIN_OK, proof: serverProof, ...hostIdent }));

    this.onLog(`Оператор ID ${peer.id} (${ws.remoteIp}) прошёл проверку пароля${enc ? '. Служебный канал зашифрован (AES-256-GCM)' : ''}`);
    const respond = (granted) => {
      if (ws !== this.operatorSocket || ws.readyState !== ws.OPEN) return false;
      ws.send(ws.channel.seal({ type: P.WS_PERMISSION_RESPONSE, granted }));
      if (!Object.values(granted).some(Boolean)) setTimeout(() => ws.close(), 200);
      return true;
    };
    if (resuming) {
      this.onOperatorBack && this.onOperatorBack({ remoteIp: ws.remoteIp, operatorId: peer.id, respond });
      return;
    }
    this.onPermissionRequest({
      remoteIp: ws.remoteIp,
      operatorId: peer.id,
      operatorFp: peer.fingerprint,
      requested,
      respond, // bound to THIS socket: if the operator vanished, the answer goes nowhere
    });
  }

  /** the host user turned on encryption of this channel (⚙ → Экспериментальное) */
  wantEnc() { return typeof this.encrypt === 'function' ? this.encrypt() === true : this.encrypt === true; }

  /** 4 emoji from the session key (empty when nobody is connected). */
  sas() {
    const ws = this.operatorSocket;
    return ws && ws.channel ? A.sasEmoji(ws.channel.key) : [];
  }

  sendToOperator(signalData) {
    const ws = this.operatorSocket;
    if (!ws || ws.readyState !== ws.OPEN) return;
    ws.send(ws.channel.seal({ type: P.WS_SIGNAL, data: signalData }));
  }

  stop() {
    clearInterval(this.keepalive);
    this.invalidated = true;
    this.operatorSocket = null;
    if (this.wss) {
      for (const c of this.wss.clients) {
        // a normal close lets the last message (the "bye") go out first
        if (c.state === 'authed') { try { c.close(1000); } catch { /* gone */ } setTimeout(() => { try { c.terminate(); } catch { /* gone */ } }, 1000); } else c.terminate();
      }
      this.wss.close();
    }
    this.httpServer && this.httpServer.close();
  }
}

module.exports = { SignalingServer };
