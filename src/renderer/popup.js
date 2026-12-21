// Host popups outside the main window: the connection request (#permission) and the chat (#chat).
import '@m3e/web/theme';
import '@m3e/web/button';
import '@m3e/web/icon-button';
import '@m3e/web/icon';
import '@m3e/web/checkbox';
import '@m3e/web/progress-indicator';
import '@m3e/web/shape';
import { $, el, icon } from './ui.js';
import { createChat } from './chat.js';
import { initXpControls } from './xpControls.js';

const P_LABELS = [
  ['view_screen', 'Просмотр экрана', 0],
  ['draw', 'Рисование на экране', 1],
  ['pointer', 'Указка', 1],
  ['ghost', 'Курсор оператора (синяя стрелка)', 1],
  ['screenshot', 'Скриншоты моего экрана', 1],
  ['control_input', 'Удалённое управление (мышь, клавиатура, игры)', 1],
  ['force_control', 'Не останавливать оператора, когда я двигаю свою мышь', 2],
  ['file_manager', 'Менеджер файлов', 0],
  ['fm_confirm', 'Спрашивать меня перед каждой операцией с файлами', 1],
  ['clipboard', 'Общий буфер обмена (текст)', 0],
  ['voice_chat', 'Голосовой чат (микрофоны)', 0],
  ['system_audio', 'Звук компьютера', 0],
];

function applyTheme(t) {
  if (!t) return;
  const th = $('theme');
  if (t.scheme) th.scheme = t.scheme;
  if (t.variant) th.variant = t.variant;
  if (t.contrast) th.contrast = t.contrast;
  if (t.color) th.color = t.color;
  // the main window's style (test version: Windows XP)
  document.documentElement.classList.toggle('style-xp', t.style === 'xp');
  document.documentElement.classList.toggle('xp-dark', t.style === 'xp' && t.dark === true);
}

function header(title, subtitle, shape, ico) {
  return el('div', { class: 'pp-head' }, [
    el('span', { class: 'badge pp-badge' }, [el('m3e-shape', { name: shape }), icon(ico)]),
    el('div', { class: 'pp-titles' }, [el('b', { text: title }), el('small', { class: 'muted', text: subtitle || '' })]),
  ]);
}

// ---------------- connection request ----------------
function permission(payload) {
  const { operatorId, remoteIp, requested = {}, timeoutMs = 60000, startedAt = Date.now() } = payload || {};
  const boxes = {};
  const rows = P_LABELS.map(([key, label, level]) => {
    const cb = el('m3e-checkbox', {});
    boxes[key] = cb;
    return el('label', { class: 'check' + (level === 1 ? ' nested' : level === 2 ? ' nested2' : '') }, [cb, el('span', { text: label })]);
  });
  const perms = ['view_screen', 'draw', 'pointer', 'ghost', 'screenshot', 'control_input', 'force_control', 'file_manager', 'clipboard', 'voice_chat', 'system_audio'];
  // off until the host opts in: the file manager and "don't pause the operator"
  const offByDefault = new Set(['file_manager', 'force_control']);
  for (const k of perms) {
    boxes[k].disabled = !requested[k];
    boxes[k].checked = !!requested[k] && !offByDefault.has(k);
  }
  boxes.fm_confirm.checked = true;
  // children follow their parent: off and greyed out while the parent is off
  const viewKids = ['draw', 'pointer', 'ghost', 'screenshot', 'control_input'];
  const sync = () => {
    const view = boxes.view_screen.checked;
    for (const k of viewKids) {
      if (!view) boxes[k].checked = false;
      boxes[k].disabled = !requested[k] || !view;
    }
    boxes.force_control.disabled = !requested.force_control || !boxes.control_input.checked;
    if (!boxes.control_input.checked) boxes.force_control.checked = false;
    boxes.fm_confirm.disabled = !boxes.file_manager.checked;
  };
  for (const k of ['view_screen', 'control_input', 'file_manager']) boxes[k].addEventListener('change', () => setTimeout(sync, 0));
  sync();

  const remember = el('m3e-checkbox', {});
  const bar = el('m3e-linear-progress-indicator', { value: '100' });
  const left = el('b', { text: '60' });
  const deny = el('m3e-button', { variant: 'text' }, ['Отклонить']);
  const allow = el('m3e-button', { variant: 'filled' }, ['Разрешить']);

  let sent = false;
  async function answer(ok) {
    if (sent) return;
    sent = true;
    const granted = {};
    for (const k of perms) granted[k] = ok && boxes[k].checked && !boxes[k].disabled;
    await window.popup.send('respond', { granted, remember: remember.checked, fmConfirm: boxes.fm_confirm.checked, forceControl: !!granted.force_control });
  }
  deny.addEventListener('click', () => answer(false));
  allow.addEventListener('click', () => answer(true));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });

  const tick = () => {
    const ms = Math.max(0, timeoutMs - (Date.now() - startedAt));
    bar.value = (ms / timeoutMs) * 100;
    left.textContent = String(Math.ceil(ms / 1000));
  };
  tick();
  setInterval(tick, 250);

  $('root').replaceChildren(
    el('div', { class: 'pp-card' }, [
      header('Запрос на подключение', 'Z Admin', 'soft-burst', 'person'),
      el('div', { class: 'pp-who' }, [
        el('div', {}, ['Оператор ', el('b', { text: `ID ${operatorId || '?'}` }), ' хочет подключиться к вашему компьютеру.']),
        el('small', { class: 'muted', text: `IP: ${remoteIp || 'неизвестен'}` }),
      ]),
      el('div', { class: 'perm-list' }, rows),
      el('label', { class: 'check remember' }, [remember, el('span', { text: 'Запомнить мой ответ для этого оператора' })]),
      bar,
      el('small', { class: 'muted' }, ['Без ответа запрос будет отклонён через ', left, ' с.']),
      el('div', { class: 'pp-actions' }, [deny, allow]),
    ]),
  );
  setTimeout(() => allow.focus({ preventScroll: true }), 100);
}

// ---------------- consent: file operations, rights asked for during the session ----------------
function consent(payload) {
  const { title, text, items = [], more = 0, extra = '', checks = null, danger = false, timeoutMs = 60000, startedAt = Date.now(), operatorId } = payload || {};
  const boxes = {};
  const list = checks
    ? el('div', { class: 'perm-list' }, checks.map((c) => {
      const cb = el('m3e-checkbox', {});
      cb.checked = c.checked !== false;
      boxes[c.key] = cb;
      return el('label', { class: 'check' }, [cb, el('span', { text: c.label })]);
    }))
    : el('div', { class: 'pp-items' }, [
      ...items.map((p) => el('div', { class: 'pp-item', text: p, title: p })),
      ...(more ? [el('div', { class: 'muted small', text: `… и ещё ${more}` })] : []),
    ]);
  const bar = el('m3e-linear-progress-indicator', { value: '100' });
  const left = el('b', { text: '60' });
  const deny = el('m3e-button', { variant: 'text' }, ['Отклонить']);
  const allow = el('m3e-button', { variant: 'filled', class: danger ? 'danger' : '' }, ['Разрешить']);
  let sent = false;
  const answer = (ok) => {
    if (sent) return;
    sent = true;
    const picked = {};
    for (const [k, cb] of Object.entries(boxes)) picked[k] = !!cb.checked;
    window.popup.send('answer', { ok, checks: picked });
  };
  deny.addEventListener('click', () => answer(false));
  allow.addEventListener('click', () => answer(true));
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });
  const tick = () => {
    const ms = Math.max(0, timeoutMs - (Date.now() - startedAt));
    bar.value = (ms / timeoutMs) * 100;
    left.textContent = String(Math.ceil(ms / 1000));
  };
  tick();
  setInterval(tick, 250);
  $('root').replaceChildren(el('div', { class: 'pp-card' }, [
    header(title || 'Подтверждение', operatorId ? `Оператор ID ${operatorId}` : 'Z Admin', danger ? 'burst' : '9-sided-cookie', danger ? 'warning' : 'shield'),
    el('div', { text: text || '' }),
    list,
    ...(extra ? [el('small', { class: 'muted', text: extra })] : []),
    el('small', { class: 'muted', text: 'Оператор не видит это окно и не может нажать в нём кнопки.' }),
    bar,
    el('small', { class: 'muted' }, ['Без ответа будет отклонено через ', left, ' с.']),
    el('div', { class: 'pp-actions' }, [deny, allow]),
  ]));
  setTimeout(() => deny.focus({ preventScroll: true }), 100);
}

// ---------------- quick reply: corner window for a new chat message ----------------
function reply(payload) {
  const { title, text } = payload || {};
  const list = el('div', { class: 'qr-list' });
  const add = (t, mine) => {
    list.append(el('div', { class: 'qr-msg' + (mine ? ' mine' : ''), text: t }));
    while (list.children.length > 4) list.firstChild.remove();
    list.scrollTop = list.scrollHeight;
  };
  add(text || '', false);
  const input = el('input', { class: 'chat-field qr-field', type: 'text', maxlength: '2000', placeholder: 'Ответить…', spellcheck: 'true' });
  const send = el('m3e-icon-button', { variant: 'filled', title: 'Отправить' }, [icon('send')]);
  const open = el('m3e-button', { variant: 'text' }, ['Открыть чат']);
  const close = el('m3e-icon-button', { title: 'Закрыть' }, [icon('close')]);
  // closes by itself if nobody touches it; typing or hovering keeps it
  let timer = 0;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (document.activeElement !== input || !input.value) window.popup.close(); }, 15000); };
  const submit = async () => {
    const t = input.value.trim();
    if (!t) return;
    await window.popup.send('send', t);
    add(t, true);
    input.value = '';
    arm();
  };
  send.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } if (e.key === 'Escape') window.popup.close(); });
  input.addEventListener('input', arm);
  open.addEventListener('click', () => window.popup.send('open'));
  close.addEventListener('click', () => window.popup.close());
  document.addEventListener('pointerenter', () => clearTimeout(timer), true);
  document.addEventListener('pointerleave', arm, true);
  window.popup.on((ev) => { if (ev.type === 'msg' && typeof ev.data === 'string') { add(ev.data, false); arm(); } });
  arm();
  $('root').replaceChildren(el('div', { class: 'pp-card qr' }, [
    el('div', { class: 'pp-head' }, [
      el('span', { class: 'badge pp-badge' }, [el('m3e-shape', { name: '7-sided-cookie' }), icon('chat')]),
      el('div', { class: 'pp-titles' }, [el('b', { text: 'Новое сообщение' }), el('small', { class: 'muted', text: title || '' })]),
      el('span', { class: 'spacer' }),
      close,
    ]),
    list,
    el('div', { class: 'qr-row' }, [input, send]),
    el('div', { class: 'pp-actions qr-actions' }, [open]),
  ]));
}

// ---------------- chat ----------------
// verification code at the start of a session (⚙ → Общее → "Проверять код сверки")
function sasCheck(payload) {
  const { emoji = [], operatorId = '' } = payload || {};
  const no = el('m3e-button', { variant: 'text', class: 'danger-text' }, ['Не совпадает']);
  const yes = el('m3e-button', { variant: 'filled' }, ['Совпадает']);
  no.addEventListener('click', () => window.popup.send('mismatch'));
  yes.addEventListener('click', () => window.popup.send('match'));
  $('root').replaceChildren(el('div', { class: 'pp-card' }, [
    header('Сверьте код', operatorId ? `Оператор ID ${operatorId}` : 'Z Admin', 'cookie-9-sided', 'shield'),
    el('div', { class: 'sas-emoji', style: 'align-self:center' }, emoji.map((e) => el('span', { text: e }))),
    el('p', { class: 'muted', text: 'Сверьте эмодзи с оператором. Если хоть одно отличается, нажмите «Не совпадает»: сеанс закончится.' }),
    el('div', { class: 'pp-actions' }, [no, yes]),
  ]));
}

// right click on the tray icon
function trayMenu(payload) {
  const { id = '', status = '', busy = false, version = '' } = payload || {};
  const item = (ico, label, type, cls = '') => {
    const b = el('button', { class: 'tm-item ' + cls, type: 'button' }, [icon(ico), el('span', { text: label })]);
    b.addEventListener('click', () => window.popup.send(type));
    return b;
  };
  const copy = el('button', { class: 'tm-id', type: 'button', title: 'Скопировать ID' }, [
    el('span', { class: 'muted small', text: 'Ваш ID' }), el('b', { text: id }), icon('content_copy'),
  ]);
  copy.addEventListener('click', async () => {
    await window.popup.send('copy');
    copy.classList.add('done');
    copy.querySelector('m3e-icon').setAttribute('name', 'check');
    setTimeout(() => { copy.classList.remove('done'); copy.querySelector('m3e-icon').setAttribute('name', 'content_copy'); }, 1400);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') window.popup.close(); });
  $('root').replaceChildren(el('div', { class: 'tm' }, [
    el('div', { class: 'tm-head' }, [
      el('span', { class: 'badge tm-badge' }, [el('m3e-shape', { name: '9-sided-cookie' }), icon('screen_share')]),
      el('div', { class: 'pp-titles' }, [el('b', { text: 'Z Admin' }), el('small', { class: 'muted', text: status ? status[0].toUpperCase() + status.slice(1) : `Версия ${version}` })]),
      busy ? el('span', { class: 'tm-live', title: 'Идёт сеанс' }) : null,
    ]),
    copy,
    el('div', { class: 'tm-list' }, [
      item('open_in_new', 'Открыть Z Admin', 'open'),
      busy ? item('call_end', 'Завершить сеанс', 'end', 'danger') : null,
      item('logout', 'Выход', 'quit'),
    ]),
  ]));
}

function chatWindow(payload) {
  const errText = (err) => String((err && err.message) || err || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const say = (text) => chat.system(text);
  const chat = createChat({
    id: 'popupChat',
    title: 'Чат с оператором',
    onSend: (text) => { window.popup.send('send', text); return true; },
    // files: the main process opens the picker / checks dropped paths and adds the bubble itself
    onAttach: () => window.popup.send('attach').catch((err) => say('Файл не отправлен: ' + errText(err))),
    onDropFiles: async (list) => {
      for (const f of list) {
        const p = window.popup.pathForFile(f);
        if (!p) { say(`${f.name}: не получилось прочитать файл`); continue; }
        await window.popup.send('attach-path', p).catch((err) => say(`${f.name}: ${errText(err)}`));
      }
    },
    onPasteFiles: async (list) => {
      for (const f of list) {
        const p = window.popup.pathForFile(f);
        const req = p ? window.popup.send('attach-path', p) : window.popup.send('attach-data', { name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
        await req.catch((err) => say(`${f.name}: ${errText(err)}`));
      }
    },
    onWantFile: (id) => window.popup.send('want', id).catch((err) => say('Не получилось скачать: ' + errText(err))),
    onSaveFile: (id) => window.popup.send('save', id).then((ok) => { if (ok) say('Копия файла сохранена'); }).catch((err) => say('Не удалось сохранить: ' + errText(err))),
    onRevealFile: (id) => window.popup.send('reveal', id).catch(() => {}),
  });
  chat.hideClose();
  const panel = $('popupChat');
  $('root').replaceChildren(panel);
  panel.classList.add('pp-chat');
  const close = el('m3e-icon-button', { title: 'Закрыть', class: 'pp-close' }, [icon('close')]);
  close.addEventListener('click', () => window.popup.close());
  panel.querySelector('.chat-head').append(close);
  const fill = (p) => {
    chat.setSubtitle(p && p.operatorId ? `ID ${p.operatorId}` : '');
    for (const m of (p && p.history) || []) {
      if (m.file) chat.file(m.file);
      else if (m.sys) chat.system(m.sys);
      else chat.add(m.text, m.mine);
    }
    chat.setFiles(!!(p && p.filesOn), 'У оператора Z Admin старше 0.5.6: файлы в чате недоступны');
  };
  fill(payload);
  chat.open();
  window.popup.on((ev) => {
    if (ev.type === 'msg') chat.receive(ev.data);
    if (ev.type === 'sys') chat.system(ev.data);
    if (ev.type === 'file') chat.file(ev.data);
    if (ev.type === 'file-update' && ev.data) chat.fileUpdate(ev.data.id, ev.data.patch);
    if (ev.type === 'files-on') chat.setFiles(ev.data === true, 'У оператора Z Admin старше 0.5.6: файлы в чате недоступны');
    if (ev.type === 'ended') { chat.setSubtitle('Сеанс завершён'); chat.setFiles(false, 'Сеанс завершён'); }
  });
}

(async () => {
  const { kind, payload, theme } = await window.popup.init();
  initXpControls(); // XP style: real XP controls here too
  applyTheme(theme);
  window.popup.on((ev) => {
    if (ev.type === 'theme') applyTheme(ev.data);
    if (ev.type === 'payload' && kind === 'permission') permission(ev.data);
  });
  if (kind === 'permission') permission(payload);
  else if (kind === 'consent') consent(payload);
  else if (kind === 'reply') reply(payload);
  else if (kind === 'tray') trayMenu(payload);
  else if (kind === 'sas') sasCheck(payload);
  else chatWindow(payload);
})();
