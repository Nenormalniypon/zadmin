import P from '../shared/protocol.js';
import { $, el, icon, ask, toast, fmtBytes, fmtDate } from './ui.js';
import { cleanError } from './fmProtocol.js';

const CHUNK = 64 * 1024;
const WINDOW = 8;           // chunks in flight per file
const MAX_ITEMS = 20000;

function makeSide(kind, call) {
  const remote = kind === 'remote';
  const c = async (op, args, bytes) => {
    try { return await call(op, args, bytes); } catch (err) { throw new Error(cleanError(err)); }
  };
  return {
    remote,
    roots: () => c('roots', []),
    list: (d) => c('list', [d]),
    stat: (p) => c('stat', [p]),
    authorize: async (k, paths, summary) => (remote ? (await c('authorize', [k, paths, summary])).token : null),
    openRead: (tok, p) => (remote ? c('openRead', [tok, p]) : c('openRead', [p])),
    read: (hid, off) => c('read', [hid, off]),
    close: (hid) => c('close', [hid]),
    openWrite: (tok, dir, name, size) => (remote ? c('openWrite', [tok, dir, name, size]) : c('openWrite', [dir, name, size])),
    write: (hid, off, bytes) => (remote ? c('write', [hid, off], bytes) : c('write', [hid, off, bytes])),
    finishWrite: (hid) => c('finishWrite', [hid]),
    abortWrite: (hid) => c('abortWrite', [hid]),
    mkdir: (d, n) => c('mkdir', [d, n]),
    rename: (tok, p, n) => (remote ? c('rename', [tok, p, n]) : c('rename', [p, n])),
    trash: (tok, p) => (remote ? c('trash', [tok, p]) : c('trash', [p])),
  };
}

const joinPath = (dir, name) => (dir.endsWith('\\') || dir.endsWith('/') ? dir + name : dir + (dir.includes('\\') ? '\\' : '/') + name);

function itemIcon(it) {
  if (it.kind === 'drive') return 'hard_drive';
  if (it.kind === 'desktop') return 'desktop_windows';
  if (it.kind === 'documents') return 'description';
  if (it.kind === 'downloads') return 'download';
  if (it.kind === 'home') return 'home';
  if (it.isDir) return 'folder';
  const ext = (it.name.split('.').pop() || '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'].includes(ext)) return 'image';
  if (['mp4', 'mkv', 'avi', 'mov', 'webm'].includes(ext)) return 'movie';
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)) return 'music_note';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'folder_zip';
  if (['exe', 'msi', 'bat', 'cmd', 'ps1'].includes(ext)) return 'terminal';
  return 'draft';
}

class Pane {
  constructor(root, title, side, fm) {
    this.root = root;
    this.side = side;
    this.fm = fm;
    this.path = null; // null = roots view
    this.items = [];
    this.sel = new Set();
    this.anchor = -1;

    this.pathInput = el('input', { class: 'fm-path', spellcheck: 'false', placeholder: 'Компьютер' });
    this.pathInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.open(this.pathInput.value.trim() || null); });
    const btn = (name, title, fn) => {
      const b = el('m3e-icon-button', { title }, [icon(name)]);
      b.addEventListener('click', fn);
      return b;
    };
    this.copyBtn = btn(side.remote ? 'arrow_back' : 'arrow_forward', side.remote ? 'Скачать выбранное к себе (F5)' : 'Отправить выбранное на удалённый ПК (F5)', () => this.fm.copyFrom(this));
    const bar = el('div', { class: 'fm-bar' }, [
      el('span', { class: 'fm-side', text: title }),
      this.pathInput,
      btn('computer', 'Диски и папки', () => this.open(null)),
      btn('arrow_upward', 'Вверх (Backspace)', () => this.up()),
      btn('refresh', 'Обновить', () => this.open(this.path)),
      this.copyBtn,
      btn('edit', 'Переименовать (F2)', () => this.rename()),
      btn('create_new_folder', 'Новая папка (F7)', () => this.mkdir()),
      btn('delete', 'Удалить в корзину (Del)', () => this.remove()),
    ]);
    this.tbody = el('tbody');
    const table = el('table', {}, [
      el('colgroup', {}, [el('col'), el('col', { style: 'width:100px' }), el('col', { style: 'width:150px' })]),
      el('thead', {}, [el('tr', {}, [el('th', { text: 'Имя' }), el('th', { class: 'num', text: 'Размер' }), el('th', { text: 'Изменён' })])]),
      this.tbody,
    ]);
    this.tableWrap = el('div', { class: 'fm-table', tabindex: '0' }, [table]);
    this.statusText = el('span', { text: '' });
    this.spinner = el('m3e-loading-indicator', { class: 'hidden' });
    root.replaceChildren(bar, this.tableWrap, el('div', { class: 'fm-status' }, [this.spinner, this.statusText]));
    root.addEventListener('mousedown', () => this.fm.focus(this));
    this.tableWrap.addEventListener('keydown', (e) => this.onKey(e));
    if (side.remote) this.enableDrop();
  }

  /** Files/folders dragged in from Explorer go into the open folder (or the folder row under the mouse). */
  enableDrop() {
    const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    let depth = 0;
    let hoverRow = null;
    const clearHover = () => { if (hoverRow) hoverRow.classList.remove('drop-target'); hoverRow = null; };
    const targetOf = (e) => {
      const tr = e.target.closest && e.target.closest('tr.item');
      const it = tr ? this.items[[...this.tbody.children].indexOf(tr)] : null;
      if (it && it.isDir && !it.up && it.path) return { dir: it.path, name: it.name, tr };
      return this.path ? { dir: this.path, name: null, tr: null } : null;
    };
    this.root.addEventListener('dragenter', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      this.root.classList.add('drop-over');
    });
    this.root.addEventListener('dragover', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      const t = targetOf(e);
      e.dataTransfer.dropEffect = t ? 'copy' : 'none';
      if (!t || t.tr !== hoverRow) { clearHover(); if (t && t.tr) { hoverRow = t.tr; hoverRow.classList.add('drop-target'); } }
      this.statusText.textContent = t ? `Отпустите, чтобы отправить в «${t.name || t.dir}»` : 'Откройте папку, в которую отправить';
    });
    this.root.addEventListener('dragleave', () => {
      if (--depth > 0) return;
      depth = 0;
      clearHover();
      this.root.classList.remove('drop-over');
      this.updateStatus();
    });
    this.root.addEventListener('drop', (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.stopPropagation();
      const t = targetOf(e);
      depth = 0;
      clearHover();
      this.root.classList.remove('drop-over');
      this.updateStatus();
      if (!t) return toast('Сначала откройте папку на удалённом ПК, потом перетащите файлы');
      const paths = [...e.dataTransfer.files].map((f) => window.zadmin.op.pathForFile(f)).filter(Boolean);
      if (!paths.length) return toast('Не получилось взять эти файлы. Перетащите их из Проводника');
      this.fm.uploadPaths(paths, t.dir);
    });
  }

  selected() { return [...this.sel].map((i) => this.items[i]).filter((it) => it && !it.up); }

  async open(p) {
    this.spinner.classList.remove('hidden');
    try {
      if (p == null) {
        this.path = null;
        this.items = (await this.side.roots()).map((r) => ({ ...r, isDir: true }));
      } else {
        const res = await this.side.list(p);
        this.path = res.path;
        this.items = [{ name: '..', isDir: true, up: true, path: res.parent }, ...res.items];
      }
      this.sel.clear();
      this.anchor = -1;
      this.render();
    } catch (err) {
      toast(`${this.side.remote ? 'Удалённый ПК' : 'Мой компьютер'}: ${err.message}`);
    } finally {
      this.spinner.classList.add('hidden');
    }
  }

  up() {
    if (this.path == null) return;
    const upItem = this.items.find((i) => i.up);
    this.open(upItem && upItem.path ? upItem.path : null);
  }

  render() {
    this.pathInput.value = this.path || '';
    this.copyBtn.disabled = false;
    const rows = this.items.map((it, i) => {
      const tr = el('tr', { class: 'item' + (this.sel.has(i) ? ' sel' : '') }, [
        el('td', { class: 'name', title: it.name }, [icon(it.up ? 'drive_folder_upload' : itemIcon(it)), el('span', { text: it.name })]),
        el('td', { class: 'num', text: it.isDir ? '' : fmtBytes(it.size) }),
        el('td', { text: it.up ? '' : fmtDate(it.mtime) }),
      ]);
      tr.addEventListener('mousedown', (e) => this.click(i, e));
      tr.addEventListener('dblclick', () => this.activate(it));
      return tr;
    });
    this.tbody.replaceChildren(...rows);
    this.updateStatus();
  }

  updateStatus() {
    const s = this.selected();
    const bytes = s.reduce((a, it) => a + (it.isDir ? 0 : it.size || 0), 0);
    this.statusText.textContent = `Объектов: ${this.items.filter((i) => !i.up).length} · выбрано: ${s.length}${bytes ? ' · ' + fmtBytes(bytes) : ''}`;
  }

  click(i, e) {
    if (e.shiftKey && this.anchor >= 0) {
      this.sel.clear();
      const [a, b] = [Math.min(this.anchor, i), Math.max(this.anchor, i)];
      for (let k = a; k <= b; k++) this.sel.add(k);
    } else if (e.ctrlKey) {
      if (this.sel.has(i)) this.sel.delete(i); else this.sel.add(i);
      this.anchor = i;
    } else {
      this.sel = new Set([i]);
      this.anchor = i;
    }
    [...this.tbody.children].forEach((tr, k) => tr.classList.toggle('sel', this.sel.has(k)));
    this.updateStatus();
  }

  activate(it) {
    if (it.up) return this.open(it.path || null);
    if (it.isDir) return this.open(it.path);
  }

  onKey(e) {
    const map = { F5: () => this.fm.copyFrom(this), F2: () => this.rename(), F7: () => this.mkdir(), Delete: () => this.remove(), Backspace: () => this.up() };
    if (map[e.key]) { e.preventDefault(); map[e.key](); return; }
    if (e.key === 'Enter') {
      const s = this.selected();
      if (s.length === 1) this.activate(s[0]);
    }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.items.length) {
      e.preventDefault();
      const cur = this.anchor < 0 ? -1 : this.anchor;
      const next = Math.max(0, Math.min(this.items.length - 1, cur + (e.key === 'ArrowDown' ? 1 : -1)));
      this.click(next, {});
      this.tbody.children[next] && this.tbody.children[next].scrollIntoView({ block: 'nearest' });
    }
  }

  async mkdir() {
    if (this.path == null) return toast('Откройте папку, в которой создать новую');
    const name = await ask({ title: 'Новая папка', input: 'Новая папка', ok: 'Создать' });
    if (!name) return;
    try { await this.side.mkdir(this.path, name.trim()); await this.open(this.path); } catch (err) { toast(err.message); }
  }

  async rename() {
    const s = this.selected();
    if (s.length !== 1 || this.path == null) return toast('Выберите один файл или папку');
    const name = await ask({ title: 'Переименовать', input: s[0].name, ok: 'Переименовать' });
    if (!name || name === s[0].name) return;
    try {
      const tok = await this.side.authorize('rename', [s[0].path], { newName: name.trim() });
      await this.side.rename(tok, s[0].path, name.trim());
      await this.open(this.path);
    } catch (err) { toast(err.message); }
  }

  async remove() {
    const s = this.selected();
    if (!s.length || this.path == null) return;
    if (!this.side.remote) {
      const yes = await ask({ title: 'Удалить в корзину?', text: s.length === 1 ? s[0].name : P.plural(s.length, 'объект', 'объекта', 'объектов'), ok: 'Удалить', danger: true });
      if (!yes) return;
    }
    try {
      const tok = await this.side.authorize('delete', s.map((i) => i.path));
      for (const it of s) await this.side.trash(tok, it.path);
    } catch (err) { toast(err.message); }
    await this.open(this.path);
  }
}

/**
 * Button 3 - two-pane file manager: left = my computer, right = remote.
 * Remote operations need the host's per-operation consent (if the host
 * kept "ask me" on); files are streamed in 64 KB chunks.
 */
export function createFileManager() {
  let local = null;
  let remote = null;
  let focused = null;
  const transfers = $('fmTransfers');

  const fm = {
    focus(p) {
      focused = p;
      [local, remote].forEach((x) => x && x.root.classList.toggle('focused', x === p));
    },
    /** Drag & drop from Explorer: same copy as F5 from the left pane, so folders and progress work too. */
    async uploadPaths(paths, targetDir) {
      const items = [];
      for (const p of paths) {
        try {
          const st = await local.side.stat(p);
          if (!st.isDir && !st.isFile) continue;
          items.push({ name: p.split(/[\\/]/).filter(Boolean).pop() || p, path: p, isDir: st.isDir, size: st.size });
        } catch (err) { toast(`${p}: ${err.message}`); }
      }
      if (!items.length) return;
      fm.focus(remote);
      try {
        await copy(local.side, remote.side, items, targetDir);
      } catch (err) {
        toast(err.message);
      }
      if (remote.path) remote.open(remote.path);
    },
    async copyFrom(src) {
      const dst = src === local ? remote : local;
      const items = src.selected();
      if (!items.length) return toast('Выберите файлы или папки для копирования');
      if (dst.path == null) return toast('Откройте папку назначения на другой стороне');
      try {
        await copy(src.side, dst.side, items, dst.path);
      } catch (err) {
        toast(err.message);
      }
      dst.open(dst.path);
    },
  };

  async function walk(side, items, rel = [], out = { dirs: [], files: [], bytes: 0 }) {
    for (const it of items) {
      if (out.dirs.length + out.files.length > MAX_ITEMS) throw new Error('Слишком много файлов за раз');
      if (it.isDir) {
        const r = [...rel, it.name];
        out.dirs.push(r);
        const res = await side.list(it.path);
        await walk(side, res.items.filter((x) => !x.isLink), r, out);
      } else if (!it.isLink) {
        out.files.push({ path: it.path, name: it.name, size: it.size, rel });
        out.bytes += it.size || 0;
      }
    }
    return out;
  }

  async function copy(from, to, items, targetDir) {
    const plan = await walk(from, items);
    // names go along so the host sees what arrives (with extensions) and accepts only those
    const summary = { count: plan.files.length, bytes: plan.bytes, names: plan.files.slice(0, 2000).map((f) => f.name) };
    const srcTok = await from.authorize('download', items.map((i) => i.path), summary);
    const dstTok = await to.authorize('upload', [targetDir], summary);

    const dirOf = new Map([['', targetDir]]);
    for (const r of plan.dirs) {
      const parent = dirOf.get(r.slice(0, -1).join('/'));
      const name = r[r.length - 1];
      let p;
      try { p = (await to.mkdir(parent, name)).path; } catch { p = joinPath(parent, name); }
      dirOf.set(r.join('/'), p);
    }
    for (const f of plan.files) {
      await transferFile(from, to, srcTok, dstTok, f, dirOf.get(f.rel.join('/')));
    }
  }

  async function transferFile(from, to, srcTok, dstTok, f, dir) {
    const bar = el('m3e-linear-progress-indicator', { variant: 'wavy', value: '0' });
    const pct = el('span', { text: '0 %' });
    let cancelled = false;
    const cancel = el('m3e-icon-button', { title: 'Отменить' }, [icon('close')]);
    cancel.addEventListener('click', () => { cancelled = true; });
    const row = el('div', { class: 'transfer' }, [icon(from.remote ? 'download' : 'upload'), el('span', { class: 'tname', text: f.name, title: f.path }), bar, el('span', { class: 'row' }, [pct, cancel])]);
    transfers.prepend(row);

    let r = null;
    let w = null;
    try {
      r = await from.openRead(srcTok, f.path);
      w = await to.openWrite(dstTok, dir, f.name, r.size);
      let next = 0;
      let done = 0;
      const t0 = performance.now();
      const worker = async () => {
        while (next < r.size) {
          if (cancelled) throw new Error('Отменено');
          const off = next;
          next += CHUNK;
          const bytes = await from.read(r.hid, off);
          await to.write(w.hid, off, bytes);
          done += bytes.length;
          const p = Math.floor((done / r.size) * 100);
          bar.value = p;
          const speed = done / Math.max(0.001, (performance.now() - t0) / 1000);
          pct.textContent = `${p} % · ${fmtBytes(speed)}/с`;
        }
      };
      await Promise.all(Array.from({ length: Math.min(WINDOW, Math.max(1, Math.ceil(r.size / CHUNK))) }, worker));
      await to.finishWrite(w.hid);
      w = null;
      bar.value = 100;
      pct.textContent = 'готово';
      cancel.remove();
    } catch (err) {
      row.classList.add('err');
      pct.textContent = err.message;
      if (w) await to.abortWrite(w.hid).catch(() => {});
    } finally {
      if (r) await from.close(r.hid).catch(() => {});
    }
  }

  return {
    open(filesRpc) {
      if (!filesRpc) return toast('Пользователь не разрешил менеджер файлов');
      if (!local) {
        local = new Pane($('fmLocal'), 'Мой компьютер', makeSide('local', (op, args) => window.zadmin.op.fs(op, args)), fm);
        remote = new Pane($('fmRemote'), 'Удалённый ПК', makeSide('remote', (op, args, bytes) => filesRpc.call(op, args, bytes)), fm);
        local.open(null);
        remote.open(null);
        fm.focus(remote);
      }
      $('fileManager').classList.remove('hidden');
      (focused || remote).tableWrap.focus();
    },
    hide() { $('fileManager').classList.add('hidden'); },
    get visible() { return !$('fileManager').classList.contains('hidden'); },
    reset() {
      local = null;
      remote = null;
      $('fmLocal').replaceChildren();
      $('fmRemote').replaceChildren();
      transfers.replaceChildren();
      this.hide();
    },
  };
}

/**
 * Files dropped onto the remote screen go to the remote Desktop.
 * Same rules as the file manager: the host confirms the upload (if it asked to).
 */
export async function uploadDroppedFiles(filesRpc, fileList, onProgress) {
  const remote = makeSide('remote', (op, args, bytes) => filesRpc.call(op, args, bytes));
  const files = [...fileList].filter((f) => f.size > 0 || f.type !== '');
  if (!files.length) throw new Error('Папки так не отправить, перетащите файлы или используйте менеджер файлов');
  const roots = await remote.roots();
  const desktop = roots.find((r) => r.kind === 'desktop') || roots.find((r) => r.kind === 'home');
  if (!desktop) throw new Error('Не нашёл рабочий стол на удалённом ПК');
  const total = files.reduce((a, f) => a + f.size, 0);
  const token = await remote.authorize('upload', [desktop.path], { count: files.length, bytes: total, names: files.slice(0, 2000).map((f) => f.name) });
  let done = 0;
  const names = [];
  for (const f of files) {
    const w = await remote.openWrite(token, desktop.path, f.name, f.size);
    try {
      for (let off = 0; off < f.size; off += CHUNK) {
        const bytes = new Uint8Array(await f.slice(off, off + CHUNK).arrayBuffer());
        await remote.write(w.hid, off, bytes);
        done += bytes.length;
        onProgress && onProgress(total ? done / total : 1, f.name);
      }
      const r = await remote.finishWrite(w.hid);
      names.push(r.name);
    } catch (err) {
      await remote.abortWrite(w.hid).catch(() => {});
      throw err;
    }
  }
  onProgress && onProgress(1, '');
  return names;
}

/**
 * Clipboard files (no file manager window needed): the same operations as F5 in the file manager,
 * so the host user's confirmation and every path check on the host apply as usual.
 * items: [{ path, name, isDir, size }] on the `from` side; returns the top-level names written.
 */
async function copyItems(from, to, items, targetDir, onProgress) {
  const plan = { dirs: [], files: [], bytes: 0 };
  const walk = async (list, rel) => {
    for (const it of list) {
      if (plan.dirs.length + plan.files.length > MAX_ITEMS) throw new Error('Слишком много файлов за раз');
      if (it.isDir) {
        const r = [...rel, it.name];
        plan.dirs.push(r);
        const res = await from.list(it.path);
        await walk(res.items.filter((x) => !x.isLink), r);
      } else {
        plan.files.push({ path: it.path, name: it.name, size: it.size || 0, rel });
        plan.bytes += it.size || 0;
      }
    }
  };
  await walk(items, []);
  const summary = { count: plan.files.length, bytes: plan.bytes, names: plan.files.slice(0, 2000).map((f) => f.name) };
  const srcTok = await from.authorize('download', items.map((i) => i.path), summary);
  const dstTok = await to.authorize('upload', [targetDir], summary);
  const dirOf = new Map([['', targetDir]]);
  const top = []; // names as really written (a clash gets "name (1)")
  for (const r of plan.dirs) {
    const parent = dirOf.get(r.slice(0, -1).join('/'));
    let p;
    try { p = (await to.mkdir(parent, r[r.length - 1])).path; } catch { p = joinPath(parent, r[r.length - 1]); }
    dirOf.set(r.join('/'), p);
    if (r.length === 1) top.push(String(p).split(/[\\/]/).filter(Boolean).pop());
  }
  let done = 0;
  for (const f of plan.files) {
    const rd = await from.openRead(srcTok, f.path);
    const wr = await to.openWrite(dstTok, dirOf.get(f.rel.join('/')), f.name, rd.size);
    try {
      for (let off = 0; off < rd.size; off += CHUNK) {
        const bytes = await from.read(rd.hid, off);
        await to.write(wr.hid, off, bytes);
        done += bytes.length;
        onProgress && onProgress(plan.bytes ? done / plan.bytes : 1, f.name);
      }
      const fin = await to.finishWrite(wr.hid);
      if (!f.rel.length) top.push((fin && fin.name) || f.name);
    } catch (err) {
      await to.abortWrite(wr.hid).catch(() => {});
      throw err;
    } finally {
      await from.close(rd.hid).catch(() => {});
    }
  }
  return top;
}

const localSide = () => makeSide('local', (op, args) => window.zadmin.op.fs(op, args));
const remoteSide = (filesRpc) => makeSide('remote', (op, args, bytes) => filesRpc.call(op, args, bytes));

export async function uploadToHost(filesRpc, items, remoteDir, onProgress) {
  return copyItems(localSide(), remoteSide(filesRpc), items, remoteDir, onProgress);
}

export async function downloadFromHost(filesRpc, items, localDir, onProgress) {
  return copyItems(remoteSide(filesRpc), localSide(), items, localDir, onProgress);
}
