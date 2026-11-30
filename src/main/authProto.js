'use strict';

/**
 * Crypto helpers shared by the host signaling server and the operator client
 * (both run in the Electron MAIN process - the renderer never sees keys).
 *
 *   K  = PBKDF2-SHA256(password, salt, 200k)                  (password never sent)
 *   server -> hello { nonce sN, salt }
 *   client -> join  { cN, proof = HMAC(K, "join"|sN|cN), operator pubkey + ECDSA sig, requested }
 *   server -> join_ok { proof = HMAC(K, "server"|sN|cN), host pubkey + ECDSA sig }   (mutual)
 *   S  = HMAC(K, "session"|sN|cN)
 *   then every frame: { payload, mac = HMAC(S, dir|payload) } with strictly increasing seq.
 *
 * Optional (⚙ → Экспериментальное, "enc1"): the channel is also ENCRYPTED.
 *   server hello advertises caps ['enc1'] (+ enc: true when the host wants it)
 *   join / join_ok carry IDs and requested rights in a box: AES-256-GCM, key HMAC(K, "join-box"|sN|cN)
 *   then every frame: { c, t } = AES-256-GCM(E, iv = dir byte | seq), E = HMAC(K, "enc"|sN|cN)
 *   (the GCM tag replaces the HMAC; the sequence number is still checked inside)
 */

const crypto = require('crypto');

const KDF_ITERATIONS = 200000;
const APP_PROTOCOL = 'zadmin.v2';
const CLIENT_HEADER = 'x-zadmin-client';

// 31 symbols, no look-alikes (0/O, 1/I/L) -> ~4.95 bits/char, 12 chars ≈ 59 bits.
const PW_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const PW_LENGTH = 12;

function generatePassword() {
  let out = '';
  for (let i = 0; i < PW_LENGTH; i++) out += PW_ALPHABET[crypto.randomInt(PW_ALPHABET.length)];
  return out.match(/.{4}/g).join('-');
}

function normalizePassword(pw) {
  return String(pw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function deriveKey(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.pbkdf2(normalizePassword(password), salt, KDF_ITERATIONS, 32, 'sha256', (err, key) => (err ? reject(err) : resolve(key)));
  });
}

const hmac = (key, text) => crypto.createHmac('sha256', key).update(text).digest();

function safeEqualHex(aHex, bBuf) {
  if (typeof aHex !== 'string' || aHex.length !== bBuf.length * 2 || !/^[0-9a-f]+$/.test(aHex)) return false;
  return crypto.timingSafeEqual(Buffer.from(aHex, 'hex'), bBuf);
}

const isHex = (s, bytes) => typeof s === 'string' && s.length === bytes * 2 && /^[0-9a-f]+$/.test(s);

const transcript = {
  joinProof: (sN, cN) => `zadmin-join\n${sN}\n${cN}`,
  serverProof: (sN, cN) => `zadmin-server\n${sN}\n${cN}`,
  session: (sN, cN) => `zadmin-session\n${sN}\n${cN}`,
  operatorId: (sN, cN, proof) => `zadmin-operator-id\n${sN}\n${cN}\n${proof}`,
  hostId: (sN, cN, proof) => `zadmin-host-id\n${sN}\n${cN}\n${proof}`,
};

const ENC_CAP = 'enc1';
const DIR_BYTE = { c2s: 1, s2c: 2, 'join-c2s': 0x11, 'join-s2c': 0x12 };
const encKeys = (key, sN, cN) => ({
  box: hmac(key, `zadmin-join-box\n${sN}\n${cN}`),
  channel: hmac(key, `zadmin-enc\n${sN}\n${cN}`),
});
function gcmIv(dir, seq) {
  const iv = Buffer.alloc(12);
  iv[0] = DIR_BYTE[dir];
  iv.writeBigUInt64BE(BigInt(seq), 4);
  return iv;
}
/** AES-256-GCM of a JSON object -> { c, t } (base64) */
function boxSeal(key, dir, seq, obj) {
  const c = crypto.createCipheriv('aes-256-gcm', key, gcmIv(dir, seq));
  c.setAAD(Buffer.from(dir));
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { c: ct.toString('base64'), t: c.getAuthTag().toString('base64') };
}
/** -> the object, or null if anything is off (wrong key, changed bytes, wrong direction or seq) */
function boxOpen(key, dir, seq, msg) {
  if (!msg || typeof msg.c !== 'string' || typeof msg.t !== 'string' || msg.c.length > 2_000_000) return null;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, gcmIv(dir, seq));
    d.setAAD(Buffer.from(dir));
    const tag = Buffer.from(msg.t, 'base64');
    if (tag.length !== 16) return null;
    d.setAuthTag(tag);
    const pt = Buffer.concat([d.update(Buffer.from(msg.c, 'base64')), d.final()]);
    const obj = JSON.parse(pt.toString('utf8'));
    return obj && typeof obj === 'object' ? obj : null;
  } catch { return null; }
}

/** Signed (or encrypted, when encKey is given), sequence-numbered channel over an authenticated socket. */
class SecureChannel {
  constructor(sessionKey, sendDir, recvDir, encKey = null) {
    this.key = sessionKey;
    this.sendDir = sendDir;
    this.recvDir = recvDir;
    this.sendSeq = 0;
    this.recvSeq = 0;
    this.encKey = encKey;
  }

  get encrypted() { return !!this.encKey; }

  seal(obj) {
    if (this.encKey) {
      const seq = ++this.sendSeq;
      return JSON.stringify(boxSeal(this.encKey, this.sendDir, seq, { ...obj, seq }));
    }
    const payload = JSON.stringify({ ...obj, seq: ++this.sendSeq });
    return JSON.stringify({ payload, mac: hmac(this.key, this.sendDir + '\n' + payload).toString('hex') });
  }

  /** Returns the inner object, or null if the MAC/sequence is wrong (caller must drop the connection). */
  open(msg) {
    if (this.encKey) {
      const inner = boxOpen(this.encKey, this.recvDir, this.recvSeq + 1, msg);
      if (!inner || inner.seq !== this.recvSeq + 1) return null;
      this.recvSeq = inner.seq;
      return inner;
    }
    if (!msg || typeof msg.payload !== 'string' || typeof msg.mac !== 'string') return null;
    if (!safeEqualHex(msg.mac, hmac(this.key, this.recvDir + '\n' + msg.payload))) return null;
    let inner;
    try { inner = JSON.parse(msg.payload); } catch { return null; }
    if (!inner || typeof inner !== 'object' || inner.seq !== this.recvSeq + 1) return null;
    this.recvSeq = inner.seq;
    return inner;
  }
}

// 64 easy-to-tell-apart emoji; 4 of them = 24 bits of the session key
const SAS_EMOJI = ['🐶','🐱','🦊','🐻','🐼','🐨','🐯','🦁','🐮','🐷','🐸','🐵','🐔','🐧','🐦','🦆','🦉','🐺','🐴','🦄','🐝','🦋','🐌','🐞','🐢','🐍','🐙','🦀','🐠','🐬','🐳','🦈','🌵','🌲','🍀','🍁','🌻','🌹','🍄','🌙','⭐','🌈','🔥','💧','❄️','⚡','🍎','🍌','🍇','🍓','🍒','🍍','🥕','🌽','🍕','🍩','🎈','🎁','⚽','🎸','🚀','⏰','🔑','⚓'];

/** Short authentication string: identical on both sides only if they share the same session key. */
function sasEmoji(sessionKey) {
  const h = hmac(sessionKey, 'zadmin-sas');
  const n = (h[0] << 16) | (h[1] << 8) | h[2];
  return [18, 12, 6, 0].map((shift) => SAS_EMOJI[(n >> shift) & 63]);
}

module.exports = {
  ENC_CAP, encKeys, boxSeal, boxOpen,
  sasEmoji,
  KDF_ITERATIONS, APP_PROTOCOL, CLIENT_HEADER,
  generatePassword, normalizePassword, deriveKey, hmac, safeEqualHex, isHex, transcript, SecureChannel,
};
