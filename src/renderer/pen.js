'use strict';
// Mouse → strokes for one side (plain script, shared by the operator layer and the host overlay).
// opts: { prefix: 'o' | 'h', style(): { tool, color, w, fill }, enabled(): bool, send(m), norm(e) -> [x, y] }
// Tools: everything ZInk draws, plus 'eraser' (removes one of OUR strokes under the mouse).
(function (root) {
  function Pen(canvas, ink, opts) {
    this.ink = ink;
    this.opts = opts;
    this.canvas = canvas;
    this.textBox = null;
    this.mine = []; // our stroke ids, for undo
    let cur = null;
    let buf = [];
    let raf = 0;
    let start = null;
    let last = null;
    const newId = () => opts.prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

    const emit = (m) => { ink.add(m); opts.send(m); };
    const flush = (end) => {
      raf = 0;
      if (!cur) return;
      const st = cur.style;
      if (st.tool === 'pen' || st.tool === 'marker') {
        if (!buf.length && !end) return;
        emit({ sid: cur.sid, tool: st.tool, pts: buf.splice(0), color: st.color, w: st.w, end: !!end });
      } else {
        emit({ sid: cur.sid, tool: st.tool, pts: [start, last], color: st.color, w: st.w, fill: !!st.fill, replace: true, end: !!end });
      }
    };

    canvas.addEventListener('pointerdown', (e) => {
      if (!opts.enabled() || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const style = opts.style();
      const p = opts.norm(e);
      if (style.tool === 'text') { this.openText(p, style); return; }
      if (this.textBox) this.closeText(true);
      if (style.tool === 'eraser') {
        const sid = ink.hit(p[0], p[1], opts.prefix);
        if (sid) this.remove(sid);
        cur = { erasing: true, style };
        canvas.setPointerCapture(e.pointerId);
        return;
      }
      cur = { sid: newId(), style };
      this.mine.push(cur.sid);
      if (this.mine.length > 200) this.mine.shift();
      start = p;
      last = p;
      buf.push(p);
      canvas.setPointerCapture(e.pointerId);
      flush(false);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!cur || !opts.enabled()) return;
      const p = opts.norm(e);
      if (cur.erasing) { const sid = ink.hit(p[0], p[1], opts.prefix); if (sid) this.remove(sid); return; }
      // Shift: straight lines at 45° steps, squares and circles
      if (e.shiftKey && start && cur.style.tool !== 'pen' && cur.style.tool !== 'marker') {
        const dx = p[0] - start[0];
        const dy = p[1] - start[1];
        if (cur.style.tool === 'rect' || cur.style.tool === 'ellipse') {
          const d = Math.max(Math.abs(dx), Math.abs(dy));
          p[0] = start[0] + Math.sign(dx || 1) * d;
          p[1] = start[1] + Math.sign(dy || 1) * d;
        } else {
          const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
          const len = Math.hypot(dx, dy);
          p[0] = start[0] + Math.cos(ang) * len;
          p[1] = start[1] + Math.sin(ang) * len;
        }
      }
      last = p;
      buf.push(p);
      if (!raf) raf = requestAnimationFrame(() => flush(false));
    });
    const up = () => {
      if (!cur) return;
      if (!cur.erasing) flush(true);
      cur = null;
      buf = [];
      start = null;
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /**
   * Text tool: a text box right where the user clicked. Enter places the text, Shift+Enter starts a
   * new line, Esc cancels, clicking elsewhere also places it. The size slider sets the font size.
   */
  Pen.prototype.openText = function (p, style) {
    if (this.textBox) this.closeText(true);
    const canvas = this.canvas;
    const host = canvas.parentElement;
    const cr = canvas.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    const px = root.ZInk.fontPx(style.w, canvas.clientWidth, canvas.clientHeight);
    const ta = document.createElement('textarea');
    ta.className = 'zink-text';
    ta.rows = 1;
    ta.spellcheck = false;
    ta.placeholder = 'Текст';
    Object.assign(ta.style, {
      position: 'absolute', zIndex: '7', margin: '0', padding: '0 2px', resize: 'none', overflow: 'hidden',
      left: `${cr.left - hr.left + host.scrollLeft + p[0] * cr.width - 2}px`,
      top: `${cr.top - hr.top + host.scrollTop + p[1] * cr.height}px`,
      font: root.ZInk.FONT.replace('{px}', px.toFixed(1)), lineHeight: '1.25',
      color: style.color, background: 'rgba(0, 0, 0, .25)', caretColor: style.color,
      border: '0', outline: `2px dashed ${style.color}`, outlineOffset: '2px', borderRadius: '4px',
      fieldSizing: 'content', minWidth: '3ch', whiteSpace: 'pre',
    });
    const stop = (e) => e.stopPropagation(); // typing here must never reach the remote PC
    ta.addEventListener('keyup', stop);
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.closeText(true); }
      if (e.key === 'Escape') { e.preventDefault(); this.closeText(false); }
    });
    ta.addEventListener('blur', () => { if (this.textBox && this.textBox.ta === ta) this.closeText(true); });
    host.append(ta);
    this.textBox = { ta, p, style };
    setTimeout(() => ta.focus(), 0);
  };

  Pen.prototype.closeText = function (keep) {
    const box = this.textBox;
    if (!box) return;
    this.textBox = null;
    const text = box.ta.value.replace(/\s+$/, '').slice(0, 1000);
    box.ta.remove();
    if (!keep || !text.trim()) return;
    const sid = this.opts.prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const m = { sid, tool: 'text', pts: [box.p], text, color: box.style.color, w: box.style.w, end: true };
    this.mine.push(sid);
    this.ink.add(m);
    this.opts.send(m);
  };

  Pen.prototype.remove = function (sid) {
    const m = { sid, remove: true };
    this.ink.add(m);
    this.opts.send(m);
    this.mine = this.mine.filter((x) => x !== sid);
  };

  /** Ctrl+Z: removes our last stroke that is still on screen */
  Pen.prototype.undo = function () {
    while (this.mine.length) {
      const sid = this.mine.pop();
      if (this.ink.strokes.has(sid)) { this.remove(sid); return true; }
    }
    return false;
  };

  root.ZPen = Pen;
})(typeof window !== 'undefined' ? window : globalThis);
