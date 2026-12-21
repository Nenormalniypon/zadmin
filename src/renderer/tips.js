// M3 tooltips instead of the grey Windows ones. Any element with a title gets one: the title moves
// to data-tip (so Windows doesn't show its own), "Name: details" becomes a rich tooltip with a
// heading, and key combos (Shift+Esc, Ctrl+Z, (P)) are drawn as keys.

const KEY_RE = /((?:Ctrl|Shift|Alt|Win|Esc|Enter|Tab)(?:\s*\+\s*[\wА-Яа-яЁё/]+)+|Shift\+Esc|\((?:[A-Z])\)|\bEsc\b)/g;

let tip = null;
let timer = 0;
let current = null;
let lastHide = 0;

function ensure() {
  if (tip) return tip;
  tip = document.createElement('div');
  tip.className = 'm3-tip';
  tip.setAttribute('role', 'tooltip');
  tip.setAttribute('popover', 'manual');
  document.body.append(tip);
  return tip;
}

function textWithKeys(parent, text) {
  let last = 0;
  for (const m of text.matchAll(KEY_RE)) {
    if (m.index > last) parent.append(text.slice(last, m.index));
    const k = document.createElement('kbd');
    k.textContent = m[0].replace(/^\(|\)$/g, '');
    parent.append(k);
    last = m.index + m[0].length;
  }
  if (last < text.length) parent.append(text.slice(last));
}

function fill(text) {
  const t = ensure();
  t.replaceChildren();
  const clean = text.replace(/^\d+\s·\s/, ''); // "1 · Настройки" -> "Настройки"
  const i = clean.indexOf(': ');
  const rich = i > 0 && i <= 34 && clean.length - i > 18;
  t.classList.toggle('rich', rich);
  if (rich) {
    const h = document.createElement('b');
    h.textContent = clean.slice(0, i);
    const p = document.createElement('span');
    textWithKeys(p, clean.slice(i + 2).replace(/^./, (c) => c.toUpperCase()));
    t.append(h, p);
  } else {
    textWithKeys(t, clean);
  }
}

function place(el) {
  const t = ensure();
  const r = el.getBoundingClientRect();
  const w = t.offsetWidth, h = t.offsetHeight;
  let x = r.left + r.width / 2 - w / 2;
  x = Math.max(8, Math.min(window.innerWidth - w - 8, x));
  let y = r.bottom + 8;
  let below = true;
  if (y + h > window.innerHeight - 8) { y = r.top - h - 8; below = false; }
  t.style.left = `${Math.round(x)}px`;
  t.style.top = `${Math.round(y)}px`;
  t.classList.toggle('above', !below);
}

function show(el) {
  const text = el.dataset.tip;
  if (!text || !el.isConnected) return;
  const t = ensure();
  fill(text);
  try { if (t.matches(':popover-open')) t.hidePopover(); t.showPopover(); } catch { /* old engine */ }
  t.classList.remove('in');
  place(el);
  void t.offsetWidth;
  t.classList.add('in');
}

function hide() {
  clearTimeout(timer);
  if (current) lastHide = Date.now();
  current = null;
  if (!tip) return;
  tip.classList.remove('in');
  try { if (tip.matches(':popover-open')) tip.hidePopover(); } catch { /* ignore */ }
}

// title -> data-tip, so Windows never shows its own grey tooltip for it
function take(el) {
  const t = el.getAttribute('title');
  el.removeAttribute('title');
  if (t) el.dataset.tip = t;
  else delete el.dataset.tip;
  if (t && !el.hasAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', t.split(':')[0]);
  // the text changed under the mouse (live ping and quality, a toggle): the open tooltip follows
  if (el === current && tip && tip.classList.contains('in')) {
    if (t) { fill(t); place(el); } else hide();
  }
}

export function initTips() {
  // A title set after the first hover (live status, a toggle switched, a dialog built on the fly) used
  // to stay a title until the next pointerover, and Windows showed its white tooltip meanwhile.
  // Every title is taken as soon as it appears.
  document.querySelectorAll('[title]').forEach(take);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'attributes') {
        if (m.target.hasAttribute('title')) take(m.target);
        continue;
      }
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.hasAttribute('title')) take(n);
        n.querySelectorAll('[title]').forEach(take);
      }
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });

  document.addEventListener('pointerover', (e) => {
    const el = e.target instanceof Element ? e.target.closest('[title], [data-tip]') : null;
    if (!el || el === current) return;
    if (el.hasAttribute('title')) take(el);
    if (!el.dataset.tip) return;
    hide();
    current = el;
    // like M3: a short wait, shorter when you move from one tooltip to the next
    timer = setTimeout(() => { if (current === el) show(el); }, Date.now() - lastHide < 600 ? 120 : 480);
  }, true);
  document.addEventListener('pointerout', (e) => {
    if (!current) return;
    const to = e.relatedTarget;
    if (to instanceof Node && current.contains(to)) return;
    hide();
  }, true);
  for (const ev of ['pointerdown', 'wheel', 'keydown', 'blur']) window.addEventListener(ev, () => { if (current) hide(); }, true);
  document.addEventListener('scroll', () => { if (current) hide(); }, true);
}
