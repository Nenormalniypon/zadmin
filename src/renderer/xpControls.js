// Windows XP style (test version): real XP controls instead of the Material ones.
//
// While <html> has the class "style-xp", every Material control below gets an XP twin right next
// to it and is itself hidden (class "xp-replaced"). The twin only shows the control's state and
// sends the person's input back into it (same events the app listens to), so the app logic keeps
// working with the Material element as before:
//   m3e-switch            -> XP check box
//   m3e-segmented-button  -> XP radio buttons
//   m3e-slider            -> XP track bar (<input type=range>)
//   m3e-form-field        -> label above + plain field; an m3e-select inside -> native <select>
//   m3e-linear / circular progress (wavy) -> XP green block bar; m3e-loading-indicator -> hourglass
// Turning XP off removes the twins and puts everything back.

const ROOT = document.documentElement;
const isXp = () => ROOT.classList.contains('style-xp');
const SEL = 'm3e-switch, m3e-checkbox, m3e-select, m3e-segmented-button, m3e-slider, m3e-form-field, m3e-linear-progress-indicator, m3e-circular-progress-indicator, m3e-loading-indicator';

const twins = new Map(); // original element -> { el, sync(), undo() }
// our own twins: changes inside them must not wake the observer again (that loop froze the window once)
const TWIN = '.xp-check, .xp-radios, .xp-range, .xp-field, .xp-progress, .xp-hourglass, .xp-select, .xp-select-box';
const inTwin = (n) => !!(n && n.closest && n.closest(TWIN));
const el = (tag, cls, props = {}) => Object.assign(document.createElement(tag), cls ? { className: cls } : {}, props);
const shownByApp = (o) => !o.classList.contains('hidden') && !o.hasAttribute('hidden');
const fire = (target, ...types) => { for (const t of types) target.dispatchEvent(new Event(t, { bubbles: true, composed: true })); };

function mirrorVisibility(o, twin) {
  twin.classList.toggle('hidden', !shownByApp(o));
}

// ---------------------------------------------------------------- builders
function switchTwin(sw) {
  const box = el('span', 'xp-check', { role: 'checkbox', tabIndex: -1 });
  box.addEventListener('click', (e) => {
    // inside a <label> the label already forwards the click to the switch
    if (box.closest('label')) return;
    e.preventDefault();
    sw.click();
  });
  sw.after(box);
  return {
    el: box,
    sync() {
      box.classList.toggle('on', !!sw.checked);
      box.classList.toggle('dis', !!sw.disabled);
      box.setAttribute('aria-checked', sw.checked ? 'true' : 'false');
      mirrorVisibility(sw, box);
    },
  };
}

function segmentedTwin(group) {
  const wrap = el('span', 'xp-radios', { role: 'radiogroup' });
  let sig = '';
  function build() {
    const segs = [...group.querySelectorAll('m3e-button-segment')];
    const s = segs.map((x) => x.getAttribute('value') + ':' + x.textContent.trim() + ':' + x.classList.contains('hidden')).join('|');
    if (s === sig) return segs;
    sig = s;
    wrap.replaceChildren(...segs.map((seg) => {
      const item = el('label', 'xp-radio');
      item.dataset.value = seg.getAttribute('value') || '';
      item.append(el('span', 'dot'), el('span', '', { textContent: seg.textContent.trim() }));
      item.addEventListener('click', (e) => { e.preventDefault(); if (!seg.checked && !seg.disabled && !group.disabled) seg.click(); });
      return item;
    }));
    return segs;
  }
  group.after(wrap);
  return {
    el: wrap,
    sync() {
      const segs = build();
      segs.forEach((seg, i) => {
        const item = wrap.children[i];
        if (!item) return;
        item.classList.toggle('on', !!seg.checked);
        item.classList.toggle('hidden', seg.classList.contains('hidden'));
        item.classList.toggle('dis', !!(seg.disabled || group.disabled));
      });
      mirrorVisibility(group, wrap);
    },
  };
}

function sliderTwin(sl) {
  const thumb = () => sl.querySelector('m3e-slider-thumb');
  const r = el('input', 'xp-range', { type: 'range' });
  const push = (type) => {
    const t = thumb();
    if (!t) return;
    t.value = Number(r.value);
    fire(sl, type);
  };
  r.addEventListener('input', () => push('input'));
  r.addEventListener('change', () => push('change'));
  sl.after(r);
  return {
    el: r,
    sync() {
      for (const a of ['min', 'max', 'step']) { const v = sl.getAttribute(a); if (v != null && r.getAttribute(a) !== v) r.setAttribute(a, v); }
      const t = thumb();
      if (t && document.activeElement !== r && String(t.value) !== r.value) r.value = String(t.value);
      r.disabled = !!sl.disabled;
      mirrorVisibility(sl, r);
    },
  };
}

function selectTwin(sel, host) {
  const s = el('select', 'xp-select');
  let sig = '';
  s.addEventListener('change', () => {
    // a hidden m3e-select does not always take .value: mark the option itself too
    const o = [...sel.querySelectorAll('m3e-option')].find((x) => (x.getAttribute('value') ?? '') === s.value);
    if (o) o.selected = true;
    sel.value = s.value;
    fire(sel, 'input', 'change');
  });
  host.append(s);
  return {
    sync() {
      const opts = [...sel.querySelectorAll('m3e-option')];
      const sg = opts.map((o) => `${o.getAttribute('value')}\u0001${o.textContent.trim()}\u0001${o.disabled}`).join('\u0002');
      if (sg !== sig) {
        sig = sg;
        s.replaceChildren(...opts.map((o) => el('option', '', { value: o.getAttribute('value') ?? '', textContent: o.textContent.trim(), disabled: !!o.disabled })));
      }
      const v = sel.value == null ? '' : String(sel.value);
      if (document.activeElement !== s && s.value !== v) s.value = v;
      s.disabled = !!sel.disabled;
    },
  };
}

function lonelySelectTwin(sel) {
  const box = el('span', 'xp-select-box');
  sel.after(box);
  const inner = selectTwin(sel, box);
  return { el: box, sync() { inner.sync(); mirrorVisibility(sel, box); } };
}

function fieldTwin(ff) {
  const label = ff.querySelector('[slot="label"]');
  const box = el('div', 'xp-field');
  box.append(el('span', 'xp-flabel', { textContent: label ? label.textContent.trim() : '' }));
  ff.after(box);
  const input = ff.querySelector('input, textarea');
  const sel = ff.querySelector('m3e-select');
  let inner = null;
  let home = null;
  if (input) { home = { parent: input.parentNode, next: input.nextSibling }; box.append(input); }
  else if (sel) inner = selectTwin(sel, box);
  return {
    el: box,
    sync() { if (inner) inner.sync(); mirrorVisibility(ff, box); },
    undo() { if (input && home) home.parent.insertBefore(input, home.next && home.next.parentNode === home.parent ? home.next : null); },
  };
}

function progressTwin(p) {
  const circular = p.tagName === 'M3E-CIRCULAR-PROGRESS-INDICATOR';
  const box = el('span', 'xp-progress' + (circular ? ' small' : ''));
  const bar = el('span', 'xp-progress-bar');
  box.append(bar);
  const pct = circular ? el('b', 'xp-progress-pct') : null;
  if (pct) box.append(pct);
  p.after(box);
  return {
    el: box,
    sync() {
      const ind = p.hasAttribute('indeterminate');
      const max = Number(p.getAttribute('max')) || 100;
      const v = Math.max(0, Math.min(max, Number(p.getAttribute('value') ?? p.value) || 0));
      box.classList.toggle('ind', ind);
      bar.style.width = ind ? '' : `${(v / max) * 100}%`;
      if (pct) pct.textContent = ind ? '' : `${Math.round((v / max) * 100)}%`;
      mirrorVisibility(p, box);
    },
  };
}

function loadingTwin(l) {
  const glass = el('m3e-icon', 'xp-hourglass');
  glass.setAttribute('name', 'progress_activity'); // the XP icon set draws this as an hourglass
  l.after(glass);
  return { el: glass, sync() { mirrorVisibility(l, glass); } };
}

// ---------------------------------------------------------------- on / off
function make(o) {
  if (twins.has(o) || o.closest('.xp-skip')) return;
  // a select or field nested in a field we already replace is handled by that field
  if (o.tagName === 'M3E-SELECT' && o.closest('m3e-form-field')) return;
  let t = null;
  switch (o.tagName) {
    case 'M3E-SWITCH': case 'M3E-CHECKBOX': t = switchTwin(o); break;
    case 'M3E-SELECT': t = lonelySelectTwin(o); break;
    case 'M3E-SEGMENTED-BUTTON': t = segmentedTwin(o); break;
    case 'M3E-SLIDER': t = sliderTwin(o); break;
    case 'M3E-FORM-FIELD': t = fieldTwin(o); break;
    case 'M3E-LINEAR-PROGRESS-INDICATOR': case 'M3E-CIRCULAR-PROGRESS-INDICATOR': t = progressTwin(o); break;
    case 'M3E-LOADING-INDICATOR': t = loadingTwin(o); break;
    default: return;
  }
  o.classList.add('xp-replaced');
  twins.set(o, t);
  t.sync();
}

function syncAll() {
  for (const [o, t] of twins) {
    if (!o.isConnected) { t.el.remove(); twins.delete(o); continue; }
    t.sync();
  }
}

let mo = null;
let timer = 0;
function enable() {
  for (const o of document.querySelectorAll(SEL)) make(o);
  // controls added later (chat file rings, re-rendered lists) and state set by code without events
  mo = new MutationObserver((records) => {
    let touched = false;
    for (const r of records) {
      for (const n of r.addedNodes) {
        if (!(n instanceof Element) || inTwin(n)) continue;
        if (n.matches(SEL)) make(n);
        for (const c of n.querySelectorAll(SEL)) make(c);
      }
      if (r.type === 'attributes' && !inTwin(r.target)) touched = true;
    }
    if (touched) syncAll();
  });
  mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['checked', 'disabled', 'value', 'class', 'hidden', 'indeterminate'] });
  timer = setInterval(syncAll, 400);
  // bubble phase on purpose: a twin's own handler must write its value first, then everything syncs
  document.addEventListener('change', syncAll);
  document.addEventListener('input', syncAll);
}

function disable() {
  if (mo) { mo.disconnect(); mo = null; }
  clearInterval(timer);
  document.removeEventListener('change', syncAll);
  document.removeEventListener('input', syncAll);
  for (const [o, t] of twins) {
    if (t.undo) t.undo();
    t.el.remove();
    o.classList.remove('xp-replaced');
  }
  twins.clear();
}

/** Follows the "style-xp" class on <html>: XP twins on, Material controls back when it goes. */
export function initXpControls() {
  let on = false;
  const check = () => {
    const want = isXp();
    if (want === on) return;
    on = want;
    if (on) enable(); else disable();
  };
  new MutationObserver(check).observe(ROOT, { attributes: true, attributeFilter: ['class'] });
  check();
}
