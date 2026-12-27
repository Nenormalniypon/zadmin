import '@m3e/web/theme';
import '@m3e/web/button';
import '@m3e/web/icon-button';
import '@m3e/web/icon';
import '@m3e/web/card';
import '@m3e/web/dialog';
import '@m3e/web/checkbox';
import '@m3e/web/switch';
import '@m3e/web/loading-indicator';
import '@m3e/web/progress-indicator';
import '@m3e/web/divider';
import '@m3e/web/form-field';
import '@m3e/web/select';
import '@m3e/web/option';
import '@m3e/web/slider';
import '@m3e/web/button-group';
import '@m3e/web/split-button';
import '@m3e/web/menu';
import '@m3e/web/shape';
import '@m3e/web/snackbar';

import { $, el, icon, toast, ask, fmtBytes } from './ui.js';
import { initTips } from './tips.js';
import P from '../shared/protocol.js';
import { refreshIce } from './ice.js';
import { initSettingsSearch } from './settingsSearch.js';
import { loadAudioPrefs, audioPrefs, saveAudioPrefs, listDevices, openMicStream, setSink } from './audioDevices.js';
import { initTheme } from './theme.js';
import { initHomeCompact } from './homeCompact.js';
import { initXpControls } from './xpControls.js';
import { initToolbarHide } from './toolbarHide.js';
import { initHost } from './hostUi.js';
import { initOperator } from './operatorUi.js';
import { initSteamUi } from './steamUi.js';
import { logoColors, logoSvg, logoPng } from './logo.js';
import { sounds, initSounds } from './sounds.js';

initTips();

// ---- window opens / comes back from the tray or the taskbar: a short M3 entrance ----
function winIn() {
  const b = document.body;
  b.classList.remove('win-out', 'win-in');
  void b.offsetWidth;
  b.classList.add('win-in');
  setTimeout(() => b.classList.remove('win-in'), 450);
}
window.zadmin.app.onWinAnim((kind) => {
  if (kind === 'out') { document.body.classList.remove('win-in'); document.body.classList.add('win-out'); }
  else winIn();
});
winIn();

// ---- own title bar ----
(function windowControls() {
  const set = (s) => {
    if (!s) return;
    document.body.classList.toggle('win-max', !!s.max);
    document.body.classList.toggle('win-blur', !s.focused);
    document.body.classList.toggle('win-full', !!s.full);
    const b = document.getElementById('winMax');
    b.querySelector('m3e-icon').setAttribute('name', s.max ? 'filter_none' : 'crop_square');
    b.title = s.max ? 'Восстановить' : 'Развернуть';
    b.setAttribute('aria-label', b.title);
  };
  window.zadmin.app.onWinState(set);
  document.getElementById('winMin').addEventListener('click', () => window.zadmin.app.win('min'));
  document.getElementById('winMax').addEventListener('click', () => window.zadmin.app.win('max'));
  document.getElementById('winClose').addEventListener('click', () => window.zadmin.app.win('close'));
  // a drag area under an open dialog would steal its clicks: no dragging while one is open
  let open = 0;
  const sync = () => document.body.classList.toggle('modal-open', open > 0 || !!document.querySelector('dialog[open]'));
  document.addEventListener('opening', (e) => { if (e.target && e.target.localName === 'm3e-dialog') { open++; sync(); } }, true);
  document.addEventListener('closed', (e) => { if (e.target && e.target.localName === 'm3e-dialog') { open = Math.max(0, open - 1); sync(); } }, true);
})();

function showScreen(name) {
  for (const id of ['home', 'session']) {
    const e = $(id);
    const was = !e.classList.contains('hidden');
    e.classList.toggle('hidden', name !== id);
    if (name === id && !was) { e.classList.remove('screen-in'); void e.offsetWidth; e.classList.add('screen-in'); }
  }
  document.body.classList.toggle('in-session', name === 'session');
}


async function initAppDialog() {
  const info = await window.zadmin.app.info();
  $('myId').textContent = info.myId;


  // ---- UI sounds ----
  const snd = await window.zadmin.app.soundsGet();
  sounds.setEnabled(snd.enabled);
  sounds.setVolume(snd.volume);
  $('setSounds').checked = snd.enabled;
  $('setEventSounds').checked = snd.events !== false;
  sounds.setEvents(snd.events !== false);
  const volThumb = $('setSoundVolume').querySelector('m3e-slider-thumb');
  volThumb.value = Math.round(snd.volume * 100);
  const saveSounds = () => {
    const s = { enabled: $('setSounds').checked, volume: Number(volThumb.value) / 100, events: $('setEventSounds').checked };
    sounds.setEvents(s.events);
    sounds.setEnabled(s.enabled);
    sounds.setVolume(s.volume);
    window.zadmin.app.soundsSet(s);
  };
  $('setSounds').addEventListener('change', saveSounds);
  $('setEventSounds').addEventListener('change', () => setTimeout(() => { saveSounds(); sounds.event('message'); }, 0));
  $('setSoundVolume').addEventListener('change', () => setTimeout(() => { saveSounds(); sounds.click(); }, 0));

  // ---- tray ----
  $('setCloseToTray').checked = await window.zadmin.app.trayGet();
  $('setCloseToTray').addEventListener('change', () => window.zadmin.app.traySet($('setCloseToTray').checked));
  $('setAutoSas').checked = await window.zadmin.app.autoSasGet();
  $('setAutoSas').addEventListener('change', () => setTimeout(() => window.zadmin.app.autoSasSet($('setAutoSas').checked), 0));

  // ---- auto-disconnect when the operator does nothing ----
  $('setIdle').value = String(await window.zadmin.app.idleGet());
  // m3e controls update their value right after 'change', so read it a tick later
  $('setIdle').addEventListener('change', () => setTimeout(() => window.zadmin.app.idleSet(Number($('setIdle').value)), 0));

  // ---- administrator rights ----
  async function renderAdmin() {
    const admin = await window.zadmin.app.isAdmin();
    $('adminState').textContent = admin ? 'Z Admin запущен с правами администратора' : 'Z Admin запущен без прав администратора';
    $('btnRestartAdmin').disabled = admin;
    const a = await window.zadmin.app.alwaysAdminGet();
    $('setAlwaysAdmin').checked = a.on && a.task;
  }
  $('setAlwaysAdmin').addEventListener('change', () => setTimeout(async () => {
    const sw = $('setAlwaysAdmin');
    const on = sw.checked;
    sw.disabled = true;
    const r = await window.zadmin.app.alwaysAdminSet(on);
    sw.disabled = false;
    if (!r.ok) { sw.checked = !on; toast(r.error); return; }
    if (!on) { toast('Выключено: Z Admin снова запускается как обычно'); return; }
    if (await window.zadmin.app.isAdmin()) { toast('Готово: дальше Z Admin будет запускаться с правами администратора без вопросов'); return; }
    // switched on in a copy without rights: open the elevated one now, without UAC
    toast('Готово, перезапускаем с правами администратора…');
    setTimeout(async () => { if (!(await window.zadmin.app.alwaysAdminRelaunch())) toast('Перезапустите Z Admin, чтобы он открылся с правами администратора'); }, 900);
  }, 0));
  $('btnRestartAdmin').addEventListener('click', async () => {
    const yes = await ask({ title: 'Перезапустить от имени администратора?', text: 'Windows спросит разрешение. Программа закроется и откроется снова.', ok: 'Перезапустить' });
    if (!yes) return;
    const r = await window.zadmin.app.restartAdmin();
    if (!r.ok) toast(r.error);
  });

  // ---- own TURN relay ----
  async function renderTurn() {
    const t = await window.zadmin.app.turnGet();
    $('turnOn').checked = t.enabled;
    $('turnUrls').value = t.urls;
    $('turnUser').value = t.username;
    $('turnPass').value = t.credential;
  }
  $('turnSave').addEventListener('click', async () => {
    const r = await window.zadmin.app.turnSet({ enabled: $('turnOn').checked, urls: $('turnUrls').value, username: $('turnUser').value, credential: $('turnPass').value });
    if (!r.ok) return toast(r.error);
    await refreshIce();
    toast($('turnOn').checked ? 'TURN сохранён, сработает со следующего сеанса' : 'TURN выключен');
  });

  // ---- ⚙ → Туннели: pick one, install or remove what it needs ----
  const cleanErr = (err) => String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  let tunnelBusy = null; // id being installed
  async function renderTunnels(list) {
    const [{ selected }, st] = await Promise.all([window.zadmin.app.tunnels(), list ? Promise.resolve(list) : window.zadmin.app.tunnelsStatus()]);
    // the Steam server choice only matters for the Steam tunnel
    const steamBox = $('steamPopsBox');
    if (steamBox) {
      steamBox.classList.toggle('hidden', selected !== 'steam');
      if (selected === 'steam') window.dispatchEvent(new Event('zadmin:steam-pops'));
    }
    $('tunnelList').replaceChildren(...st.map((t) => {
      const sel = t.id === selected;
      const actions = [];
      if (tunnelBusy === t.id) actions.push(el('span', { class: 't-state', id: 'tunnelPct', text: 'Устанавливаем…' }));
      else {
        if (t.canInstall) {
          const b = el('m3e-button', { variant: 'tonal' }, [icon('download', { slot: 'icon' }), el('span', { text: 'Установить' })]);
          b.addEventListener('click', (e) => { e.stopPropagation(); installTunnel(t.id); });
          actions.push(b);
        }
        if (t.canRemove) {
          const b = el('m3e-icon-button', { title: 'Удалить' }, [icon('delete')]);
          b.addEventListener('click', (e) => { e.stopPropagation(); removeTunnel(t); });
          actions.push(b);
        }
      }
      const card = el('div', { class: 'tunnel' + (sel ? ' selected' : ''), tabindex: '0', role: 'radio', 'aria-checked': String(sel) }, [
        icon(sel ? 'radio_button_checked' : 'radio_button_unchecked'),
        el('div', {}, [
          el('div', { class: 't-name', text: t.label }),
          el('div', { class: 'muted small', text: t.note }),
          el('div', { class: 't-state' + (t.installed ? ' ok' : ''), text: (t.installed ? '✓ ' : '') + t.detail }),
        ]),
        el('div', { class: 't-actions' }, actions),
      ]);
      const choose = async () => {
        if (sel) return;
        await window.zadmin.app.tunnelSet(t.id);
        $('tunnelList').classList.add('no-intro'); // re-render without replaying the arrival
        renderTunnels(st);
        toast(t.installed ? `Туннель: ${t.label}. Сработает при следующем запуске сеанса` : `Туннель: ${t.label}. Нужное установится при запуске сеанса, или нажмите «Установить» сейчас`);
      };
      card.addEventListener('click', choose);
      card.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      return card;
    }));
  }
  async function installTunnel(id) {
    if (tunnelBusy) return;
    tunnelBusy = id;
    await renderTunnels();
    try {
      const list = await window.zadmin.app.tunnelInstall(id);
      tunnelBusy = null;
      await renderTunnels(list);
      toast('Готово, туннель установлен');
    } catch (err) {
      tunnelBusy = null;
      renderTunnels();
      toast(cleanErr(err));
    }
  }
  async function removeTunnel(t) {
    const yes = await ask({ title: `Удалить ${t.label}?`, text: 'Если этот туннель снова понадобится, программа скачает его заново (с проверкой SHA-256).', ok: 'Удалить', danger: true });
    if (!yes) return;
    try { await renderTunnels(await window.zadmin.app.tunnelRemove(t.id)); toast('Удалено'); } catch (err) { toast(cleanErr(err)); }
  }
  window.zadmin.app.onTunnelProgress(({ id, pct }) => {
    const e = $('tunnelPct');
    if (e && id === tunnelBusy) e.textContent = `Скачиваем… ${pct}%`;
  });

  // ---- categories on the left ----
  // the highlighted pill slides to the chosen item (M3 Expressive spring, see styles.css)
  const navPill = el('span', { class: 'nav-pill' });
  $('setNav').prepend(navPill);
  const movePill = () => {
    const b = $('setNav').querySelector('button.active');
    if (!b) return;
    navPill.style.transform = `translate(${b.offsetLeft}px, ${b.offsetTop}px)`;
    navPill.style.height = `${b.offsetHeight}px`;
    navPill.style.width = `${b.offsetWidth}px`;
  };
  new ResizeObserver(() => requestAnimationFrame(movePill)).observe($('setNav'));
  let currentSec = null;
  const showSection = (name, init = false) => {
    const btns = [...document.querySelectorAll('#setNav button')];
    const from = btns.findIndex((b) => b.dataset.sec === currentSec);
    const to = btns.findIndex((b) => b.dataset.sec === name);
    for (const b of btns) b.classList.toggle('active', b.dataset.sec === name);
    for (const sec of document.querySelectorAll('#appDialog .set-body section')) {
      const on = sec.dataset.sec === name;
      sec.classList.toggle('hidden', !on);
      sec.classList.remove('sec-in', 'from-top');
      if (on && currentSec !== name) {
        void sec.offsetWidth; // restart the animation
        sec.classList.add('sec-in');
        if (from > to) sec.classList.add('from-top'); // going up the list: comes from above
      }
    }
    if (name === 'tunnels') $('tunnelList').classList.remove('no-intro');
    currentSec = name;
    movePill();
    if (!init && name !== 'sound') stopMicTest(); // (at start-up the mic test code isn't set up yet)
    try { localStorage.setItem('zadmin.settingsSection', name); } catch { /* private mode */ }
    window.dispatchEvent(new CustomEvent('zadmin:settings-section', { detail: name }));
  };
  const search = initSettingsSearch(showSection);
  for (const b of document.querySelectorAll('#setNav button')) b.addEventListener('click', () => { search.clear(); showSection(b.dataset.sec); });
  try { const last = localStorage.getItem('zadmin.settingsSection'); if (last && document.querySelector(`#setNav button[data-sec="${last}"]`)) showSection(last, true); } catch { /* ignore */ }
  $('btnOpenLog').addEventListener('click', () => window.zadmin.app.openLog());
  // ---- session history ----
  const pad = (n) => String(n).padStart(2, '0');
  function fmtWhen(t) {
    const d = new Date(t);
    const today = new Date();
    const y = new Date(Date.now() - 86400000);
    const same = (a, b) => a.toDateString() === b.toDateString();
    const day = same(d, today) ? 'Сегодня' : same(d, y) ? 'Вчера' : `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
    return `${day}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtDur(ms) {
    const m = Math.round(ms / 60000);
    if (m < 1) return 'меньше минуты';
    if (m < 60) return `${m} мин`;
    return `${Math.floor(m / 60)} ч ${m % 60} мин`;
  }
  const PERM_ICONS = { view_screen: 'desktop_windows', control_input: 'mouse', force_control: 'back_hand', file_manager: 'folder', clipboard: 'content_paste', voice_chat: 'mic', system_audio: 'volume_up', draw: 'draw', pointer: 'ads_click', ghost: 'arrow_selector_tool', screenshot: 'screenshot_monitor' };
  async function renderHistory() {
    let list = [];
    try { list = await window.zadmin.app.history(); } catch { /* ignore */ }
    const box = $('histList');
    box.replaceChildren();
    const total = list.reduce((a, e) => a + Math.max(0, (e.end || Date.now()) - e.start), 0);
    $('histSummary').textContent = list.length ? `Сеансов: ${list.length}, всего ${fmtDur(total)}` : 'Сеансов пока не было';
    $('btnHistClear').disabled = !list.length;
    list.forEach((e, i) => {
      const mine = e.role === 'op';
      const live = !e.end;
      const files = [e.up ? `${e.up} отправлено ${mine ? 'вами' : 'вам'}` : '', e.down ? `${e.down} ${mine ? 'получено вами' : 'забрано у вас'}` : ''].filter(Boolean);
      const row = el('div', { class: 'hist-item' + (live ? ' live' : '') }, [
        el('span', { class: 'hist-ico' }, [icon(mine ? 'call_made' : 'call_received')]),
        el('div', { class: 'spacer' }, [
          el('div', {}, [el('b', { text: mine ? `Вы подключались к ${e.peer || 'компьютеру'}` : `К вам подключался ${e.peer || 'оператор'}` }), e.ip ? el('span', { class: 'muted small', text: `  ${e.ip}` }) : null]),
          el('div', { class: 'muted small', text: `${fmtWhen(e.start)} · ${live ? 'идёт сейчас' : fmtDur(e.end - e.start)}${files.length ? ' · файлы: ' + files.join(', ') : ''}` }),
          e.reason ? el('div', { class: 'muted small', text: e.reason }) : null,
        ]),
        el('span', { class: 'hist-perms' }, (e.rights || []).filter((k) => PERM_ICONS[k]).map((k) => {
          const ic = icon(PERM_ICONS[k]);
          ic.title = (P.PERM_LABELS && P.PERM_LABELS[k]) || k;
          return ic;
        })),
      ]);
      row.style.animationDelay = `${Math.min(i, 10) * 25}ms`;
      box.append(row);
    });
  }
  window.addEventListener('zadmin:settings-section', (e) => { if (e.detail === 'history') renderHistory(); });
  $('btnHistClear').addEventListener('click', async () => {
    if (!(await ask({ title: 'Очистить историю сеансов?', text: 'Записи удалятся с этого компьютера.', ok: 'Очистить', danger: true }))) return;
    await window.zadmin.app.historyClear();
    renderHistory();
  });

  // ---- experimental ----
  const lab = await window.zadmin.app.labGet();
  $('labOpus').checked = lab.opus; $('labAv1').checked = lab.av1; $('labGame').checked = lab.game; $('labEnc').checked = lab.encSignal; $('labSteamOnly').checked = lab.steamOnly;
  const saveLab = () => setTimeout(async () => {
    const v = { opus: $('labOpus').checked, av1: $('labAv1').checked, game: $('labGame').checked, encSignal: $('labEnc').checked, steamOnly: $('labSteamOnly').checked };
    await window.zadmin.app.labSet(v);
    window.dispatchEvent(new CustomEvent('zadmin:lab', { detail: v }));
    toast('Сработает со следующего подключения');
  }, 0);
  for (const id of ['labOpus', 'labAv1', 'labGame', 'labEnc', 'labSteamOnly']) $(id).addEventListener('change', saveLab);
  $('btnTelegram').addEventListener('click', () => window.zadmin.app.openTelegram());
  $('btnLicense').addEventListener('click', async () => {
    $('licenseText').textContent = await window.zadmin.app.license().catch(() => 'Не удалось прочитать файл лицензии');
    $('licenseDialog').show();
  });
  $('licenseClose').addEventListener('click', () => $('licenseDialog').hide());
  // ---- updates from GitHub ----
  const upd = { checking: false, installing: false, latest: '' };
  const updShow = (id, on) => $(id).classList.toggle('hidden', !on);
  const updErr = (err) => String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  const UPD_ICONS = { idle: 'system_update', checking: 'progress_activity', latest: 'check_circle', available: 'deployed_code_update', downloading: 'downloading', error: 'error' };
  function updState(state, title, text) {
    $('updCard').dataset.state = state;
    $('updIcon').setAttribute('name', UPD_ICONS[state] || 'system_update');
    if (title != null) $('updTitle').textContent = title;
    if (text != null) $('updText').textContent = text;
  }
  // release notes come as markdown bullets ("- текст"): show them as a real list
  function updNotes(md) {
    const ul = $('updNotes');
    ul.replaceChildren();
    const items = String(md || '').split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l) => l.replace(/^[-*•]\s+/, '').replace(/\*\*|__|`/g, '').replace(/^#+\s*/, ''));
    for (const t of items.slice(0, 12)) { const li = document.createElement('li'); li.textContent = t; ul.append(li); }
    updShow('updNotesTitle', items.length > 0);
  }
  function updProgress(text, pct) {
    updShow('updProg', true);
    $('updProgText').textContent = text;
    $('updPct').textContent = pct == null ? '' : `${pct} %`;
    if (pct != null) $('updBar').value = pct;
  }
  $('btnUpdCheck').addEventListener('click', async () => {
    if (upd.checking || upd.installing) return;
    upd.checking = true;
    $('btnUpdCheck').disabled = true;
    updShow('updBody', false);
    updState('checking', 'Проверяю обновления', 'Смотрю последнюю версию на GitHub…');
    try {
      updShowResult(await window.zadmin.app.updateCheck());
    } catch (err) {
      updState('error', 'Не получилось проверить', updErr(err));
    } finally {
      upd.checking = false;
      $('btnUpdCheck').disabled = false;
    }
  });
  function updShowResult(r) {
    updMark(!!r.newer);
    if (!r.newer) {
      updState('latest', 'У вас последняя версия', r.current === r.latest ? `Установлена ${r.current}` : `Установлена ${r.current}, на GitHub ${r.latest}`);
      return;
    }
    upd.latest = r.latest;
    updState('available', `Вышла версия ${r.latest}`, r.canInstall ? `У вас ${r.current}. Скачается с GitHub, проверится по SHA-256 и заменит этот exe` : `У вас ${r.current}. ${r.why}`);
    updNotes(r.notes);
    updShow('updProg', false);
    $('updInstallLabel').textContent = `Обновить до ${r.latest}`;
    $('btnUpdInstall').disabled = false;
    updShow('btnUpdInstall', r.canInstall);
    updShow('updBody', true);
  }
  // the dot on ⚙ and on «Информация» while a newer version is waiting
  function updMark(on) {
    updShow('updDot', on);
    updShow('updNavDot', on);
    $('btnAppSettings').setAttribute('title', on ? 'Вышла новая версия: ⚙ → Информация' : 'Настройки');
  }
  // the quiet check at start (main/updater.js)
  let updToasted = false;
  const onAutoUpdate = (r) => {
    if (!r || !r.newer || upd.installing) return;
    if (!upd.checking) updShowResult(r);
    if (!updToasted) { updToasted = true; toast(`Вышла версия Z Admin ${r.latest}. Обновить можно в ⚙ → Информация`, { icon: 'deployed_code_update', duration: 8000 }); }
  };
  window.zadmin.app.onUpdateAvailable(onAutoUpdate);
  window.zadmin.app.updateAutoGet().then((a) => {
    $('setUpdAuto').checked = !!(a && a.on);
    if (a && a.available) onAutoUpdate(a.available);
  }).catch(() => {});
  $('setUpdAuto').addEventListener('change', () => setTimeout(() => window.zadmin.app.updateAutoSet($('setUpdAuto').checked), 0));
  $('btnUpdPage').addEventListener('click', () => window.zadmin.app.updatePage());
  $('btnUpdInstall').addEventListener('click', async () => {
    if (upd.installing) return;
    upd.installing = true;
    $('btnUpdInstall').disabled = true;
    $('updInstallLabel').textContent = 'Обновляю…';
    updState('downloading', `Обновляю до ${upd.latest}`, 'Не закрывайте Z Admin, он перезапустится сам');
    $('updBar').value = 0;
    updProgress('Скачиваю…', 0);
    try {
      await window.zadmin.app.updateInstall();
      updProgress('Готово, Z Admin перезапускается…', 100);
    } catch (err) {
      updState('available', 'Обновление не удалось', updErr(err));
      updShow('updProg', false);
      $('updInstallLabel').textContent = 'Попробовать ещё раз';
      $('btnUpdInstall').disabled = false;
      upd.installing = false;
    }
  });
  window.zadmin.app.onUpdateProgress((p) => {
    if (!p) return;
    if (p.phase === 'download') {
      updProgress(p.total ? `Скачиваю… ${(p.got / 1048576).toFixed(0)} из ${(p.total / 1048576).toFixed(0)} МБ` : 'Скачиваю…', p.pct || 0);
    } else if (p.phase === 'verify') updProgress('Проверяю SHA-256…', 100);
    else if (p.phase === 'restart') updProgress('Готово, Z Admin перезапускается…', 100);
  });

  $('btnDiscord').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText('_zkito'); toast('Ник _zkito скопирован, найдите его в Discord через «Добавить в друзья»'); } catch { toast('Ник: _zkito'); }
  });

  async function render() {
    const fresh = await window.zadmin.app.info();
    const rows = [
      ['Ваш ID', fresh.myId],
      ['Версия', fresh.version],
      // the same hash the other side is compared with; 'dev' when running from sources
      ['Сборка (SHA-256)', fresh.build && fresh.build.length > 20 ? fresh.build.slice(0, 16) + '…' : (fresh.build || '…')],
    ];
    $('appInfo').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
    $('aboutLogo').innerHTML = logoSvg(logoColors($('theme')), 96, 'ab');
    const list = await window.zadmin.host.trustedList();
    $('trustedList').replaceChildren(...(list.length ? list.map((t) => {
      const forget = el('m3e-button', { variant: 'text', text: 'Забыть' });
      forget.addEventListener('click', async () => { await window.zadmin.host.trustedForget(t.fp); toast(`ID ${t.id} забыт`); render(); });
      let auto = null;
      if (!t.deny) {
        const sw = el('m3e-switch', { checked: t.auto });
        sw.addEventListener('change', () => setTimeout(async () => {
          await window.zadmin.host.trustedSet({ fp: t.fp, auto: sw.checked });
          toast(sw.checked ? `ID ${t.id} будет подключаться без разрешения` : `ID ${t.id} теперь будет спрашивать разрешение`);
        }, 0));
        auto = el('label', { class: 'tr-auto' }, [sw, 'Без разрешения']);
      }
      return el('div', { class: 'trusted-item' }, [
        icon(t.deny ? 'block' : 'verified_user'),
        el('span', { class: 'spacer', text: t.deny ? `ID ${t.id}: всегда отклонять` : `ID ${t.id}` }),
        auto,
        forget,
      ]);
    }) : [el('div', { class: 'muted small', text: 'Пока никого нет.' })]));
    // recent operators from the history: one switch to trust them
    let recent = [];
    try { recent = await window.zadmin.host.recentOperators(); } catch { recent = []; }
    $('recentOpsBox').classList.toggle('hidden', !recent.length);
    $('recentOps').replaceChildren(...recent.map((r) => {
      const sw = el('m3e-switch');
      sw.addEventListener('change', () => setTimeout(async () => {
        if (!sw.checked) return;
        const ok = await window.zadmin.host.trustedSet({ fp: r.fp, id: r.id, auto: true, rights: r.rights });
        toast(ok ? `ID ${r.id} будет подключаться без разрешения` : 'Не получилось');
        render();
      }, 0));
      return el('div', { class: 'trusted-item' }, [
        icon('person'),
        el('span', { class: 'spacer', text: `ID ${r.id}` }),
        el('label', { class: 'tr-auto' }, [sw, 'Без разрешения']),
      ]);
    }));
  }

  async function renderStorage() {
    const st = await window.zadmin.app.storageInfo();
    const parts = [];
    parts.push(st.cacheExists
      ? `zacache: ${fmtBytes(st.cacheBytes)}${st.runningFromCache ? ' (используется сейчас, удалится после выхода)' : ''}`
      : 'zacache: нет');
    parts.push(`интерфейс: ${fmtBytes(st.browserCacheBytes)}`);
    $('stCache').textContent = parts.join(' · ');
    return st;
  }

  $('btnClearCache').addEventListener('click', async () => {
    const st = await window.zadmin.app.storageInfo();
    const yes = await ask({
      title: 'Очистить кэш?',
      text: st.runningFromCache
        ? 'Программа закроется, кэш удалится после выхода. Тема и туннель вернутся к стандартным.'
        : 'Удалятся кэш, тема и выбранный туннель. ID и доверенные операторы останутся.',
      ok: st.runningFromCache ? 'Очистить и выйти' : 'Очистить',
      danger: true,
    });
    if (!yes) return;
    try {
      const r = await window.zadmin.app.clearCache();
      if (!r.restartNeeded) {
        if (r.cacheBusy) {
          toast('Тема сброшена. Папку zacache сейчас использует другая запущенная копия Z Admin, закройте её и очистите ещё раз');
          setTimeout(() => window.zadmin.app.reload(), 3500);
        } else {
          window.zadmin.app.reload(); // shows the default theme and the welcome screen right away
        }
      }
    } catch (err) { toast(String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
  });

  async function openSettings(section) {
    search.clear(); // before the waiting below: it must not wipe what is typed right after opening
    await Promise.all([render(), renderStorage(), renderTunnels(), renderAdmin(), renderTurn(), renderAudio()]);
    if (section) showSection(section);
    else window.dispatchEvent(new CustomEvent('zadmin:settings-section', { detail: currentSec }));
    $('appDialog').show();
    setTimeout(movePill, 30);
  }
  $('btnAppSettings').addEventListener('click', () => openSettings());
  window.addEventListener('zadmin:open-settings', (e) => openSettings(e.detail));
  window.addEventListener('zadmin:toast', (e) => toast(String(e.detail || '')));
  $('appClose').addEventListener('click', () => { stopMicTest(); $('appDialog').hide(); });
  $('appDialog').addEventListener('closed', stopMicTest);

  // ---- microphone and speakers ----
  await loadAudioPrefs();
  async function fillSelect(sel, kind, current) {
    const list = await listDevices(kind);
    // m3e-select treats '' as "nothing chosen", so the default device is 'default' in the UI
    const opts = [{ deviceId: 'default', label: 'Как в Windows (по умолчанию)' }, ...list];
    const value = current && opts.some((d) => d.deviceId === current) ? current : 'default';
    sel.replaceChildren(...opts.map((d) => el('m3e-option', { value: d.deviceId, selected: d.deviceId === value, text: d.label })));
    sel.value = value;
  }
  async function renderAudio() {
    const p = audioPrefs();
    $('setMicProcessing').checked = p.processing !== false;
    await Promise.all([fillSelect($('setMic'), 'audioinput', p.mic), fillSelect($('setSpeaker'), 'audiooutput', p.speaker)]);
  }
  navigator.mediaDevices.addEventListener('devicechange', () => { if (isOpen($('appDialog'))) renderAudio(); });
  const saveAudio = async () => {
    const v = (sel) => (sel.value === 'default' ? '' : sel.value || '');
    await saveAudioPrefs({ mic: v($('setMic')), speaker: v($('setSpeaker')), processing: $('setMicProcessing').checked });
    $('audioNote').textContent = 'Динамики и микрофон меняются сразу, даже во время сеанса';
  };
  $('setSpeaker').addEventListener('change', () => setTimeout(saveAudio, 0));
  $('setMicProcessing').addEventListener('change', () => setTimeout(async () => {
    await saveAudio();
    if (micTest) { await stopMicTest(); startMicTest(); }
  }, 0));
  $('setMic').addEventListener('change', () => setTimeout(async () => {
    await saveAudio();
    if (micTest) { stopMicTest(); startMicTest(); } // listen to the new one right away
  }, 0));

  let micTest = null;
  const dbOf = (rms) => (rms > 0 ? 20 * Math.log10(rms) : -Infinity);
  const SPEECH_DB = -50; // quieter than this the whole time = "nothing heard"

  /** Opens the mic and measures it: { peakDb, zero (only exact zeros came), track } after `ms`, while drawing the meter. */
  async function openMic(raw) {
    await window.zadmin.app.micTest(true);
    let stream;
    let fallback = false;
    const chosen = $('setMic').value === 'default' ? '' : $('setMic').value || ''; // what is selected right now
    try { ({ stream, fallback } = await openMicStream({ raw, deviceId: chosen })); } finally {
      window.zadmin.app.micTest(false); // the open stream keeps working, new requests are denied again
    }
    const ctx = new AudioContext();
    if (ctx.state !== 'running') await ctx.resume().catch(() => {}); // a suspended context reads as silence
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    ctx.createMediaStreamSource(stream).connect(an);
    return { stream, ctx, an, buf: new Float32Array(an.fftSize), peakDb: -Infinity, nonZero: false, raw, fallback };
  }

  function closeMic(m) {
    if (!m) return;
    m.stream.getTracks().forEach((x) => x.stop());
    m.ctx.close().catch(() => {});
  }

  function measure(m) {
    m.an.getFloatTimeDomainData(m.buf);
    let sum = 0;
    for (const v of m.buf) { sum += v * v; if (v !== 0) m.nonZero = true; }
    const db = dbOf(Math.sqrt(sum / m.buf.length));
    if (db > m.peakDb) m.peakDb = db;
    return db;
  }

  function showLevel(db) {
    const pct = Number.isFinite(db) ? Math.max(0, Math.min(100, ((db + 70) / 60) * 100)) : 0; // -70..-10 dB
    $('micLevel').style.width = pct.toFixed(0) + '%';
    $('micDb').textContent = Number.isFinite(db) ? `${db.toFixed(0)} дБ` : 'тишина';
  }

  async function startMicTest() {
    await saveAudio(); // the session must use the same mic the test uses
    let m;
    try { m = await openMic(!audioPrefs().processing); } catch (err) {
      return toast('Микрофон не открылся: ' + (err.name === 'NotFoundError' ? 'устройство не найдено' : err.name === 'NotAllowedError' ? 'нет доступа (Параметры Windows → Конфиденциальность → Микрофон)' : err.message));
    }
    const t = m.stream.getAudioTracks()[0];
    const st = t && t.getSettings ? t.getSettings() : {};
    console.log('[rtc] проверка микрофона:', t ? t.label : 'нет дорожки', JSON.stringify({ muted: t && t.muted, sampleRate: st.sampleRate, channels: st.channelCount, processing: !m.raw, ctx: m.ctx.state }));
    micTest = { m, raf: 0, started: Date.now(), triedRaw: m.raw };
    $('btnMicTest').querySelector('span').textContent = 'Остановить';
    $('micNote').textContent = (m.fallback ? 'Выбранный микрофон не открылся, слушаем микрофон Windows по умолчанию: ' : 'Скажите что-нибудь. Слушаем: ') + (t ? t.label : '') + (t && t.muted ? ' (Windows говорит, что вход выключен)' : '');
    const tick = async () => {
      if (!micTest) return;
      showLevel(measure(micTest.m));
      // 5 s of silence with processing on: try once more without it, that's the usual culprit
      if (!micTest.triedRaw && Date.now() - micTest.started > 5000 && micTest.m.peakDb < SPEECH_DB) {
        micTest.triedRaw = true;
        $('micNote').textContent = 'Тихо. Пробуем без шумоподавления…';
        const old = micTest.m;
        try {
          const raw = await openMic(true);
          closeMic(old);
          if (!micTest) { closeMic(raw); return; }
          micTest.m = raw;
          micTest.rawSince = Date.now();
        } catch { /* keep the old one */ }
      }
      micTest.raf = requestAnimationFrame(tick);
    };
    tick();
    micTest.timer = setTimeout(stopMicTest, 20000);
  }

  async function stopMicTest() {
    if (!micTest) return;
    const t = micTest;
    micTest = null;
    cancelAnimationFrame(t.raf);
    clearTimeout(t.timer);
    closeMic(t.m);
    showLevel(-Infinity);
    $('micDb').textContent = '';
    $('btnMicTest').querySelector('span').textContent = 'Проверить микрофон';
    const peak = t.m.peakDb;
    console.log('[rtc] проверка микрофона: пик', Number.isFinite(peak) ? peak.toFixed(1) + ' дБ' : 'тишина', 'без обработки:', t.m.raw);
    let note;
    if (peak >= SPEECH_DB && t.m.raw && audioPrefs().processing) {
      // works only without processing: switch it off for the sessions too
      await saveAudioPrefs({ ...audioPrefs(), processing: false });
      $('setMicProcessing').checked = false;
      note = `Микрофон работает только без шумоподавления (пик ${peak.toFixed(0)} дБ). Шумоподавление выключено.`;
    } else if (peak >= SPEECH_DB) {
      note = `Микрофон работает (пик ${peak.toFixed(0)} дБ).`;
    } else if (!t.m.nonZero) {
      note = 'Микрофон отдаёт полную тишину. Проверьте, что он включён в Windows, и выберите его в списке явно, а не «Как в Windows».';
    } else {
      note = `Звук есть, но очень тихий (пик ${peak.toFixed(0)} дБ). Прибавьте уровень: Параметры Windows → Звук → Свойства устройства ввода → Громкость.`;
    }
    $('micNote').textContent = note;
  }
  $('btnMicTest').addEventListener('click', () => (micTest ? stopMicTest() : startMicTest()));

  // short two-tone chime through the chosen output
  $('btnSpeakerTest').addEventListener('click', async () => {
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    const g = ctx.createGain();
    g.connect(dest);
    [[660, 0], [880, 0.25]].forEach(([f, at]) => {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(g);
      g.gain.setValueAtTime(0, ctx.currentTime + at);
      g.gain.linearRampToValueAtTime(0.3, ctx.currentTime + at + 0.02);
      g.gain.linearRampToValueAtTime(0, ctx.currentTime + at + 0.24);
      o.start(ctx.currentTime + at);
      o.stop(ctx.currentTime + at + 0.25);
    });
    const a = new Audio();
    a.srcObject = dest.stream;
    await setSink(a, $('setSpeaker').value === 'default' ? '' : $('setSpeaker').value);
    try { await a.play(); } catch (err) { toast('Не удалось воспроизвести: ' + err.message); }
    $('audioNote').textContent = 'Должно прозвучать два коротких сигнала';
    setTimeout(() => { a.pause(); a.srcObject = null; ctx.close().catch(() => {}); }, 900);
  });
}
const isOpen = (d) => { try { return d.shadowRoot.querySelector('dialog').open; } catch { return false; } };

// Expressive shape morphing: hover morphs pane badges, live badges pulse between two shapes
for (const b of document.querySelectorAll('[data-morph]')) {
  const [a, z] = b.dataset.morph.split('|');
  const card = b.closest('m3e-card') || b;
  const shape = b.querySelector('m3e-shape');
  card.addEventListener('mouseenter', () => { shape.name = z; });
  card.addEventListener('mouseleave', () => { shape.name = a; });
}
setInterval(() => {
  for (const b of document.querySelectorAll('[data-pulse]')) {
    if (!b.offsetParent) continue;
    const [a, z] = b.dataset.pulse.split('|');
    const shape = b.querySelector('m3e-shape');
    shape.name = shape.name === a ? z : a;
  }
}, 1400);

// ---- logo / window icon / tray icon follow the theme colors ----
let logoKey = '';
let logoRun = 0;
/**
 * m3e-theme recomputes its CSS variables asynchronously and not always within two frames, so after a
 * theme change the colours are checked a few times; the first check alone used to see the OLD colours
 * and decided nothing had changed (taskbar icon and the logo in ⚙ → Информация stayed as they were).
 */
function refreshLogo() {
  const run = ++logoRun;
  const th = $('theme');
  (async () => {
    if (th.updateComplete) await th.updateComplete.catch(() => {});
    // quick checks first, then every half second for 15 s: on a slow first start (fresh download being
    // scanned) the wallpaper colours can arrive late, and the taskbar would keep the first icon
    const waits = [0, 120, 350, 800, ...Array(28).fill(500)];
    for (const wait of waits) {
      // plain timers, no requestAnimationFrame: frames may not come while the window is covered by
      // other windows; getComputedStyle recalculates styles by itself
      await new Promise((r) => setTimeout(r, wait));
      if (run !== logoRun) return; // a newer change took over
      await paintLogo(); // does nothing while the colours stay the same
    }
  })();
}
async function paintLogo() {
  const c = logoColors($('theme'));
  const key = JSON.stringify(c);
  if (key === logoKey) return;
  logoKey = key;
  $('titleLogo').innerHTML = logoSvg(c, 18, 'tl');
  const about = $('aboutLogo');
  if (about) about.innerHTML = logoSvg(c, 96, 'ab');
  const ob = document.querySelector('#onboarding .ob-logo');
  if (ob) {
    const bg = ob.querySelectorAll('#ob-bg stop');
    [c.top, c.mid, c.bottom].forEach((col, i) => bg[i] && bg[i].setAttribute('stop-color', col));
    const z = ob.querySelectorAll('#ob-z stop');
    [c.zTop, c.zBottom].forEach((col, i) => z[i] && z[i].setAttribute('stop-color', col));
    const cur = ob.querySelector('.ob-cursor path');
    if (cur) { cur.setAttribute('fill', c.cursor); cur.setAttribute('stroke', c.cursorStroke); }
  }
  try { await window.zadmin.app.setIcon(await logoPng(c, 256)); } catch (err) { console.error(err); }
}
// the portable launcher draws its unpacking window in the same colours next time (new version)
function saveLauncherColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (n) => cs.getPropertyValue('--md-sys-color-' + n).trim();
  const c = {
    surface: v('surface-container'), outline: v('outline-variant'), text: v('on-surface'), text2: v('on-surface-variant'),
    primary: v('primary'), track: v('secondary-container'), hover: v('surface-container-highest'),
  };
  if (Object.values(c).every((x) => /^#[0-9a-f]{6}$/i.test(x))) window.zadmin.app.launcherColors(c).catch(() => {});
}
window.addEventListener('zadmin:theme', () => setTimeout(saveLauncherColors, 300));
window.addEventListener('focus', saveLauncherColors);
window.addEventListener('zadmin:theme', refreshLogo);
$('theme').addEventListener('change', refreshLogo);
// A window that starts behind other windows (first start from the launcher) may get its theme colours
// late. Check again once the window is really seen; nothing happens when the colours are the same.
window.addEventListener('focus', refreshLogo);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refreshLogo(); });

async function initOnboarding() {
  if (await window.zadmin.app.onboardedGet()) return;
  const ob = $('onboarding');
  ob.classList.remove('hidden');
  $('obContinue').addEventListener('click', async () => {
    await window.zadmin.app.onboardedSet();
    ob.classList.add('leaving');
    ob.addEventListener('animationend', () => ob.remove(), { once: true });
  }, { once: true });
}

initSounds();
initOnboarding();
initHomeCompact(); // before the theme: it announces the layout
initXpControls(); // XP style: real XP controls in place of the Material ones
initToolbarHide(); // ⚙ → Панель сеанса
initTheme().catch((err) => console.error(err)).finally(refreshLogo);
initHost();
initOperator({ showScreen });
initSteamUi();
initAppDialog();
showScreen('home');
