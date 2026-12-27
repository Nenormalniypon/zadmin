// Steam in the interface:
//  - ⚙ → Туннели: which Valve relay server to use, with the ping from this PC
//  - host (Steam tunnel): «Пригласить из Steam» -> friends list -> a private invite with the link and password
//  - operator: an accepted invite asks once and connects, nothing to copy
import { $, el, icon, toast, ask } from './ui.js';

const z = () => window.zadmin.steam;
const errText = (e) => String((e && e.message) || e || '').replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// ---------- ⚙ → Туннели: relay server ----------
let popsLoaded = false;
async function renderPops(force = false) {
  const box = $('steamPops');
  if (!box || (popsLoaded && !force)) return;
  box.replaceChildren(el('div', { class: 'muted small', text: 'Измеряем пинг до серверов Steam…' }));
  const r = await z().pops().catch((e) => ({ ok: false, error: errText(e) }));
  if (!r.ok) { box.replaceChildren(el('div', { class: 'muted small', text: r.error || 'Steam не ответил' })); return; }
  if (!r.list.length) {
    // right after Steam starts the pings take 10-30 s: try again while the section stays open
    box.replaceChildren(el('div', { class: 'muted small', text: 'Steam ещё измеряет пинг до серверов, подождите…' }));
    setTimeout(() => { if (box.isConnected && box.offsetParent) renderPops(true); }, 3000);
    return;
  }
  popsLoaded = true;
  const best = r.list[0];
  const row = (code, title, sub, ping) => {
    const sel = (r.selected || '') === code;
    const b = el('button', { type: 'button', class: 'pop' + (sel ? ' selected' : ''), role: 'radio', 'aria-checked': String(sel) }, [
      el('span', { class: 'pop-title', text: title }),
      el('span', { class: 'pop-sub muted small', text: sub }),
      ping == null ? el('span') : el('span', { class: 'pop-ping ' + (ping < 60 ? 'good' : ping < 120 ? 'ok' : 'bad'), text: `${ping} мс` }),
    ]);
    b.addEventListener('click', async () => {
      const s = await z().popSet(code).catch((e) => ({ ok: false, error: errText(e) }));
      if (!s.ok) return toast(s.error || 'Не получилось');
      r.selected = code;
      for (const x of box.querySelectorAll('.pop')) { x.classList.remove('selected'); x.setAttribute('aria-checked', 'false'); }
      b.classList.add('selected');
      b.setAttribute('aria-checked', 'true');
      toast(code ? `Сервер Steam: ${title}. Действует со следующего подключения` : 'Сервер Steam выбирается сам');
    });
    return b;
  };
  box.replaceChildren(
    row('', 'Авто', best ? `Steam сам выберет лучший путь, ближе всего ${best.city}` : 'Steam сам выберет лучший путь', null),
    ...r.list.map((p) => row(p.code, p.city, p.code.toUpperCase(), p.ping)),
  );
}

// ---------- host: invite a friend ----------
let dlg = null;
function friendsDialog() {
  if (dlg) return dlg;
  const list = el('div', { class: 'sf-list' });
  const close = el('m3e-icon-button', { title: 'Закрыть' }, [icon('close')]);
  // search by name: with many friends the right one is found by a few letters
  const search = el('input', { class: 'sf-search-input', type: 'search', placeholder: 'Поиск друга', spellcheck: 'false', autocomplete: 'off' });
  const find = el('label', { class: 'sf-search' }, [icon('search'), search]);
  const box = el('div', { class: 'sf-box', role: 'dialog', 'aria-label': 'Пригласить из Steam' }, [
    el('div', { class: 'sf-head' }, [el('b', { text: 'Пригласить из Steam' }), el('span', { class: 'spacer' }), close]),
    el('div', { class: 'muted small sf-note', text: 'Когда друг примет приглашение, его Z Admin подключится без ссылки и пароля. Разрешить подключение нужно будет вам.' }),
    find,
    list,
  ]);
  const wrap = el('div', { class: 'sf-wrap hidden' }, [box]);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) hide(); });
  close.addEventListener('click', () => hide());
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !wrap.classList.contains('hidden')) hide(); });
  search.addEventListener('input', () => filter());
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; filter(); } });
  document.body.append(wrap);
  function hide() { wrap.classList.add('hidden'); }
  // hides friends whose name doesn't contain the typed text (any case, ё = е)
  const norm = (t) => String(t || '').toLowerCase().replace(/ё/g, 'е');
  function filter() {
    const q = norm(search.value.trim());
    let shown = 0;
    for (const it of list.querySelectorAll('.sf-item')) {
      const hit = !q || norm(it.dataset.name).includes(q);
      it.classList.toggle('hidden', !hit);
      if (hit) shown += 1;
    }
    let none = list.querySelector('.sf-none');
    if (!none) { none = el('div', { class: 'muted small sf-none hidden' }); list.append(none); }
    none.textContent = `Никого не нашли по «${search.value.trim()}»`;
    none.classList.toggle('hidden', !q || shown > 0 || !list.querySelector('.sf-item'));
  }
  dlg = { wrap, list, search, filter, hide };
  return dlg;
}

const creds = () => ({ link: $('hostLink').textContent.trim(), password: $('hostPassword').textContent.trim() });

async function openFriends() {
  const d = friendsDialog();
  d.list.replaceChildren(el('div', { class: 'muted small', text: 'Загружаем друзей из Steam…' }));
  d.search.value = '';
  d.wrap.classList.remove('hidden');
  setTimeout(() => d.search.focus(), 0);
  const r = await z().friends().catch((e) => ({ ok: false, error: errText(e) }));
  if (!r.ok) { d.list.replaceChildren(el('div', { class: 'muted small', text: r.error })); return; }
  if (!r.list.length) { d.list.replaceChildren(el('div', { class: 'muted small', text: 'В Steam пока нет друзей' })); return; }
  d.list.replaceChildren(...r.list.map((f) => {
    const btn = el('m3e-button', { variant: f.zadmin ? 'filled' : 'tonal', size: 'small' }, ['Пригласить']);
    btn.disabled = !f.online;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const s = await z().invite({ friend: f.id, ...creds() }).catch((e) => ({ ok: false, error: errText(e) }));
      if (!s.ok) { btn.disabled = false; return toast(s.error); }
      btn.replaceChildren('Отправлено');
      toast(f.zadmin ? `Приглашение отправлено: ${f.name}` : `Приглашение отправлено: ${f.name}. У него должен быть открыт Z Admin`);
    });
    const ava = f.avatar ? el('img', { class: 'sf-ava', src: f.avatar, alt: '' }) : el('span', { class: 'sf-ava sf-ava-empty' }, [icon('person')]);
    return el('div', { class: 'sf-item' + (f.online ? '' : ' offline'), 'data-name': f.name }, [
      ava,
      el('div', { class: 'sf-text' }, [el('div', { class: 'sf-name', text: f.name }), el('small', { class: f.zadmin ? 'sf-zadmin' : 'muted', text: f.status })]),
      btn,
    ]);
  }));
  d.filter(); // a name typed while the list was loading
}

export function initSteamUi() {
  if (!window.zadmin.steam) return;
  // the invite button shows only for a Steam link
  const sync = () => $('btnSteamInvite').classList.toggle('hidden', !/^zsteam:\/\//.test($('hostLink').textContent.trim()));
  new MutationObserver(sync).observe($('hostLink'), { childList: true, characterData: true, subtree: true });
  sync();
  $('btnSteamInvite').addEventListener('click', openFriends);
  $('btnSteamPopsRefresh').addEventListener('click', () => renderPops(true));
  // the list is there only while the Steam tunnel is chosen (app.js shows it and asks for it)
  window.addEventListener('zadmin:steam-pops', () => renderPops());

  // operator side: an invite accepted in Steam
  const inSession = () => document.body.classList.contains('in-session');
  z().onInvite(async (inv) => {
    if (!inv || !inv.link) return;
    const yes = await ask({ title: `${inv.name} приглашает подключиться`, text: 'Вы подключитесь к его компьютеру через Steam, ссылку и пароль вводить не нужно. Он ещё раз подтвердит подключение у себя.' + (inSession() ? ' Текущий сеанс завершится.' : ''), ok: 'Подключиться' });
    if (!yes) return;
    // the old session may still be waiting for a lost connection: without this the new one was refused
    if (inSession()) $('tbEnd').click();
    for (let i = 0; i < 40 && (inSession() || $('btnConnect').disabled); i++) await new Promise((r) => setTimeout(r, 100));
    const set = (id, v) => { const e = $(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    set('opLink', inv.link);
    set('opPassword', inv.password);
    $('btnConnect').click();
  });
}
