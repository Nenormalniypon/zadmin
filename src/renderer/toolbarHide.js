// ⚙ → Панель сеанса (test version): hide buttons of the remote-session toolbar, a whole group or
// one by one. Only the toolbar changes; rights and features of the session stay as they are.
// «Завершить», chat, request rights, ping and connection quality are never hidden.
// Saved per PC in localStorage (like the folded groups of the toolbar).

import { el, icon } from './ui.js';

const $ = (id) => document.getElementById(id);
const KEY = 'zadmin.tbHidden';

// group -> items; an item may hide several elements (a button with its menu arrow, both microphones)
const GROUPS = [
  { g: 'session', title: 'Сеанс', items: [
    { ids: ['tb1'], label: 'Настройки сеанса' },
    { ids: ['tb2'], label: 'Кодировщик' },
    { ids: ['tb3'], label: 'Менеджер файлов' },
  ] },
  { g: 'view', title: 'Вид', items: [
    { ids: ['tb4'], label: 'Звук удалённого ПК' },
    { ids: ['tb5', 'tbMonitor'], label: 'Показ экрана и выбор монитора' },
    { ids: ['tb6'], label: 'Полный экран' },
    { ids: ['tbSys'], label: 'Сведения о ПК' },
    { ids: ['tbKeys'], label: 'Сочетания клавиш' },
    { ids: ['tbShot'], label: 'Снимок экрана' },
    { ids: ['tbZoom'], label: 'Масштаб' },
    { ids: ['tbPip'], label: 'Компактное окно' },
  ] },
  { g: 'control', title: 'Управление', items: [
    { ids: ['tbMouse'], label: 'Управление мышью' },
    { ids: ['tbGame'], label: 'Игровой режим' },
    { ids: ['tbMic', 'tbPeerMic'], label: 'Мой микрофон и микрофон пользователя' },
    { ids: ['tbVolume'], label: 'Громкость' },
  ] },
  { g: 'draw', title: 'Рисование', items: [
    { ids: ['tbDraw'], label: 'Рисование' },
    { ids: ['tbGhost'], label: 'Мой курсор' },
    { ids: ['tbPoint'], label: 'Указка' },
  ] },
];
const ALL = GROUPS.flatMap((x) => x.items.map((i) => i.ids[0]));

function load() {
  try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return new Set(Array.isArray(v) ? v.filter((id) => ALL.includes(id)) : []); } catch { return new Set(); }
}
function save(hidden) {
  try { localStorage.setItem(KEY, JSON.stringify([...hidden])); } catch { /* private / blocked storage: just not remembered */ }
}

export function initToolbarHide() {
  let hidden = load();

  // the toolbar: hidden buttons and fully hidden groups get "tb-off"
  function apply() {
    for (const grp of GROUPS) {
      let visible = 0;
      for (const it of grp.items) {
        const off = hidden.has(it.ids[0]);
        for (const id of it.ids) { const b = $(id); if (b) b.classList.toggle('tb-off', off); }
        if (!off) visible++;
      }
      const box = document.querySelector(`#sessionToolbar .tb-group[data-g="${grp.g}"]`);
      if (box) box.classList.toggle('tb-off', visible === 0);
    }
    window.dispatchEvent(new Event('resize')); // the toolbar re-measures whether its labels still fit
  }

  // the list in ⚙
  const boxes = new Map(); // item id -> checkbox
  const heads = new Map(); // group -> checkbox
  function renderState() {
    for (const grp of GROUPS) {
      const n = grp.items.filter((it) => !hidden.has(it.ids[0])).length;
      const head = heads.get(grp.g);
      head.checked = n === grp.items.length;
      head.indeterminate = n > 0 && n < grp.items.length;
      head.classList.toggle('mixed', n > 0 && n < grp.items.length);
      for (const it of grp.items) boxes.get(it.ids[0]).checked = !hidden.has(it.ids[0]);
    }
  }
  const after = (fn) => setTimeout(fn, 0); // m3e controls update their value right after 'change'
  const list = $('tbHideList');
  for (const grp of GROUPS) {
    const head = el('m3e-checkbox', {});
    heads.set(grp.g, head);
    head.addEventListener('change', () => after(() => {
      // a partly shown group: one click shows it all; a fully shown one: hides it all
      const allShown = grp.items.every((it) => !hidden.has(it.ids[0]));
      for (const it of grp.items) { if (allShown) hidden.add(it.ids[0]); else hidden.delete(it.ids[0]); }
      save(hidden); apply(); renderState();
    }));
    const items = grp.items.map((it) => {
      const cb = el('m3e-checkbox', {});
      boxes.set(it.ids[0], cb);
      cb.addEventListener('change', () => after(() => {
        if (cb.checked) hidden.delete(it.ids[0]); else hidden.add(it.ids[0]);
        save(hidden); apply(); renderState();
      }));
      const btn = $(it.ids[0]);
      const ico = btn && btn.querySelector('m3e-icon:not([slot="selected"])');
      return el('label', { class: 'check tbh-item' }, [cb, icon(ico ? ico.getAttribute('name') : 'web_asset'), el('span', { text: it.label })]);
    });
    list.append(el('div', { class: 'tbh-group' }, [
      el('label', { class: 'check tbh-head' }, [head, el('b', { text: grp.title })]),
      el('div', { class: 'tbh-items' }, items),
    ]));
  }
  $('tbHideReset').addEventListener('click', () => { hidden = new Set(); save(hidden); apply(); renderState(); });

  renderState();
  apply();
}
