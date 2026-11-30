'use strict';

const crypto = require('crypto');

/**
 * Per-install identity: an ECDSA P-256 key pair. The public key's SHA-256 is
 * the fingerprint (used for "remember my answer" - always the FULL
 * fingerprint, never the short ID, so a brute-forced ID collision can't
 * inherit trust). The short 9-digit ID is only for humans, like Ammyy's ID.
 */
function fingerprint(pubDer) {
  return crypto.createHash('sha256').update(pubDer).digest('hex');
}

function shortId(fp) {
  const n = parseInt(fp.slice(0, 12), 16) % 900000000 + 100000000;
  return String(n).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3');
}

function loadIdentity(settings) {
  let privateKey = null;
  const pem = settings.getSecret('identityKey');
  if (pem) {
    try { privateKey = crypto.createPrivateKey(pem); } catch { privateKey = null; }
  }
  if (!privateKey) {
    const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    privateKey = pair.privateKey;
    settings.setSecret('identityKey', privateKey.export({ type: 'pkcs8', format: 'pem' }));
  }
  const pubDer = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const fp = fingerprint(pubDer);
  return {
    pubB64: pubDer.toString('base64'),
    fingerprint: fp,
    id: shortId(fp),
    sign: (text) => crypto.sign('sha256', Buffer.from(text), privateKey).toString('base64'),
  };
}

/** Verifies a peer's identity proof. Returns { fingerprint, id } or null. */
function verifyPeer(pubB64, text, sigB64) {
  try {
    if (typeof pubB64 !== 'string' || typeof sigB64 !== 'string' || pubB64.length > 400 || sigB64.length > 200) return null;
    const der = Buffer.from(pubB64, 'base64');
    const key = crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails.namedCurve !== 'prime256v1') return null;
    if (!crypto.verify('sha256', Buffer.from(text), key, Buffer.from(sigB64, 'base64'))) return null;
    const fp = fingerprint(key.export({ type: 'spki', format: 'der' }));
    return { fingerprint: fp, id: shortId(fp) };
  } catch {
    return null;
  }
}

module.exports = { loadIdentity, verifyPeer, shortId };
