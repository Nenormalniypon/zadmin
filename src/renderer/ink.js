'use strict';
// Shared stroke renderer (plain script: used by the host overlay and bundled for the operator).
// A stroke: { tool, pts: [[x,y]...] in 0..1 of the shared monitor, color, w (fraction of min(W,H)), fill }
//   pen / marker: points are appended as the mouse moves;
//   line / arrow / rect / ellipse: pts = [start, end], replaced while dragging (m.replace).
//   bucket: pts = [seed], fills like Paint the closed area around the seed (made by the strokes drawn
//   before it), solid colour. An area open to the screen edge isn't filled (it would cover the screen).
//   On an area that is painted already it changes the colour of that area.
// m.remove deletes a stroke (undo, eraser).
(function (root) {
  const TOOLS = ['pen', 'marker', 'line', 'arrow', 'rect', 'ellipse', 'text', 'bucket'];
  const NL = String.fromCharCode(10);
  const FONT = '600 {px}px "Segoe UI", system-ui, sans-serif';
  /** text size from the stroke width: the size slider drives both */
  const fontPx = (w, W, H) => Math.max(10, w * Math.min(W, H) * 5);

  function Ink(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.strokes = new Map(); // sid -> stroke, in drawing order
    // filled areas of removed fills: Ctrl+Z brings a fill back with the same sid even when its
    // outline is gone by then (Paint keeps a fill too)
    this.gone = new Map();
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
      this.keep(m.sid);
      if (this.strokes.delete(m.sid)) this.redraw();
      return;
    }
    let s = this.strokes.get(m.sid);
    const tool = TOOLS.includes(m.tool) ? m.tool : 'pen';
    if (!s) {
      if (this.strokes.size > 500) this.strokes.delete(this.strokes.keys().next().value);
      s = { tool, pts: [], color: m.color, w: m.w, fill: !!m.fill, text: typeof m.text === 'string' ? m.text : '' };
      if (tool === 'bucket' && this.gone.has(m.sid)) s.cache = this.gone.get(m.sid);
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

  Ink.prototype.keep = function (sid) {
    const s = this.strokes.get(sid);
    if (!s || s.tool !== 'bucket' || !s.cache || !s.cache.img) return;
    this.gone.set(sid, s.cache);
    if (this.gone.size > 60) this.gone.delete(this.gone.keys().next().value);
  };

  Ink.prototype.clear = function () {
    for (const sid of this.strokes.keys()) this.keep(sid);
    this.strokes.clear();
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  };

  Ink.prototype.redraw = function () {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    // a fill depends on what lies under it: a short fingerprint of the strokes before it decides
    // whether its cached area is still right
    let sig = 5381;
    for (const [sid, s] of this.strokes) {
      if (s.tool === 'bucket') this.paintBucket(s, sig);
      else this.paint(s, 0);
      for (let i = 0; i < sid.length; i++) sig = ((sig * 33) ^ sid.charCodeAt(i)) | 0;
      sig = ((sig * 33) ^ s.pts.length ^ (s.text.length << 12)) | 0;
    }
  };

  /**
   * Paint's bucket: flood fill of the area around the seed, bounded by the strokes drawn so far.
   * Like in Paint the filled area stays once it is made: erasing the outline later doesn't undo it,
   * a resized window just scales it. An area that was open is tried again when the strokes change.
   */
  Ink.prototype.paintBucket = function (s, sig) {
    const W = this.canvas.width;
    const H = this.canvas.height;
    if (!s.cache || (!s.cache.img && s.cache.sig !== sig)) s.cache = { sig, ...floodFill(this.ctx, W, H, s) };
    if (s.cache.img) this.ctx.drawImage(s.cache.img, 0, 0, W, H);
  };
  /** false: the area under the bucket is open to the screen edge, nothing was filled */
  Ink.prototype.filled = function (sid) {
    const s = this.strokes.get(sid);
    return !!(s && s.cache && s.cache.img);
  };

  /** the area under the bucket has this very colour already */
  Ink.prototype.sameColor = function (sid) {
    const s = this.strokes.get(sid);
    return !!(s && s.cache && s.cache.same);
  };

  function floodFill(ctx, W, H, s) {
    if (!s.pts.length || W < 2 || H < 2) return { img: null };
    const sx = Math.min(W - 1, Math.max(0, Math.floor(s.pts[0][0] * W)));
    const sy = Math.min(H - 1, Math.max(0, Math.floor(s.pts[0][1] * H)));
    const px = ctx.getImageData(0, 0, W, H).data;
    const wall = new Uint8Array(W * H);
    for (let i = 0, j = 3; i < wall.length; i++, j += 4) wall[i] = px[j] > 60 ? 1 : 0;
    const seed = sy * W + sx;
    // the seed is on paint: the area is everything of that colour around it
    const paint = wall[seed] === 1;
    const dist = (i) => {
      const a = i * 4;
      const b = seed * 4;
      return Math.max(Math.abs(px[a] - px[b]), Math.abs(px[a + 1] - px[b + 1]), Math.abs(px[a + 2] - px[b + 2]), Math.abs(px[a + 3] - px[b + 3]));
    };
    const [, cr, cg, cb] = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(s.color) || [0, 'ff', '3b', '6b'];
    const r = parseInt(cr, 16), g = parseInt(cg, 16), b = parseInt(cb, 16);
    if (paint) {
      for (let i = 0; i < wall.length; i++) wall[i] = px[i * 4 + 3] > 60 && dist(i) <= 24 ? 0 : 1;
      // a thin line is not an area: on the other computer, at another size, the click could land beside it
      const n = Math.max(2, Math.round(Math.min(W, H) * 0.003));
      for (let y = sy - n; y <= sy + n; y++) {
        for (let x = sx - n; x <= sx + n; x++) if (x < 0 || y < 0 || x >= W || y >= H || wall[y * W + x]) return { img: null };
      }
      const k = seed * 4;
      if (px[k] === r && px[k + 1] === g && px[k + 2] === b && px[k + 3] === 255) return { img: null, same: true };
    }
    const mask = new Uint8Array(W * H);
    const stack = [sx, sy];
    let open = false;
    while (stack.length) {
      const y = stack.pop();
      let x = stack.pop();
      let i = y * W + x;
      while (x > 0 && !wall[i - 1] && !mask[i - 1]) { x--; i--; }
      let up = false;
      let down = false;
      for (; x < W && !wall[i] && !mask[i]; x++, i++) {
        mask[i] = 1;
        if (!paint && (x === 0 || x === W - 1 || y === 0 || y === H - 1)) open = true;
        if (y > 0) { const u = !wall[i - W] && !mask[i - W]; if (u && !up) stack.push(x, y - 1); up = u; }
        if (y < H - 1) { const d = !wall[i + W] && !mask[i + W]; if (d && !down) stack.push(x, y + 1); down = d; }
      }
      if (open) break;
    }
    if (open) return { img: null };
    // one pixel wider, under the soft edge of the lines, so no light seam stays between line and fill
    const out = new ImageData(W, H);
    const d = out.data;
    // new colour over old: only into half-blended edge pixels, those closer to the old colour than the
    // pixel behind them. A clean edge stays, so repainting many times doesn't eat the outline.
    const soft = (i, step) => mask[i - step] && px[(i + step) * 4 + 3] > 200 && dist(i) < dist(i + step) * 0.8;
    const edge = (i, x, y) => (paint
      ? x > 0 && x < W - 1 && y > 0 && y < H - 1 && (soft(i, 1) || soft(i, -1) || soft(i, W) || soft(i, -W))
      : (x > 0 && mask[i - 1]) || (x < W - 1 && mask[i + 1]) || (y > 0 && mask[i - W]) || (y < H - 1 && mask[i + W]));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        if (!mask[i] && !edge(i, x, y)) continue;
        const k = i * 4;
        d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255;
      }
    }
    const img = document.createElement('canvas');
    img.width = W;
    img.height = H;
    img.getContext('2d').putImageData(out, 0, 0);
    return { img, mask, mw: W, mh: H };
  }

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
      if (s.tool === 'bucket') {
        const c = s.cache;
        if (!c || !c.mask) continue;
        const ix = Math.floor(x * c.mw);
        const iy = Math.floor(y * c.mh);
        if (ix >= 0 && iy >= 0 && ix < c.mw && iy < c.mh && c.mask[iy * c.mw + ix]) return sid;
        continue;
      }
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
    if (!Array.isArray(m.pts) || m.pts.length > 400 || (m.tool === 'bucket' && m.pts.length !== 1)) return null;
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
