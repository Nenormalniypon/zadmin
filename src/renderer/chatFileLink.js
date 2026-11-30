// Files in the chat over their own data channel ('chatfile'), same code on both sides.
//
// Nothing is transferred until the receiver asks for it:
//   sender   -> {"t":"offer","id","name","size"}       a card with «Скачать» shows up on the other side
//   receiver -> {"t":"want","id"}                       the user clicked it
//   sender   -> {"t":"begin","id","name","size"}, binary pieces, {"t":"end","id"}
//   receiver -> {"t":"ok","id"} when the file is complete, {"t":"reject","id","why"} to stop it.
// A "begin" for a file nobody asked for is refused. One file at a time in each direction.
// The bytes go main <-> renderer through window.zadmin.chatfile: the sender pulls them from the file
// the user picked, the receiver pushes them into a private temp file that ends up in Загрузки\Z Admin.

export const CHATFILE_MAX = 100 * 1024 * 1024; // keep in sync with main/chatFiles.js
const PIECE = 64 * 1024;          // one data channel message
const READ = 1024 * 1024;         // one read from the main process
const FLUSH = 256 * 1024;         // receiver writes this much at once (and reports progress)
const HIGH_WATER = 4 * 1024 * 1024;

const errText = (err) => String((err && err.message) || err || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const okId = (id) => typeof id === 'string' && /^[0-9a-f]{16}$/.test(id);

/**
 * @param ch RTCDataChannel labelled 'chatfile'
 * @param api window.zadmin.chatfile
 * @param onEvent ({ type, id, name, size, pct, saved, fileId, error }) => void
 *   types: ready, closed,
 *     out-offered, out-progress, out-sent, out-done, out-failed      (id = our file id)
 *     in-offer, in-begin, in-progress, in-done, in-failed           (id = "r" + the sender's id)
 */
export function createChatFileLink(ch, api, onEvent) {
  ch.binaryType = 'arraybuffer';
  ch.bufferedAmountLowThreshold = 1024 * 1024;
  const offers = new Map();      // our offers: id -> meta (kept for the whole session, can be asked for again)
  const queue = [];
  let sending = null;            // { meta, rejected }
  const waitingOk = new Map();   // sent, waiting for "ok"
  const theirOffers = new Map(); // sid -> { name, size, wanted }
  let rx = null;                 // { sid, fileId, size, got, parts, partsLen, lastPct }
  let chain = Promise.resolve(); // incoming messages are handled strictly in order
  let closed = false;
  const uid = (sid) => 'r' + sid;

  const emit = (ev) => { try { onEvent(ev); } catch { /* UI problem: keep the transfer going */ } };
  const sendJson = (o) => { if (ch.readyState === 'open') ch.send(JSON.stringify(o)); };

  ch.addEventListener('open', () => emit({ type: 'ready' }));
  ch.addEventListener('close', () => {
    closed = true;
    if (sending) sending.rejected = 'связь прервалась';
    for (const [id] of waitingOk) emit({ type: 'out-failed', id, error: 'связь прервалась' });
    waitingOk.clear();
    for (const m of queue.splice(0)) emit({ type: 'out-failed', id: m.id, error: 'связь прервалась' });
    if (rx) { api.inAbort(rx.fileId).catch(() => {}); emit({ type: 'in-failed', id: uid(rx.sid), error: 'связь прервалась' }); }
    rx = null;
    emit({ type: 'closed' });
  });
  if (ch.readyState === 'open') queueMicrotask(() => emit({ type: 'ready' }));

  const drained = () => new Promise((resolve) => {
    if (ch.bufferedAmount <= HIGH_WATER || ch.readyState !== 'open') return resolve();
    const on = () => { ch.removeEventListener('bufferedamountlow', on); resolve(); };
    ch.addEventListener('bufferedamountlow', on);
  });

  // ---- sending (only what the other side asked for) ----
  async function pump() {
    if (sending || !queue.length) return;
    const meta = queue.shift();
    sending = { meta, rejected: null };
    try {
      if (ch.readyState !== 'open') throw new Error('связь прервалась');
      sendJson({ t: 'begin', id: meta.id, name: meta.name, size: meta.size });
      emit({ type: 'out-progress', id: meta.id, pct: 0 });
      let off = 0;
      let lastPct = 0;
      while (off < meta.size) {
        if (sending.rejected) throw new Error(sending.rejected);
        const buf = await api.read(meta.id, off, Math.min(READ, meta.size - off));
        if (!buf || !buf.byteLength) throw new Error('файл изменился, пока отправлялся');
        const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
        for (let i = 0; i < u8.byteLength; i += PIECE) {
          await drained();
          if (ch.readyState !== 'open') throw new Error('связь прервалась');
          if (sending.rejected) throw new Error(sending.rejected);
          ch.send(u8.slice(i, Math.min(i + PIECE, u8.byteLength)));
        }
        off += u8.byteLength;
        const pct = Math.floor((off / meta.size) * 100);
        if (pct !== lastPct) { lastPct = pct; emit({ type: 'out-progress', id: meta.id, pct }); }
      }
      sendJson({ t: 'end', id: meta.id });
      waitingOk.set(meta.id, meta);
      emit({ type: 'out-sent', id: meta.id });
    } catch (err) {
      // tell the receiver too (unless it was the one who stopped it), so its circle doesn't spin forever
      if (!sending.rejected) sendJson({ t: 'reject', id: meta.id, why: errText(err) });
      emit({ type: 'out-failed', id: meta.id, error: errText(err) });
    } finally {
      sending = null;
      pump();
    }
  }

  // ---- receiving ----
  async function flush() {
    if (!rx || !rx.partsLen) return;
    const all = new Uint8Array(rx.partsLen);
    let p = 0;
    for (const part of rx.parts) { all.set(part, p); p += part.byteLength; }
    rx.parts = [];
    rx.partsLen = 0;
    await api.inChunk(rx.fileId, all);
  }

  async function failRx(why) {
    if (!rx) return;
    const r = rx;
    rx = null;
    sendJson({ t: 'reject', id: r.sid, why });
    const o = theirOffers.get(r.sid);
    if (o) o.wanted = false; // may be asked for again («Повторить»)
    await api.inAbort(r.fileId).catch(() => {});
    emit({ type: 'in-failed', id: uid(r.sid), error: why });
  }

  async function handle(data) {
    if (typeof data !== 'string') {
      if (!rx) return; // pieces of a file we refused
      const u8 = new Uint8Array(data);
      rx.got += u8.byteLength;
      if (rx.got > rx.size) return failRx('пришло больше данных, чем обещано');
      rx.parts.push(u8);
      rx.partsLen += u8.byteLength;
      if (rx.partsLen >= FLUSH) {
        try { await flush(); } catch (err) { return failRx(errText(err)); }
        const pct = Math.floor((rx.got / rx.size) * 100);
        if (pct !== rx.lastPct) { rx.lastPct = pct; emit({ type: 'in-progress', id: uid(rx.sid), pct }); }
      }
      return;
    }
    let m;
    try { m = JSON.parse(data); } catch { return; }
    if (!m || typeof m.t !== 'string' || !okId(m.id)) return;
    if (m.t === 'offer') {
      if (theirOffers.has(m.id) || theirOffers.size >= 200) return;
      const size = m.size;
      if (!Number.isInteger(size) || size < 0 || size > CHATFILE_MAX) return;
      const name = String(m.name || 'файл').slice(0, 200);
      theirOffers.set(m.id, { name, size, wanted: false });
      emit({ type: 'in-offer', id: uid(m.id), name, size });
    } else if (m.t === 'want') {
      const meta = offers.get(m.id);
      if (!meta || queue.includes(meta) || (sending && sending.meta === meta) || waitingOk.has(m.id)) return;
      queue.push(meta);
      pump();
    } else if (m.t === 'begin') {
      const o = theirOffers.get(m.id);
      if (!o || !o.wanted) { sendJson({ t: 'reject', id: m.id, why: 'файл не запрашивали' }); return; }
      if (rx) await failRx('пришёл следующий файл, прежний не закончен');
      try {
        const meta = await api.inBegin({ name: o.name, size: o.size });
        rx = { sid: m.id, fileId: meta.id, size: o.size, got: 0, parts: [], partsLen: 0, lastPct: 0 };
        emit({ type: 'in-begin', id: uid(m.id) });
      } catch (err) {
        o.wanted = false;
        sendJson({ t: 'reject', id: m.id, why: errText(err) });
        emit({ type: 'in-failed', id: uid(m.id), error: errText(err) });
      }
    } else if (m.t === 'end') {
      if (!rx || rx.sid !== m.id) return;
      try {
        await flush();
        const done = await api.inEnd(rx.fileId); // moves it to Загрузки\Z Admin
        const sid = rx.sid;
        const fileId = rx.fileId;
        rx = null;
        sendJson({ t: 'ok', id: m.id });
        emit({ type: 'in-done', id: uid(sid), fileId, saved: done.saved, name: done.name });
      } catch (err) { await failRx(errText(err)); }
    } else if (m.t === 'ok') {
      if (waitingOk.delete(m.id)) emit({ type: 'out-done', id: m.id });
    } else if (m.t === 'reject') {
      const why = String(m.why || 'отклонено').slice(0, 200);
      if (sending && sending.meta.id === m.id) sending.rejected = why;
      else if (waitingOk.delete(m.id)) emit({ type: 'out-failed', id: m.id, error: why });
      else if (rx && rx.sid === m.id) { // the sender gave up in the middle
        const r = rx;
        rx = null;
        const o = theirOffers.get(m.id);
        if (o) o.wanted = false;
        await api.inAbort(r.fileId).catch(() => {});
        emit({ type: 'in-failed', id: uid(m.id), error: why });
      } else {
        const o = theirOffers.get(m.id); // the sender refused what we asked for
        if (o && o.wanted && (!rx || rx.sid !== m.id)) { o.wanted = false; emit({ type: 'in-failed', id: uid(m.id), error: why }); }
      }
    }
  }

  ch.addEventListener('message', (e) => { chain = chain.then(() => handle(e.data)).catch(() => {}); });

  return {
    get ready() { return !closed && ch.readyState === 'open'; },
    /** offer a file (meta from window.zadmin.chatfile.pick() / addPath()); it is sent when asked for */
    offer(meta) {
      if (!meta || closed || ch.readyState !== 'open' || !okId(meta.id)) return false;
      offers.set(meta.id, meta);
      sendJson({ t: 'offer', id: meta.id, name: meta.name, size: meta.size });
      emit({ type: 'out-offered', id: meta.id });
      return true;
    },
    /** the user clicked «Скачать» on the other side's file (id from the in-offer event) */
    want(id) {
      const sid = typeof id === 'string' && id.startsWith('r') ? id.slice(1) : '';
      const o = theirOffers.get(sid);
      if (!o || o.wanted || closed) return false;
      o.wanted = true;
      sendJson({ t: 'want', id: sid });
      return true;
    },
  };
}
