// ICE servers for WebRTC: public STUN plus the user's own TURN relay if set in ⚙.
// Cached so a session can start without waiting for the main process.
let servers = [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }];

export async function refreshIce() {
  try { servers = await window.zadmin.app.iceServers(); } catch { /* keep the last list */ }
  return servers;
}

export const rtcConfig = () => ({ iceServers: servers });

refreshIce();

function netKind(ip) {
  const v6 = String(ip || '').toLowerCase();
  if (v6.includes(':')) {
    if (v6.startsWith('fdfd:')) return 'Radmin VPN';
    if (v6.startsWith('2620:9b:')) return 'Hamachi';
    if (v6.startsWith('fd7a:115c:a1e0:')) return 'Tailscale';
    if (v6.startsWith('2001:0:') || v6.startsWith('2001::')) return null; // Teredo: really the internet
    if (/^f[cd]/.test(v6) || v6.startsWith('fe80:')) return 'локальная сеть';
    return null;
  }
  const m = /^(\d+)\.(\d+)\./.exec(ip || '');
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 26) return 'Radmin VPN';
  if (a === 25) return 'Hamachi';
  if (a === 100 && b >= 64 && b <= 127) return 'Tailscale/ZeroTier';
  if (a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)) return 'локальная сеть';
  return null;
}

/** Human description of the WebRTC path from the selected candidate pair (local/remote candidate stats). */
export function describePair(lc, rc) {
  if (!lc || !rc) return 'путь неизвестен';
  const proto = (lc.protocol || '').toUpperCase();
  const addr = (c) => (c.address || c.ip || '?') + (c.port ? ':' + c.port : '');
  const tail = ` (${addr(lc)} ${lc.candidateType} → ${addr(rc)} ${rc.candidateType}, ${proto})`;
  if (rc.priority === 1) return 'через Steam (серверы Valve)' + tail;
  if (lc.candidateType === 'relay' || rc.candidateType === 'relay') return `через TURN${lc.relayProtocol ? ' по ' + lc.relayProtocol.toUpperCase() : ''}` + tail;
  const kl = netKind(lc.address || lc.ip);
  const kr = netKind(rc.address || rc.ip);
  if (kl && kl === kr && lc.candidateType === 'host') return `напрямую через ${kl}` + tail;
  if (lc.candidateType === 'srflx' || rc.candidateType === 'srflx' || lc.candidateType === 'prflx' || rc.candidateType === 'prflx') return 'напрямую через интернет, пробивка NAT' + tail;
  return 'напрямую' + tail;
}

/** Writes the WebRTC path to the log when the connection comes up and whenever it changes. */
export function watchPath(pc, onLog = () => {}) {
  let last = '';
  const check = async () => {
    if (pc.connectionState === 'closed') return clearInterval(timer);
    if (pc.connectionState !== 'connected') return;
    try {
      const st = await pc.getStats();
      let pair = null;
      st.forEach((s) => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = st.get(s.selectedCandidatePairId); });
      if (!pair) st.forEach((s) => { if (!pair && s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
      if (!pair) return;
      const text = describePair(st.get(pair.localCandidateId), st.get(pair.remoteCandidateId));
      if (text !== last) { last = text; onLog('WebRTC: путь ' + text); }
    } catch { /* closing */ }
  };
  const timer = setInterval(check, 3000);
  pc.addEventListener('connectionstatechange', () => setTimeout(check, 300));
}

/**
 * Steam tunnel: if WebRTC has not found a direct path after a few seconds, give it one more
 * remote candidate that leads through Steam (relay in the main process). ICE, DTLS and SRTP stay
 * end-to-end. Does nothing when the session is not a Steam one.
 */
export function steamAssist(pc, role, onLog = () => {}) {
  const z = window.zadmin.app;
  if (!z.steamRelay) return;
  const t0 = Date.now();
  const tick = async () => {
    const st = pc.connectionState;
    if (st === 'closed' || st === 'connected') return;
    if (!pc.remoteDescription) { setTimeout(tick, 300); return; }
    const r = await z.steamRelay(role).catch(() => null);
    if (!r) return;
    // «Картинка только через Steam» (⚙ → Экспериментальное): no reason to wait for a direct path
    if (!r.only && Date.now() - t0 < 3000) { setTimeout(tick, 500); return; }
    try {
      await pc.addIceCandidate({ candidate: `candidate:9 1 udp 1 ${r.ip} ${r.port} typ host`, sdpMLineIndex: 0 });
      onLog(r.only ? 'WebRTC: картинка только через Steam (эксперимент)' : 'WebRTC: прямой путь не найден за 3 с, добавлен путь через Steam');
    } catch (err) {
      onLog('WebRTC: путь через Steam не добавился: ' + err.message);
    }
  };
  setTimeout(tick, 500);
}

