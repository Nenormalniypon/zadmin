import './ink.js';
import './pen.js';
import P from '../shared/protocol.js';
import { el, $ } from './ui.js';

// 12 colours that read well on any screen, plus any custom colour from the picker
const PALETTE = ['#ff3b6b', '#ff6d00', '#ffd600', '#00c853', '#00b8d4', '#2979ff', '#7c4dff', '#e040fb', '#ffffff', '#9e9e9e', '#212121', '#795548'];
const KEYS = { p: 'pen', m: 'marker', l: 'line', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text', f: 'bucket', e: 'eraser' };
const STORE = 'zadmin.drawStyle';

/**
 * Operator drawing layer over the remote video. Points are normalized to the
 * shared monitor (0..1), so they land in the same place on the host screen.
 */
export function createDrawLayer({ stageEl, videoEl, send, onClose = () => {}, onNotice = () => {} }) {
  const canvas = el('canvas', { class: 'draw-layer' });
  stageEl.append(canvas);
  const ink = new window.ZInk(canvas);
  let pen = false;

  let style = { tool: 'pen', color: PALETTE[0], size: 5, fill: false };
  try { style = { ...style, ...JSON.parse(localStorage.getItem(STORE) || '{}') }; } catch { /* defaults */ }
  if (!window.ZInk.TOOLS.includes(style.tool) && style.tool !== 'eraser') style.tool = 'pen';
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(style)); } catch { /* private */ } };
  const widthOf = (size) => 0.0008 * size; // slider 1..24 → 0.08%..1.9% of the screen

  function contentRect() {
    const r = videoEl.getBoundingClientRect();
    const vw = videoEl.videoWidth || r.width;
    const vh = videoEl.videoHeight || r.height;
    const k = Math.min(r.width / vw, r.height / vh);
    const w = vw * k;
    const h = vh * k;
    return { left: r.left + (r.width - w) / 2, top: r.top + (r.height - h) / 2, width: w, height: h };
  }

  function place() {
    const c = contentRect();
    const s = stageEl.getBoundingClientRect();
    if (!c.width || !c.height) return;
    Object.assign(canvas.style, {
      left: `${c.left - s.left + stageEl.scrollLeft}px`,
      top: `${c.top - s.top + stageEl.scrollTop}px`,
      width: `${c.width}px`,
      height: `${c.height}px`,
    });
    if (Math.abs(canvas.clientWidth - c.width) > 1 || canvas.width === 300) ink.resize(c.width, c.height);
  }
  const ac = new AbortController(); // toolbar buttons live across sessions: drop our listeners on destroy
  const sig = { signal: ac.signal };
  const ro = new ResizeObserver(() => requestAnimationFrame(place)); // next frame: no ResizeObserver loop warnings
  ro.observe(stageEl);
  videoEl.addEventListener('resize', place);
  window.addEventListener('resize', place, sig);
  document.addEventListener('fullscreenchange', () => setTimeout(place, 50), sig);
  setTimeout(place, 0);

  const penInput = new window.ZPen(canvas, ink, {
    prefix: 'o',
    enabled: () => pen,
    style: () => ({ tool: style.tool, color: style.color, w: widthOf(style.size), fill: style.fill }),
    norm: (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; },
    send: (m) => send({ type: P.DC_DRAW, ...m }),
    notice: (text) => onNotice(text),
  });

  // ---------- toolbar ----------
  const bar = $('drawBar');
  const tools = [...bar.querySelectorAll('[data-tool]')];
  $('dbColors').replaceChildren(...PALETTE.map((c) => {
    const b = el('button', { class: 'db-swatch', title: c, 'data-color': c });
    b.style.background = c;
    b.addEventListener('click', () => { style.color = c; $('dbColor').value = c; render(); }, sig);
    return b;
  }));
  const thumb = $('dbSize').querySelector('m3e-slider-thumb');
  function render() {
    for (const t of tools) {
      const on = t.dataset.tool === style.tool;
      t.classList.toggle('on', on);
      t.selected = on;
    }
    for (const b of $('dbColors').children) b.classList.toggle('on', b.dataset.color.toLowerCase() === style.color.toLowerCase());
    $('dbColor').value = style.color;
    $('dbFill').selected = !!style.fill;
    thumb.value = style.size;
    const dot = $('dbDot');
    dot.style.setProperty('--c', style.color);
    dot.style.setProperty('--d', `${Math.max(3, Math.min(24, style.size + 2))}px`);
    canvas.style.cursor = style.tool === 'eraser' ? 'cell' : style.tool === 'text' ? 'text' : style.tool === 'bucket' ? 'copy' : 'crosshair';
    save();
  }
  for (const t of tools) t.addEventListener('click', () => setTimeout(() => { style.tool = t.dataset.tool; render(); }, 0), sig);
  $('dbColor').addEventListener('input', () => { style.color = $('dbColor').value; if (style.tool === 'eraser') style.tool = 'pen'; render(); }, sig);
  $('dbSize').addEventListener('input', () => { style.size = Number(thumb.value) || 5; render(); }, sig);
  $('dbSize').addEventListener('change', () => setTimeout(() => { style.size = Number(thumb.value) || 5; render(); }, 0), sig);
  $('dbFill').addEventListener('click', () => setTimeout(() => { style.fill = !!$('dbFill').selected; render(); }, 0), sig);
  $('dbUndo').addEventListener('click', () => penInput.undo(), sig);
  $('dbRedo').addEventListener('click', () => penInput.redo(), sig);
  $('dbClose').addEventListener('click', () => onClose(), sig);
  render();

  const onKey = (e) => {
    if (!pen || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { e.preventDefault(); e.stopPropagation(); penInput.redo(); return; }
    if (ctrl && e.code === 'KeyZ') { e.preventDefault(); e.stopPropagation(); penInput.undo(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    const tool = !e.ctrlKey && !e.altKey && KEYS[e.key.toLowerCase()];
    if (tool) { e.preventDefault(); e.stopPropagation(); style.tool = tool; render(); }
  };
  window.addEventListener('keydown', onKey, { capture: true, signal: ac.signal });

  return {
    setPen(on) {
      if (!on) penInput.closeText(true); // a half-typed text is placed, not lost
      pen = !!on;
      canvas.classList.toggle('pen', pen);
      bar.classList.toggle('hidden', !pen);
      place();
    },
    get pen() { return pen; },
    receive(m) {
      // strokes from the other side: accept only sane shapes
      const s = window.ZInk.clean(m, '#2ea8ff');
      if (!s) return;
      place();
      ink.add({ ...s, sid: 'r' + s.sid });
    },
    clear() { penInput.noteClear(); ink.clear(); }, // Ctrl+Z brings our drawings back
    destroy() { ro.disconnect(); canvas.remove(); bar.classList.add('hidden'); ac.abort(); },
  };
}
