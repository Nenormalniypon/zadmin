// ⚙ search: rows of every section that contain all typed words, under the name of their section.
// A word may also be in the section name or in the heading over the row, then all its rows match.
// data-kw on a row: more words to find it by. data-nosearch: found only by section or heading.

import { $, el, icon } from './ui.js';

const norm = (s) => String(s).toLowerCase().replace(/ё/g, 'е').replace(/обоих/g, 'двоих') // «у обоих» is not «обои»
  .replace(/\s+/g, ' ');
// «обои» also finds «обоев»: without the ending of longer words
const words = (q) => norm(q).split(' ').filter(Boolean).map((w) => (w.length > 4 ? w.replace(/[аеиоуыэюяйь]{1,2}$/, '') : w));

export function initSettingsSearch(openSection) {
  const box = $('setBody'), input = $('setSearch'), nav = $('setNav');
  const secs = [...box.querySelectorAll('section')].map((sec) => {
    const btn = nav.querySelector(`button[data-sec="${sec.dataset.sec}"]`);
    const name = btn.querySelector('span').textContent;
    const head = el('button', { type: 'button', class: 'ss-sec' }, [icon(btn.querySelector('m3e-icon').getAttribute('name')), el('span', { text: name }), icon('chevron_right')]);
    head.addEventListener('click', () => { clear(); openSection(sec.dataset.sec); });
    sec.prepend(head);
    return { sec, btn, name, head };
  });

  // Rows with the heading over them. A block with a heading of its own (the Steam server) is one row.
  function* rows(sec) {
    let h4 = null;
    for (const c of sec.children) {
      if (c.matches('.ss-sec')) continue;
      if (c.matches('h4')) { h4 = c; continue; }
      if (c.matches('.plates') && !c.hasAttribute('data-nosearch')) {
        for (const r of c.children) yield { el: r, h4, text: r.textContent };
      } else if (c.matches('.tbh-list')) {
        for (const g of c.children) for (const r of g.querySelectorAll('.check')) yield { el: r, h4, text: g.querySelector('b').textContent + ' ' + r.textContent, card: g };
      } else yield { el: c, h4, text: c.matches('p, [data-nosearch]') ? '' : c.textContent };
    }
  }
  const usable = (e) => !e.closest('.hidden:not(section)') && !(document.documentElement.classList.contains('style-xp') && e.closest('.m3-only'));

  function filter() {
    const q = words(input.value);
    const on = q.length > 0;
    box.classList.toggle('searching', on);
    nav.classList.toggle('searching', on);
    $('setSearchClear').classList.toggle('hidden', !on);
    let any = false;
    for (const { sec, btn, name, head } of secs) {
      let found = false;
      const heads = new Map(); // h4 or card -> has something under it
      for (const r of rows(sec)) {
        const text = norm([name, r.h4 ? r.h4.textContent : '', r.text, r.el.dataset.kw || ''].join(' '));
        const hit = !on || (usable(r.el) && q.every((w) => text.includes(w)));
        r.el.classList.toggle('ss-off', !hit);
        for (const h of [r.h4, r.card]) if (h) heads.set(h, heads.get(h) || hit);
        // a note alone is no result
        if (hit && !r.el.matches('p')) found = true;
      }
      for (const [h, hit] of heads) h.classList.toggle('ss-off', !hit);
      sec.classList.toggle('ss-on', on && found);
      btn.classList.toggle('ss-dim', on && !found);
      head.classList.toggle('ss-off', !on);
      any = any || found;
    }
    $('setNone').classList.toggle('hidden', !on || any);
  }

  function clear() {
    if (!input.value) return;
    input.value = '';
    filter();
  }
  input.addEventListener('input', () => { filter(); box.scrollTop = 0; });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !input.value) return; // an empty box: Esc closes ⚙ as usual
    e.preventDefault(); e.stopPropagation();
    clear();
  });
  $('setSearchClear').addEventListener('click', () => { clear(); input.focus(); });
  // lists that are drawn again while the results are shown (tunnels, operators, sound devices)
  let queued = 0;
  new MutationObserver(() => {
    if (!input.value || queued) return;
    queued = requestAnimationFrame(() => { queued = 0; filter(); });
  }).observe(box, { childList: true, subtree: true });
  filter();
  return { clear };
}
