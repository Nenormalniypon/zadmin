import P from '../shared/protocol.js';

// Clipboard sync, same on both sides: text and images go across as soon as they are copied
// (only what changes during the session); copied FILES are reported (onLocalFiles / DC_CLIP_FILES)
// and moved only when someone actually wants them (Ctrl+V on the remote screen, "Забрать").

const PART = 128 * 1024; // DataChannel messages stay well under Chromium's 256 KB limit

export function createClipSync({ api, send, allowed, onLocalFiles = () => {}, reportFiles = false, onNote = () => {} }) {
  let lastSeq = null;
  let timer = 0;
  let busy = false;
  const parts = new Map(); // id -> { n, got, chunks }

  async function poll() {
    if (busy || !allowed()) return;
    busy = true;
    try {
      const s = await api.clipState(lastSeq);
      if (!s || s.seq === lastSeq) return;
      lastSeq = s.seq;
      if (s.kind === 'text') send({ type: P.DC_CLIP, text: s.text });
      else if (s.kind === 'image') sendImage(s.image);
      else if (s.kind === 'files') {
        onLocalFiles(s.files, s.seq);
        if (reportFiles) send({ type: P.DC_CLIP_FILES, items: s.files });
      } else if (s.note) onNote(s.note);
    } catch (err) { console.log('[rtc] буфер: опрос', err && err.message); } finally { busy = false; }
  }

  function sendImage(dataUrl) {
    const id = Math.random().toString(36).slice(2, 10);
    const n = Math.ceil(dataUrl.length / PART);
    for (let i = 0; i < n; i++) send({ type: P.DC_CLIP_IMG, id, i, n, data: dataUrl.slice(i * PART, (i + 1) * PART) });
  }

  return {
    async start() {
      clearInterval(timer);
      if (!allowed()) return;
      try { lastSeq = (await api.clipState(null)).seq; } catch (err) { console.log('[rtc] буфер: старт не удался', err && err.message); return; } // what was copied before stays private
      clearInterval(timer); // start() may run twice at once (control open + new rights): one timer only
      timer = setInterval(poll, 800);
    },
    stop() { clearInterval(timer); parts.clear(); },
    /** messages from the other side */
    async receive(msg) {
      if (!allowed()) return;
      if (msg.type === P.DC_CLIP && typeof msg.text === 'string' && msg.text.length <= 256 * 1024) {
        const seq = await api.clipWriteText(msg.text).catch(() => null);
        if (seq) lastSeq = seq; // don't send it straight back
      } else if (msg.type === P.DC_CLIP_IMG && typeof msg.id === 'string' && Number.isInteger(msg.n) && msg.n > 0 && msg.n <= 100 && Number.isInteger(msg.i) && typeof msg.data === 'string') {
        let p = parts.get(msg.id);
        if (!p) {
          if (parts.size > 4) parts.clear();
          p = { n: msg.n, got: 0, chunks: new Array(msg.n) };
          parts.set(msg.id, p);
        }
        if (msg.i >= p.n || p.chunks[msg.i] != null) return;
        p.chunks[msg.i] = msg.data;
        if (++p.got < p.n) return;
        parts.delete(msg.id);
        const seq = await api.clipWriteImage(p.chunks.join('')).catch(() => null);
        if (seq) lastSeq = seq;
      }
    },
    /** after we put something into our clipboard ourselves (files from the other side) */
    markOwn(seq) { if (seq) lastSeq = seq; },
  };
}
