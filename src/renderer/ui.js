import { M3eSnackbar } from '@m3e/web/snackbar';

export const $ = (id) => document.getElementById(id);

/** DOM builder - text is always set via textContent (no HTML injection from remote data). */
export function el(tag, props = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, String(v));
  }
  for (const c of [].concat(children)) if (c != null) n.append(c);
  return n;
}

/** m3e-dialog keeps its open state on the inner <dialog> in its shadow root. */
export const isOpen = (d) => !!(d && d.shadowRoot && d.shadowRoot.querySelector('dialog') && d.shadowRoot.querySelector('dialog').open);

/**
 * Verification code dialog (same on both sides). With { confirm: true } it asks
 * "Совпадает / Не совпадает" and resolves to 'match', 'mismatch' or null (closed).
 */
let sasAnswer = null;
export function showSas(list, { confirm = false } = {}) {
  const box = document.getElementById('sasEmoji');
  box.replaceChildren(...(list && list.length ? list : ['…']).map((e) => el('span', { text: e })));
  const dlg = document.getElementById('sasDialog');
  const ok = document.getElementById('sasClose');
  const no = document.getElementById('sasNo');
  if (!ok.dataset.bound) {
    ok.dataset.bound = '1';
    ok.addEventListener('click', () => { if (sasAnswer) sasAnswer('match'); dlg.hide(); });
    no.addEventListener('click', () => { if (sasAnswer) sasAnswer('mismatch'); dlg.hide(); });
    dlg.addEventListener('closed', () => { if (sasAnswer) sasAnswer(null); });
  }
  ok.textContent = confirm ? 'Совпадает' : 'Понятно';
  no.classList.toggle('hidden', !confirm);
  document.getElementById('sasText').textContent = confirm
    ? 'Сверьте эмодзи с пользователем. Если хоть одно отличается, нажмите «Не совпадает»: сеанс закончится.'
    : 'Попросите собеседника открыть код сверки у себя. Если эмодзи совпадают, между вами никого нет.';
  if (sasAnswer) sasAnswer(null);
  const result = new Promise((resolve) => { sasAnswer = (v) => { sasAnswer = null; resolve(v); }; });
  dlg.show();
  return result;
}

/** Value of an m3e-slider with one thumb. */
export const sliderValue = (id) => Number(document.getElementById(id).querySelector('m3e-slider-thumb').value);

/** Sets a slider and the per cent next to it. */
export function setSlider(id, value) {
  document.getElementById(id).querySelector('m3e-slider-thumb').value = value;
  showPct(id);
}
export function showPct(id) {
  const p = document.querySelector(`.vol-pct[data-for="${id}"]`);
  if (p) p.textContent = `${Math.round(sliderValue(id))} %`;
}
/** fn on every move of the slider and once more when it is let go (m3e updates the value after 'change'). */
export function onSlider(id, fn) {
  const run = () => { showPct(id); fn(); };
  document.getElementById(id).addEventListener('input', run);
  document.getElementById(id).addEventListener('change', () => setTimeout(run, 0));
}

// ---- a choice of one: an m3e-button-group of toggle buttons (button.value, button.selected) ----
const segButtons = (seg) => [...seg.querySelectorAll('m3e-button')];
/** Value of the chosen button. */
export const segValue = (seg) => { const b = segButtons(seg).find((x) => x.selected); return b ? b.value : null; };
export function setSeg(seg, value) { for (const b of segButtons(seg)) b.selected = b.value === String(value); }
/** cb(value) after another button was chosen (the group switches the old one off during 'change'). */
export function onSegChange(seg, cb) {
  seg.addEventListener('change', () => setTimeout(() => { const v = segValue(seg); if (v != null) cb(v); }, 0));
}
// a click on the chosen button would switch it off and leave nothing chosen
document.addEventListener('beforeinput', (e) => {
  const b = e.target;
  if (b instanceof Element && b.matches('m3e-button-group > m3e-button[toggle]') && b.selected) e.preventDefault();
}, true);

export const icon = (name, props = {}) => el('m3e-icon', { name, ...props });

// small M3 notifications with an icon, stacked at the bottom (at most 3), above dialogs and
// fullscreen too (popover = top layer). toast(text) guesses the icon; toast(text, { icon, kind }).
const TOAST_KINDS = [
  [/не удалось|ошибк|не найден|недоступ|нельзя|запрещ|не получилось|не открыл|отклон|потерян|больше \d+ ?[МГ]Б/i, 'error', 'error'],
  [/снимок|в буфер|скопирован/i, 'content_paste', 'ok'],
  [/файл|папк|загруж|отправк/i, 'description', 'info'],
  [/микрофон|звук|голос/i, 'mic', 'info'],
  [/сохран|готово|разрешен|подключ|завершён|включ/i, 'check_circle', 'ok'],
];
let toastBox = null;
function toastHost() {
  if (!toastBox) {
    toastBox = document.createElement('div');
    toastBox.className = 'toasts';
    toastBox.setAttribute('popover', 'manual');
    toastBox.setAttribute('aria-live', 'polite');
    document.body.append(toastBox);
    // something new went fullscreen or a dialog opened: come back on top of it
    const lift = () => { if (toastBox.childElementCount) { try { toastBox.hidePopover(); toastBox.showPopover(); } catch { /* ignore */ } } };
    document.addEventListener('fullscreenchange', lift);
    document.addEventListener('opened', lift, true);
  }
  try { if (!toastBox.matches(':popover-open')) toastBox.showPopover(); } catch { /* ignore */ }
  return toastBox;
}
export function toast(text, opts = {}) {
  text = String(text);
  let ico = opts.icon, kind = opts.kind;
  if (!ico) { const k = TOAST_KINDS.find(([re]) => re.test(text)); ico = k ? k[1] : 'info'; kind = kind || (k ? k[2] : 'info'); }
  const box = toastHost();
  // the same text again: just restart its timer
  for (const t of box.children) if (t.dataset.text === text && !t.classList.contains('out')) { t._restart(); return; }
  const close = el('button', { class: 'toast-x', type: 'button', 'aria-label': 'Закрыть' }, [icon('close')]);
  const t = el('div', { class: `toast ${kind || 'info'}`, role: 'status' }, [
    el('span', { class: 'toast-ico' }, [icon(ico)]),
    el('span', { class: 'toast-text', text }),
    close,
  ]);
  t.dataset.text = text;
  let timer = 0;
  const gone = () => {
    if (t.classList.contains('out')) return;
    t.classList.add('out');
    t.style.height = `${t.offsetHeight}px`;
    void t.offsetHeight;
    t.style.height = '0px';
    setTimeout(() => { t.remove(); if (!box.childElementCount) { try { box.hidePopover(); } catch { /* ignore */ } } }, 320);
  };
  t._restart = () => { clearTimeout(timer); timer = setTimeout(gone, opts.duration || 4200); };
  t.addEventListener('pointerenter', () => clearTimeout(timer));
  t.addEventListener('pointerleave', t._restart);
  close.addEventListener('click', gone);
  box.append(t);
  const live = [...box.children].filter((x) => !x.classList.contains('out'));
  while (live.length > 3) { const o = live.shift(); o.querySelector('.toast-x').click(); }
  t._restart();
}

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  const u = ['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n < 10 && i ? n.toFixed(1) : Math.round(n)} ${u[i]}`;
}

export function fmtDate(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Simple M3 dialog prompt. Resolves to the entered text (input mode), true (confirm) or null. */
export function ask({ title, text = '', input = null, ok = 'OK', danger = false }) {
  return new Promise((resolve) => {
    let value = null;
    const field = input != null ? el('input', { type: 'text', value: input, spellcheck: 'false' }) : null;
    const okBtn = el('m3e-button', { variant: 'filled', class: danger ? 'danger' : null, text: ok });
    const cancel = el('m3e-button', { variant: 'text', text: 'Отмена' });
    const d = el('m3e-dialog', { dismissible: true }, [
      el('span', { slot: 'header', text: title }),
      el('div', { class: 'col', style: 'min-width:380px' }, [
        text ? el('div', { text }) : null,
        field ? el('m3e-form-field', {}, [field]) : null,
      ]),
      el('div', { slot: 'actions', end: true }, [cancel, okBtn]),
    ]);
    const finish = (v) => { value = v; d.hide(); };
    okBtn.addEventListener('click', () => finish(field ? field.value : true));
    cancel.addEventListener('click', () => finish(null));
    if (field) field.addEventListener('keydown', (e) => { if (e.key === 'Enter') finish(field.value); });
    d.addEventListener('closed', () => { d.remove(); resolve(value); });
    $('theme').append(d);
    d.show().then(() => field && (field.focus(), field.select()));
  });
}
