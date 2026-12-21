import { el, icon } from './ui.js';

const MAX = 2000;
const RISKY_EXT = /\.(exe|com|scr|pif|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|msi|msp|lnk|url|reg|dll|cpl|jar|appx|msix|iso|img|vhd|vhdx|chm|inf|sys|scf|gadget)$/i;

export const fmtSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} МБ` : n >= 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${n} Б`);

const FILE_ICONS = [
  [/\.(png|jpe?g|gif|webp|bmp|heic|svg)$/i, 'image'],
  [/\.(mp4|mkv|avi|mov|webm)$/i, 'movie'],
  [/\.(mp3|wav|flac|ogg|m4a|opus)$/i, 'music_note'],
  [/\.(zip|rar|7z|tar|gz)$/i, 'folder_zip'],
  [/\.(pdf)$/i, 'picture_as_pdf'],
  [/\.(txt|log|md|ini|cfg|json|csv)$/i, 'description'],
  [/\.(docx?|odt|rtf|xlsx?|ods|pptx?)$/i, 'article'],
];
const fileIcon = (name) => (RISKY_EXT.test(name) ? 'warning' : (FILE_ICONS.find(([re]) => re.test(name)) || [0, 'draft'])[1]);

/**
 * Chat panel (same look for the host and the operator). Text is shown with textContent only,
 * so a message can't inject markup. Files (optional): onAttach() opens a picker, onDropFiles(File[])
 * gets dropped files, onSaveFile(id) / onRevealFile(id) act on a received file.
 */
export function createChat({ id, title, onSend, onUnread, onAttach, onDropFiles, onPasteFiles, onWantFile, onSaveFile, onRevealFile }) {
  let unread = 0;
  let opened = false;
  const files = new Map(); // id -> { node, meta, parts }

  const list = el('div', { class: 'chat-list' });
  const empty = el('div', { class: 'chat-empty' }, [
    el('span', { class: 'badge chat-empty-badge' }, [el('m3e-shape', { name: '8-leaf-clover' }), icon('forum')]),
    el('div', { text: 'Здесь пока пусто. Напишите первое сообщение или перетащите сюда файл.' }),
  ]);
  list.append(empty);
  const sub = el('small', { class: 'chat-sub', text: '' });
  const input = el('input', { class: 'chat-field', type: 'text', maxlength: String(MAX), placeholder: 'Сообщение', spellcheck: 'true' });
  const send = el('m3e-icon-button', { variant: 'filled', title: 'Отправить' }, [icon('send')]);
  const attach = el('m3e-icon-button', { class: 'chat-attach hidden', title: 'Отправить файл: до 100 МБ, можно перетащить в чат' }, [icon('attach_file')]);
  const close = el('m3e-icon-button', { title: 'Закрыть' }, [icon('close')]);
  const pendRow = el('div', { class: 'chat-pending hidden' });
  const dropHint = el('div', { class: 'chat-drop' }, [icon('upload_file'), el('div', { text: 'Отпустите, чтобы отправить файл' })]);
  const panel = el('div', { id, class: 'chat hidden', role: 'dialog', 'aria-label': 'Чат' }, [
    el('div', { class: 'chat-head' }, [
      el('span', { class: 'badge chat-badge' }, [el('m3e-shape', { name: '7-sided-cookie' }), icon('chat')]),
      el('div', { class: 'chat-titles' }, [el('b', { class: 'chat-title', text: title }), sub]),
      el('span', { class: 'spacer' }),
      close,
    ]),
    list,
    pendRow,
    el('div', { class: 'chat-input' }, [attach, input, send]),
    dropHint,
  ]);

  // keep the panel visible in fullscreen (only the fullscreen subtree is rendered)
  const home = () => document.fullscreenElement || document.getElementById('theme');
  const mount = () => { const p = home(); if (panel.parentNode !== p) p.append(panel); };
  mount();
  document.addEventListener('fullscreenchange', mount);

  // keys typed in the chat must not reach the remote PC
  for (const t of ['keydown', 'keyup']) panel.addEventListener(t, (e) => e.stopPropagation());

  // ---- files: picker + drag and drop ----
  let filesOn = false;
  attach.addEventListener('click', () => { if (filesOn && onAttach) onAttach(); });
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  panel.addEventListener('dragenter', (e) => { if (!filesOn || !hasFiles(e)) return; e.preventDefault(); dragDepth++; panel.classList.add('dropping'); });
  panel.addEventListener('dragover', (e) => { if (!filesOn || !hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; });
  panel.addEventListener('dragleave', () => { if (dragDepth && --dragDepth === 0) panel.classList.remove('dropping'); });
  panel.addEventListener('drop', (e) => {
    if (!filesOn || !hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    panel.classList.remove('dropping');
    const list = [...e.dataTransfer.files].slice(0, 10);
    if (list.length && onDropFiles) onDropFiles(list);
  });

  // ---- Ctrl+V: a copied picture or files wait above the input until Enter / «Отправить» ----
  let pending = []; // { file, url }
  function renderPending() {
    pendRow.replaceChildren(...pending.map((p, i) => {
      const x = el('button', { type: 'button', class: 'cp-x', title: 'Убрать' }, [icon('close')]);
      x.addEventListener('click', () => { if (p.url) URL.revokeObjectURL(p.url); pending.splice(i, 1); renderPending(); input.focus(); });
      const pic = p.url ? el('img', { class: 'cp-thumb', src: p.url, alt: '' }) : el('span', { class: 'cp-ico' }, [icon(fileIcon(p.file.name))]);
      return el('div', { class: 'cp-item', title: p.file.name }, [pic, el('div', { class: 'cp-text' }, [el('div', { class: 'cp-name', text: p.file.name }), el('small', { text: fmtSize(p.file.size) })]), x]);
    }));
    pendRow.classList.toggle('hidden', !pending.length);
    input.placeholder = pending.length ? 'Подпись (необязательно), Enter: отправить' : 'Сообщение';
  }
  function clearPending() {
    for (const p of pending) if (p.url) URL.revokeObjectURL(p.url);
    pending = [];
    renderPending();
  }
  const stamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
  };
  input.addEventListener('paste', (e) => {
    const got = [...(e.clipboardData?.files || [])];
    if (!got.length || !onPasteFiles) return; // plain text: the normal paste
    e.preventDefault();
    if (!filesOn) { system('Файлы в чате сейчас недоступны'); return; }
    for (let file of got) {
      if (pending.length >= 10) break;
      // a copied screenshot comes as "image.png": give it a readable name
      if (/^image\.(png|jpe?g|gif|bmp|webp)$/i.test(file.name) || !file.name) {
        const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
        file = new File([file], `Изображение ${stamp()}.${ext}`, { type: file.type });
      }
      pending.push({ file, url: /^image\//.test(file.type) && file.size < 30 * 1048576 ? URL.createObjectURL(file) : null });
    }
    renderPending();
  });

  function setUnread(n) {
    unread = n;
    onUnread && onUnread(unread);
  }
  const now = () => new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  function put(node) {
    empty.remove();
    list.append(node);
    list.scrollTop = list.scrollHeight;
  }

  function bubble(text, mine) {
    put(el('div', { class: 'bubble ' + (mine ? 'mine' : 'theirs') }, [el('div', { class: 'bubble-text', text }), el('small', { text: now() })]));
  }

  function system(text) {
    put(el('div', { class: 'chat-sys' }, [el('span', { text }), el('small', { text: now() })]));
  }

  // ---- file bubbles ----
  function fileBubble(meta) {
    if (!meta || files.has(meta.id)) return;
    const name = String(meta.name || 'файл');
    // the type icon; while downloading a wavy M3 circle with the percent inside takes its place
    // (the circle is created only when the download starts: one made while hidden measures 0 and stays empty)
    const parts = {
      ico: icon(fileIcon(name)),
      ring: null, pctText: null,
      name: el('div', { class: 'cf-name', text: name, title: name }),
      status: el('div', { class: 'cf-status' }),
      bar: el('div', { class: 'cf-bar' }, [el('span')]),
      warn: el('div', { class: 'cf-warn hidden', text: 'Это программа или скрипт. Открывайте, только если доверяете отправителю.' }),
      actions: el('div', { class: 'cf-actions' }),
      time: el('small', { text: now() }),
    };
    const node = el('div', { class: 'bubble cf ' + (meta.mine ? 'mine' : 'theirs') + (RISKY_EXT.test(name) ? ' risky' : '') }, [
      el('div', { class: 'cf-row' }, [parts.box = el('span', { class: 'cf-ico' }, [parts.ico]), el('div', { class: 'cf-info' }, [parts.name, parts.status])]),
      parts.bar, parts.warn, parts.actions, parts.time,
    ]);
    files.set(meta.id, { node, meta: { ...meta, name }, parts });
    fileUpdate(meta.id, { state: meta.state || (meta.mine ? 'offered' : 'offered'), pct: meta.pct || 0, error: meta.error, saved: meta.saved });
    put(node);
  }

  const button = (label, ico, variant, fn) => {
    const b = el('m3e-button', { variant, size: 'small' }, [icon(ico, { slot: 'icon' }), label]);
    b.addEventListener('click', fn);
    return b;
  };

  function fileUpdate(fid, patch) {
    const f = files.get(fid);
    if (!f) return;
    Object.assign(f.meta, patch || {});
    const { state, pct = 0, size = 0, mine, error, saved, name } = f.meta;
    const p = f.parts;
    const sz = fmtSize(size);
    // sender: a thin bar; receiver: the wavy circle instead of the icon
    p.bar.classList.toggle('hidden', !(mine && state === 'sending'));
    p.bar.firstChild.style.width = `${Math.max(2, Math.min(100, pct))}%`;
    const spinning = !mine && state === 'receiving';
    if (spinning && !p.ring) {
      p.pctText = el('span', { class: 'cf-pct' });
      p.ring = el('m3e-circular-progress-indicator', { variant: 'wavy', class: 'cf-ring' }, [p.pctText]);
      p.box.append(p.ring);
    } else if (!spinning && p.ring) {
      p.ring.remove();
      p.ring = null;
      p.pctText = null;
    }
    p.ico.classList.toggle('hidden', spinning);
    f.node.classList.toggle('loading', spinning);
    if (spinning) {
      if (pct > 0) { p.ring.removeAttribute('indeterminate'); p.ring.setAttribute('value', String(pct)); p.pctText.textContent = `${pct}%`; }
      else { p.ring.setAttribute('indeterminate', ''); p.pctText.textContent = ''; } // waiting for the first bytes
    }
    f.node.classList.toggle('failed', state === 'failed');
    p.status.textContent = (mine ? {
      offered: `${sz} · ждёт, пока скачают`,
      sending: `${sz} · скачивают ${pct} %`,
      sent: `${sz} · почти готово`,
      delivered: `${sz} · скачано`,
      failed: `${sz} · не удалось${error ? ': ' + error : ''}`,
    } : {
      offered: sz,
      receiving: pct > 0 ? `${sz} · скачиваю` : `${sz} · жду отправителя…`,
      saved: `${sz} · в Загрузки\\Z Admin`,
      failed: `${sz} · не удалось${error ? ': ' + error : ''}`,
    })[state] || sz;
    p.warn.classList.toggle('hidden', mine || !RISKY_EXT.test(name) || state === 'receiving');
    p.actions.replaceChildren();
    if (!mine && (state === 'offered' || state === 'failed') && onWantFile) {
      p.actions.append(button(state === 'failed' ? 'Повторить' : 'Скачать', state === 'failed' ? 'refresh' : 'download', 'filled', () => onWantFile(fid)));
    }
    if (!mine && state === 'saved') {
      if (onRevealFile) {
        const show = el('m3e-button', { variant: 'tonal', size: 'small' }, [icon('folder_open', { slot: 'icon' }), 'Показать в папке']);
        show.addEventListener('click', () => onRevealFile(fid));
        p.actions.append(show);
      }
      if (onSaveFile) {
        const again = el('m3e-icon-button', { title: 'Сохранить копию в другое место' }, [icon('save_as')]);
        again.addEventListener('click', () => onSaveFile(fid));
        p.actions.append(again);
      }
    }
    if (state === 'saved' && saved) p.status.title = saved;
  }

  function submit() {
    const text = input.value.trim().slice(0, MAX);
    if (pending.length) {
      const list = pending.map((p) => p.file);
      clearPending();
      onPasteFiles(list);
    }
    if (!text) return;
    if (onSend(text) === false) return;
    bubble(text, true);
    input.value = '';
    input.focus();
  }
  send.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  close.addEventListener('click', () => api.close());

  const api = {
    open() {
      mount();
      opened = true;
      panel.classList.remove('hidden', 'leaving');
      setUnread(0);
      setTimeout(() => input.focus(), 50);
    },
    close() {
      if (!opened) return;
      opened = false;
      panel.classList.add('leaving');
      setTimeout(() => { if (!opened) panel.classList.add('hidden'); }, 180);
    },
    toggle() { if (opened) api.close(); else api.open(); },
    get isOpen() { return opened; },
    receive(text) {
      if (typeof text !== 'string' || !text.trim()) return;
      bubble(text.slice(0, MAX), false);
      if (!opened) setUnread(unread + 1);
    },
    /** a grey line in the middle: "the operator took a screenshot" etc. */
    system(text, { count = false } = {}) {
      if (typeof text !== 'string' || !text.trim()) return;
      system(text.slice(0, 300));
      if (count && !opened) setUnread(unread + 1);
    },
    /** files: show the 📎 button / accept drops (off while the other side can't take files) */
    setFiles(on, why = '') {
      filesOn = !!on;
      attach.classList.toggle('hidden', !onAttach);
      attach.disabled = !filesOn;
      attach.title = filesOn ? 'Отправить файл: до 100 МБ, можно перетащить в чат' : why || 'Файлы в чате недоступны';
    },
    /** { id, name, size, mine, state?, pct? } */
    file(meta, { count = false } = {}) {
      fileBubble(meta);
      if (count && !opened) setUnread(unread + 1);
    },
    fileUpdate,
    hasFile: (fid) => files.has(fid),
    fileMeta: (fid) => (files.has(fid) ? { ...files.get(fid).meta } : null),
    setSubtitle(text) { sub.textContent = text || ''; },
    /** history replay (popup chat window): no unread counting */
    add(text, mine) { if (typeof text === 'string' && text.trim()) bubble(text.slice(0, MAX), !!mine); },
    hideClose() { close.remove(); },
    reset() {
      list.replaceChildren(empty);
      files.clear();
      clearPending();
      input.value = '';
      setUnread(0);
      api.close();
    },
  };
  return api;
}
