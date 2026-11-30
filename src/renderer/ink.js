'use strict';
// Shared stroke renderer (plain script: used by the host overlay and bundled for the operator).
// A stroke: { tool, pts: [[x,y]...] in 0..1 of the shared monitor, color, w (fraction of min(W,H)), fill }
//   pen / marker: points are appended as the mouse moves;
//   line / arrow / rect / ellipse: pts = [start, end], replaced while dragging (m.replace).
// m.remove deletes a stroke (undo, eraser).
(function (root) {
  const TOOLS = ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'text'];
  const NL = String.fromCharCode(10);
  const FONT = '600 {px}px "Segoe UI", system-ui, sans-serif';
  /** text size from the stroke width: the size slider drives both */
  const fontPx = (w, W, H) => Math.max(10, w * Math.min(W, H) * 5);

  function Ink(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.strokes = new Map(); // sid -> stroke, in drawing order
  }
  Ink.TOOLS = TOOLS;

  Ink.prototype.resize = function (w, h) {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(h * dpr));
    this.redraw();
  };

  Ink.prototype.add = function (m) {
    if (m.remove) {
      if (this.strokes.delete(m.sid)) this.redraw();
      return;
    }
    let s = this.strokes.get(m.sid);
    const tool = TOOLS.includes(m.tool) ? m.tool : 'pen';
    if (!s) {
      if (this.strokes.size > 500) this.strokes.delete(this.strokes.keys().next().value);
      s = { tool, pts: [], color: m.color, w: m.w, fill: !!m.fill, text: typeof m.text === 'string' ? m.text : '' };
      this.strokes.set(m.sid, s);
    }
    if (m.replace || tool !== 'pen') {
      if (m.replace) s.pts = m.pts.slice(); else for (const p of m.pts) s.pts.push(p);
      this.redraw(); // shapes and translucent marker are drawn whole
      return;
    }
    const from = Math.max(0, s.pts.length - 1);
    for (const p of m.pts) s.pts.push(p);
    this.paint(s, from);
  };

  Ink.prototype.clear = function () {
    this.strokes.clear();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  };

  Ink.prototype.redraw = function () {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    for (const s of this.strokes.values()) this.paint(s, 0);
  };

  Ink.fontPx = fontPx;
  Ink.FONT = FONT;

  /** sid of the topmost stroke near (x, y) in 0..1, for the eraser */
  Ink.prototype.hit = function (x, y, onlyPrefix) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    const px = x * W;
    const py = y * H;
    const list = [...this.strokes.entries()].reverse();
    for (const [sid, s] of list) {
      if (onlyPrefix && !sid.startsWith(onlyPrefix)) continue;
      const tol = Math.max(10, s.w * Math.min(W, H) * 1.5);
      const P = s.pts.map(([a, b]) => [a * W, b * H]);
      if (s.tool === 'text') {
        if (!P.length) continue;
        const px0 = fontPx(s.w, W, H);
        const lines = s.text.split(NL);
        this.ctx.font = FONT.replace('{px}', px0.toFixed(1));
        const tw = Math.max(...lines.map((l) => this.ctx.measureText(l).width), px0);
        const th = lines.length * px0 * 1.25;
        if (px >= P[0][0] - 6 && px <= P[0][0] + tw + 6 && py >= P[0][1] - 6 && py <= P[0][1] + th + 6) return sid;
        continue;
      }
      if (s.tool === 'rect' || s.tool === 'ellipse') {
        if (P.length < 2) continue;
        const [x0, x1] = [Math.min(P[0][0], P[1][0]), Math.max(P[0][0], P[1][0])];
        const [y0, y1] = [Math.min(P[0][1], P[1][1]), Math.max(P[0][1], P[1][1])];
        if (px >= x0 - tol && px <= x1 + tol && py >= y0 - tol && py <= y1 + tol) return sid;
        continue;
      }
      for (let i = 0; i < P.length; i++) {
        const a = P[i];
        const b = P[i + 1] || a;
        if (distToSeg(px, py, a, b) <= tol) return sid;
      }
    }
    return null;
  };

  function distToSeg(px, py, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = dx * dx + dy * dy;
    let t = len ? ((px - a[0]) * dx + (py - a[1]) * dy) / len : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - (a[0] + t * dx), py - (a[1] + t * dy));
  }

  Ink.prototype.paint = function (s, from) {
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    const lw = Math.max(2, s.w * Math.min(W, H));
    const P = s.pts.map(([x, y]) => [x * W, y * H]);
    if (!P.length) return;
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';

    if (s.tool === 'text') {
      const px = fontPx(s.w, W, H);
      c.font = FONT.replace('{px}', px.toFixed(1));
      c.textBaseline = 'top';
      c.fillStyle = s.color;
      s.text.split(NL).forEach((line, i) => c.fillText(line, P[0][0], P[0][1] + i * px * 1.25));
      c.restore();
      return;
    }

    if (s.tool === 'marker') {
      c.globalAlpha = 0.38;
      c.strokeStyle = s.color;
      c.lineWidth = lw * 3;
      c.lineCap = 'square';
      path(c, P);
      if (P.length === 1) { c.fillStyle = s.color; c.fillRect(P[0][0] - lw * 1.5, P[0][1] - lw * 1.5, lw * 3, lw * 3); } else c.stroke();
      c.restore();
      return;
    }

    // one solid pass in the chosen colour (the old white halo made pen lines look like beads)
    const passes = [[s.color, lw]];
    if (s.tool === 'pen') {
      if (P.length === 1 && from === 0) {
        for (const [style, width] of passes) { c.fillStyle = style; c.beginPath(); c.arc(P[0][0], P[0][1], width / 2, 0, Math.PI * 2); c.fill(); }
        c.restore();
        return;
      }
      const seg = P.slice(Math.max(0, from));
      if (seg.length < 2) { c.restore(); return; }
      for (const [style, width] of passes) { c.strokeStyle = style; c.lineWidth = width; path(c, seg); c.stroke(); }
      c.restore();
      return;
    }

    if (P.length < 2) { c.restore(); return; }
    const [a, b] = [P[0], P[P.length - 1]];
    for (const [style, width] of passes) {
      c.strokeStyle = style;
      c.lineWidth = width;
      c.beginPath();
      if (s.tool === 'line' || s.tool === 'arrow') {
        c.moveTo(a[0], a[1]);
        c.lineTo(b[0], b[1]);
        if (s.tool === 'arrow') {
          const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
          const head = Math.max(12, lw * 4);
          for (const d of [-0.45, 0.45]) {
            c.moveTo(b[0], b[1]);
            c.lineTo(b[0] - head * Math.cos(ang + d), b[1] - head * Math.sin(ang + d));
          }
        }
      } else if (s.tool === 'rect') {
        c.rect(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]));
      } else if (s.tool === 'ellipse') {
        c.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
      }
      c.stroke();
    }
    if (s.fill && (s.tool === 'rect' || s.tool === 'ellipse')) {
      c.globalAlpha = 0.25;
      c.fillStyle = s.color;
      c.fill();
    }
    c.restore();
  };

  function path(c, P) {
    c.beginPath();
    c.moveTo(P[0][0], P[0][1]);
    for (let i = 1; i < P.length; i++) c.lineTo(P[i][0], P[i][1]);
  }

  /** Validates a stroke message from the other side (or from the overlay window). */
  Ink.clean = function (m, fallbackColor) {
    if (!m || typeof m !== 'object' || typeof m.sid !== 'string' || m.sid.length > 40) return null;
    if (m.remove === true) return { sid: m.sid, remove: true };
    if (!Array.isArray(m.pts) || m.pts.length > 400) return null;
    const pts = [];
    for (const p of m.pts) {
      if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return null;
      pts.push([Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))]);
    }
    return {
      sid: m.sid,
      tool: TOOLS.includes(m.tool) ? m.tool : 'pen',
      pts,
      color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : fallbackColor,
      w: Number.isFinite(m.w) ? Math.min(0.03, Math.max(0.001, m.w)) : 0.004,
      fill: m.fill === true,
      // text: plain characters only, control codes stripped (it is drawn on a canvas, never as HTML)
      text: typeof m.text === 'string' ? [...m.text].filter((ch) => { const c = ch.charCodeAt(0); return c === 10 || (c >= 32 && c !== 127); }).join('').slice(0, 1000) : '',
      replace: m.replace === true,
      end: m.end === true,
    };
  };

  root.ZInk = Ink;
})(typeof window !== 'undefined' ? window : globalThis);
