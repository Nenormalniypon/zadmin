import P from '../shared/protocol.js';

/**
 * Tiny RPC over the 'files' DataChannel.
 *  request : JSON { id, op, args, bin? }  (+ binary frame [u32 id][bytes] right after when bin)
 *  response: JSON { id, ok, result | error }  or, for 'read', binary [u32 id][bytes]
 * The host side forwards every op to the main process, which checks the
 * file_manager grant and the per-operation authorization token itself.
 */

const HIGH_WATER = 2 * 1024 * 1024;

export function cleanError(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

function drain(channel) {
  if (channel.bufferedAmount < HIGH_WATER) return Promise.resolve();
  channel.bufferedAmountLowThreshold = HIGH_WATER / 2;
  return new Promise((resolve, reject) => {
    const done = () => { channel.removeEventListener('bufferedamountlow', done); channel.removeEventListener('close', closed); resolve(); };
    const closed = () => { channel.removeEventListener('bufferedamountlow', done); reject(new Error('Канал закрыт')); };
    channel.addEventListener('bufferedamountlow', done);
    channel.addEventListener('close', closed, { once: true });
  });
}

function frame(id, bytes) {
  const out = new Uint8Array(4 + bytes.byteLength);
  new DataView(out.buffer).setUint32(0, id);
  out.set(bytes, 4);
  return out;
}

/** HOST side */
export function serveFiles(channel, onLog) {
  channel.binaryType = 'arraybuffer';
  let awaitingBin = null; // request waiting for its binary payload
  const reply = async (obj) => { await drain(channel); if (channel.readyState === 'open') channel.send(JSON.stringify(obj)); };

  async function run(req, bytes) {
    try {
      if (!P.FM_OPS.includes(req.op) || !Array.isArray(req.args) || req.args.length > 4) throw new Error('Некорректная операция');
      const args = bytes ? [...req.args, bytes] : req.args;
      const result = await window.zadmin.host.fs(req.op, args);
      if (req.op === 'read') {
        await drain(channel);
        if (channel.readyState === 'open') channel.send(frame(req.id, result instanceof Uint8Array ? result : new Uint8Array(result)));
      } else {
        await reply({ id: req.id, ok: true, result });
      }
    } catch (err) {
      await reply({ id: req.id, ok: false, error: cleanError(err) }).catch(() => {});
    }
  }

  channel.onmessage = (evt) => {
    if (typeof evt.data === 'string') {
      let req;
      try { req = JSON.parse(evt.data); } catch { return; }
      if (!req || !Number.isInteger(req.id) || typeof req.op !== 'string') return;
      if (req.bin) { awaitingBin = req; return; }
      run(req, null);
    } else if (evt.data instanceof ArrayBuffer && awaitingBin && evt.data.byteLength >= 4) {
      const id = new DataView(evt.data).getUint32(0);
      const req = awaitingBin;
      awaitingBin = null;
      if (id !== req.id) return;
      run(req, new Uint8Array(evt.data, 4));
    }
  };
  onLog && onLog('Менеджер файлов: канал открыт');
}

/** OPERATOR side */
export function filesClient(channel) {
  channel.binaryType = 'arraybuffer';
  const pending = new Map();
  let nextId = 1;
  let closedErr = null;

  channel.addEventListener('close', () => {
    closedErr = new Error('Канал файлов закрыт');
    for (const p of pending.values()) p.reject(closedErr);
    pending.clear();
  });

  channel.onmessage = (evt) => {
    if (typeof evt.data === 'string') {
      let res;
      try { res = JSON.parse(evt.data); } catch { return; }
      const p = res && pending.get(res.id);
      if (!p) return;
      pending.delete(res.id);
      if (res.ok) p.resolve(res.result); else p.reject(new Error(String(res.error)));
    } else if (evt.data instanceof ArrayBuffer && evt.data.byteLength >= 4) {
      const id = new DataView(evt.data).getUint32(0);
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      p.resolve(new Uint8Array(evt.data, 4));
    }
  };

  const ready = channel.readyState === 'open'
    ? Promise.resolve()
    : new Promise((resolve) => channel.addEventListener('open', resolve, { once: true }));

  async function call(op, args = [], bytes = null) {
    await ready;
    if (closedErr) throw closedErr;
    const id = nextId++;
    const p = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    await drain(channel);
    channel.send(JSON.stringify({ id, op, args, bin: !!bytes }));
    if (bytes) channel.send(frame(id, bytes));
    return p;
  }

  return { call };
}
