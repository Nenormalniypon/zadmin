'use strict';
// HOST overlay: shows the operator's drawing over the shared monitor, and lets the host user draw too
// (only when the operator allowed it). Same tools as the operator's toolbar.
const canvas = document.getElementById('c');
const ink = new window.ZInk(canvas);
const fit = () => ink.resize(window.innerWidth, window.innerHeight);
window.addEventListener('resize', fit);
fit();

window.overlay.onDraw((m) => ink.add(m));
window.overlay.onClear(() => ink.clear());

// this window is the operator's blue cursor (the arrow tip is the top-left corner)
window.overlay.onGhost(() => {
  document.body.classList.add('ghost');
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 36 36');
  s.setAttribute('class', 'ghost-cursor');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M3 2 L3 26 L9.5 20 L14 30.5 L18.5 28.5 L14 18.5 L23 18.5 Z');
  s.append(p);
  document.body.append(s);
});

// the operator points at a spot: two rings spread out there and fade
window.overlay.onPoint((m) => {
  if (!m || !Number.isFinite(m.x) || !Number.isFinite(m.y)) return;
  const el = document.createElement('div');
  el.className = 'point';
  el.style.left = `${m.x * window.innerWidth}px`;
  el.style.top = `${m.y * window.innerHeight}px`;
  el.append(document.createElement('i'), document.createElement('i'));
  document.body.append(el);
  setTimeout(() => el.remove(), 1600);
});

const PALETTE = ['#2ea8ff', '#ff3b6b', '#ff6d00', '#ffd600', '#00c853', '#00b8d4', '#7c4dff', '#e040fb', '#ffffff', '#9e9e9e', '#212121', '#795548'];
const TOOLS = [['pen', 'Ручка (P)'], ['marker', 'Маркер (M)'], ['line', 'Линия (L)'], ['arrow', 'Стрелка (A)'], ['rect', 'Прямоугольник (R)'], ['ellipse', 'Эллипс (O)'], ['text', 'Текст (T): щёлкните, напишите, Enter'], ['eraser', 'Ластик (E)']];
const KEYS = { p: 'pen', m: 'marker', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', e: 'eraser' };
// tiny line icons (the overlay has no icon font)
const ICONS = {
  pen: 'M4 20l4-1 11-11-3-3L5 16l-1 4z',
  marker: 'M6 14l8-8 4 4-8 8H6v-4zM4 20h16',
  line: 'M5 19L19 5',
  arrow: 'M6 18L18 6M10 6h8v8',
  rect: 'M5 6h14v12H5z',
  ellipse: 'M12 6c4 0 8 2.7 8 6s-4 6-8 6-8-2.7-8-6 4-6 8-6z',
  text: 'M5 6h14M12 6v12M9 18h6',
  eraser: 'M8 20h12M5 15l9-9 5 5-7 7H8l-3-3z',
  palette: 'M12 4a8 8 0 100 16c1 0 1.5-.7 1.5-1.5S13 17 13 16s.7-1.5 1.5-1.5H17a3 3 0 003-3C20 7.4 16.4 4 12 4zM8 11h.01M11 8h.01M15 8h.01',
  fill: 'M5 12l7-7 7 7-7 7-7-7zM19 16c0 1 1 2 1 3a1 1 0 01-2 0c0-1 1-2 1-3z',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  clear: 'M6 7h12M9 7V5h6v2M8 7l1 12h6l1-12',
  check: 'M5 12l5 5 9-10',
};
function svg(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}
for (const i of document.querySelectorAll('[data-ico]')) i.append(svg(i.dataset.ico));

let style = { tool: 'pen', color: PALETTE[0], size: 5, fill: false };
const toolBtns = TOOLS.map(([t, title]) => {
  const b = document.createElement('button');
  b.className = 'ibtn tool';
  b.title = title;
  b.dataset.tool = t;
  b.append(svg(t));
  b.addEventListener('click', () => { style.tool = t; render(); });
  return b;
});
document.getElementById('tools').append(...toolBtns);
const swatches = PALETTE.map((c) => {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.title = c;
  b.dataset.color = c;
  b.style.background = c;
  b.addEventListener('click', () => { style.color = c; if (style.tool === 'eraser') style.tool = 'pen'; render(); });
  return b;
});
document.getElementById('colors').append(...swatches);
const $ = (id) => document.getElementById(id);
$('color').addEventListener('input', () => { style.color = $('color').value; if (style.tool === 'eraser') style.tool = 'pen'; render(); });
$('size').addEventListener('input', () => { style.size = Number($('size').value) || 5; render(); });
$('fill').addEventListener('click', () => { style.fill = !style.fill; render(); });

function render() {
  for (const b of toolBtns) b.classList.toggle('on', b.dataset.tool === style.tool);
  for (const b of swatches) b.classList.toggle('on', b.dataset.color === style.color);
  $('color').value = style.color;
  $('size').value = style.size;
  $('fill').classList.toggle('on', style.fill);
  $('dot').style.setProperty('--c', style.color);
  $('dot').style.setProperty('--d', `${Math.max(3, Math.min(24, style.size + 2))}px`);
  document.body.classList.toggle('erasing', style.tool === 'eraser');
  document.body.classList.toggle('typing', style.tool === 'text');
}
render();

let pen = false;
window.overlay.onPen((on) => {
  if (!on && typeof penInput !== 'undefined') penInput.closeText(true);
  pen = on;
  document.body.classList.toggle('pen', on);
  $('bar').classList.toggle('hidden', !on);
});

// host user drawing
const penInput = new window.ZPen(canvas, ink, {
  prefix: 'h',
  enabled: () => pen,
  style: () => ({ tool: style.tool, color: style.color, w: 0.0008 * style.size, fill: style.fill }),
  norm: (e) => [e.clientX / window.innerWidth, e.clientY / window.innerHeight],
  send: (m) => window.overlay.stroke(m),
});

$('undo').addEventListener('click', () => penInput.undo());
$('done').addEventListener('click', () => window.overlay.penOff());
$('clear').addEventListener('click', () => { penInput.noteClear(); ink.clear(); window.overlay.clear(); });
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') return window.overlay.penOff();
  if (!pen || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { e.preventDefault(); penInput.redo(); return; }
  if (ctrl && e.code === 'KeyZ') { e.preventDefault(); penInput.undo(); return; }
  const t = !e.ctrlKey && !e.altKey && KEYS[e.key.toLowerCase()];
  if (t) { style.tool = t; render(); }
});
