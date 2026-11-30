// Compact main screen (⚙ → Оформление → Главный экран → Компактный), test version.
// A small window laid out like old remote-help utilities: on the left the ID, password and link as
// "pills" with Запустить / Остановить; on the right the operator form; a status bar at the bottom.
// The compact block only mirrors the normal host card and presses its real buttons, so the session
// logic is exactly the same in both layouts.

const $ = (id) => document.getElementById(id);
const shown = (id) => { const e = $(id); return !!e && !e.classList.contains('hidden'); };
const text = (id) => (($(id) || {}).textContent || '').trim();

export function initHomeCompact() {
  let compact = false;
  let sized = null; // what we last asked the main process for

  // the window is small only on the home screen; a remote session gets the normal size back
  function syncWindow() {
    const want = compact && !document.body.classList.contains('in-session');
    if (want === sized) return;
    sized = want;
    window.zadmin.app.homeCompact(want).catch(() => {});
  }

  // Write only real changes: the compact block lives inside #home, which is observed, so writing the
  // same text again would trigger the observer again (an endless loop that froze the window).
  const set = (id, v) => { const e = $(id); if (e && e.textContent !== v) e.textContent = v; };
  const prop = (id, k, v) => { const e = $(id); if (e && e[k] !== v) e[k] = v; };
  let busy = false;
  function update() {
    if (busy) return;
    busy = true;
    try {
      const ready = shown('hostReady');
      const starting = shown('hostStarting');
      const active = shown('hostActive');
      // the pills
      set('hcId', text('myId') || '···');
      set('hcPw', ready && text('hostPassword') ? text('hostPassword') : '—');
      set('hcLink', ready && text('hostLink') ? text('hostLink') : starting ? (text('hostStage') || 'Подготовка…') : 'нажмите «Запустить»');
      prop('hcLink', 'title', ready ? text('hostLink') : '');
      // the buttons mirror what the normal card allows
      prop('hcStart', 'disabled', !shown('hostIdle'));
      prop('hcStop', 'disabled', !(ready || starting));
      prop('hcCopy', 'disabled', !ready);
      document.body.classList.toggle('host-live', active);
      // the status bar
      let s = 'Готово';
      if (active) s = 'Идёт сеанс: к этому компьютеру подключён оператор';
      else if (ready) s = `Ожидание оператора. Ссылка одноразовая, сгорит через ${text('hostCountdownText') || '15:00'}`;
      else if (starting) s = text('hostStage') || 'Подготовка…';
      else if (text('opStatus')) s = text('opStatus');
      set('statusBar', s);
    } finally {
      busy = false;
    }
  }
  // changes made by update() itself arrive asynchronously: coalesce them into one run per frame
  let queued = false;
  const schedule = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; update(); }); };

  $('hcStart').addEventListener('click', () => $('btnHostStart').click());
  $('hcStop').addEventListener('click', () => (shown('hostStarting') ? $('btnHostCancel') : $('btnHostStop')).click());
  $('hcCopy').addEventListener('click', () => $('btnCopyAll').click());

  const watch = { subtree: true, attributes: true, attributeFilter: ['class'], childList: true, characterData: true };
  new MutationObserver(schedule).observe($('home'), watch);
  new MutationObserver(schedule).observe($('myId'), watch);
  new MutationObserver(syncWindow).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  window.addEventListener('zadmin:layout', (e) => {
    compact = e.detail === 'compact';
    document.body.classList.toggle('home-compact', compact);
    // the palette and ⚙ buttons sit in the title bar in the small window (the top bar is hidden there)
    const theme = $('btnTheme'), gear = $('btnAppSettings').parentElement;
    if (compact) {
      if (!$('tbMoved')) $('winCtl').before(Object.assign(document.createElement('span'), { id: 'tbMoved', className: 'tb-moved' }));
      $('tbMoved').append(theme, gear);
    } else if ($('tbMoved')) {
      const bar = document.querySelector('.topbar');
      bar.append(theme, gear);
      $('tbMoved').remove();
    }
    // no room reserved for hints under the operator fields in the small window
    for (const ff of document.querySelectorAll('#home m3e-form-field')) { if (compact) ff.setAttribute('hide-subscript', 'always'); else ff.removeAttribute('hide-subscript'); }
    syncWindow();
    update();
  });
  update();
}
