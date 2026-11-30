import { $, el } from './ui.js';

// Wallpaper editor (⚙ → Оформление → «Изменить»), like choosing a picture in Telegram: the whole picture,
// GIF or video is shown, a frame on top marks the part that becomes the wallpaper. The frame moves with
// the mouse, its corners resize it, the wheel zooms. Nothing is re-encoded: only the frame is saved
// (fractions of the picture), so GIFs and videos keep moving and the full picture can always come back.

const MIN = 36; // smallest frame, px on screen

/**
 * @returns Promise<{x,y,w,h} | null>  null = cancelled
 */
export function openBgEditor({ url, kind, crop, aspect }) {
  const dlg = $('bgEditDialog');
  const stage = $('bgEditStage');
  return new Promise((resolve) => {
    let done = false;
    const media = kind === 'video'
      ? Object.assign(el('video', { class: 'be-media' }), { muted: true, loop: true, autoplay: true, playsInline: true, src: url })
      : el('img', { class: 'be-media', src: url, alt: '' });
    const frame = el('div', { class: 'be-frame' }, [
      el('i', { class: 'be-grid' }),
      ...['nw', 'ne', 'sw', 'se'].map((c) => el('span', { class: 'be-handle ' + c, 'data-h': c })),
    ]);
    stage.replaceChildren(media, frame);
    let locked = true;
    let r = null;     // where the picture is drawn in the stage: { x, y, w, h } px
    let f = null;     // the frame inside the picture: { x, y, w, h } px (relative to r)
    const ratio = () => aspect; // width / height of the frame when locked (the app window)

    function place() {
      frame.style.left = `${r.x + f.x}px`;
      frame.style.top = `${r.y + f.y}px`;
      frame.style.width = `${f.w}px`;
      frame.style.height = `${f.h}px`;
      const pct = Math.round((f.w * f.h) / (r.w * r.h) * 100);
      $('bgEditInfo').textContent = pct >= 99 ? 'Вся картинка' : `Видно ${pct} % картинки`;
    }
    // the largest frame of the window's shape in the middle (what «Заполнение» shows)
    function centered() {
      let w = r.w, h = w / ratio();
      if (h > r.h) { h = r.h; w = h * ratio(); }
      return { x: (r.w - w) / 2, y: (r.h - h) / 2, w, h };
    }
    function clamp() {
      f.w = Math.max(MIN, Math.min(f.w, r.w));
      f.h = Math.max(MIN, Math.min(f.h, r.h));
      f.x = Math.max(0, Math.min(f.x, r.w - f.w));
      f.y = Math.max(0, Math.min(f.y, r.h - f.h));
    }
    function layout(first) {
      const nw = media.naturalWidth || media.videoWidth;
      const nh = media.naturalHeight || media.videoHeight;
      if (!nw || !nh) return;
      const SW = stage.clientWidth, SH = stage.clientHeight;
      if (!SW || !SH) return; // the dialog is not laid out yet: the ResizeObserver calls again
      const PAD = 14; // room for the corner handles at the edges
      const s = Math.min((SW - 2 * PAD) / nw, (SH - 2 * PAD) / nh);
      const old = r;
      r = { w: nw * s, h: nh * s };
      r.x = (SW - r.w) / 2;
      r.y = (SH - r.h) / 2;
      Object.assign(media.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
      if (first) {
        const full = !crop || (crop.w >= 0.999 && crop.h >= 0.999);
        f = full ? centered() : { x: crop.x * r.w, y: crop.y * r.h, w: crop.w * r.w, h: crop.h * r.h };
        if (!full) locked = Math.abs(f.w / f.h - ratio()) < 0.02;
        syncLock();
      } else if (old && f) {
        const k = r.w / old.w;
        f = { x: f.x * k, y: f.y * k, w: f.w * k, h: f.h * k };
      }
      clamp();
      place();
    }
    media.addEventListener(kind === 'video' ? 'loadedmetadata' : 'load', () => layout(true), { once: true });
    const ro = new ResizeObserver(() => layout(!r));
    ro.observe(stage);

    // ---- move / resize with the mouse ----
    let drag = null;
    frame.addEventListener('pointerdown', (e) => {
      if (!r) return;
      e.preventDefault();
      frame.setPointerCapture(e.pointerId);
      drag = { h: e.target.dataset.h || null, sx: e.clientX, sy: e.clientY, f0: { ...f } };
      frame.classList.add('dragging');
    });
    frame.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      const o = drag.f0;
      if (!drag.h) {
        f = { ...o, x: o.x + dx, y: o.y + dy };
      } else {
        // the opposite corner stays where it is
        const west = drag.h.includes('w'), north = drag.h.includes('n');
        const ax = west ? o.x + o.w : o.x, ay = north ? o.y + o.h : o.y;
        let w = Math.max(MIN, west ? o.w - dx : o.w + dx);
        let h = Math.max(MIN, north ? o.h - dy : o.h + dy);
        w = Math.min(w, west ? ax : r.w - ax);
        h = Math.min(h, north ? ay : r.h - ay);
        if (locked) {
          if (w / h > ratio()) w = h * ratio(); else h = w / ratio();
        }
        f = { x: west ? ax - w : ax, y: north ? ay - h : ay, w, h };
      }
      clamp();
      place();
    });
    const endDrag = () => { drag = null; frame.classList.remove('dragging'); };
    frame.addEventListener('pointerup', endDrag);
    frame.addEventListener('pointercancel', endDrag);
    // wheel: zoom the frame around its centre (smaller frame = closer)
    stage.addEventListener('wheel', (e) => {
      if (!r) return;
      e.preventDefault();
      const k = e.deltaY > 0 ? 1.08 : 1 / 1.08;
      const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
      let w = f.w * k, h = f.h * k;
      if (w > r.w) { h *= r.w / w; w = r.w; }
      if (h > r.h) { w *= r.h / h; h = r.h; }
      if (w < MIN || h < MIN) return;
      f = { x: cx - w / 2, y: cy - h / 2, w, h };
      clamp();
      place();
    }, { passive: false });

    // ---- shape: like the window / free ----
    function syncLock() {
      for (const b of $('bgEditShape').querySelectorAll('m3e-button-segment')) b.checked = (b.value === 'window') === locked;
    }
    const onShape = () => setTimeout(() => {
      const v = [...$('bgEditShape').querySelectorAll('m3e-button-segment')].find((b) => b.checked);
      locked = !v || v.value === 'window';
      if (locked && r) {
        const cx = f.x + f.w / 2, cy = f.y + f.h / 2;
        let w = f.w, h = w / ratio();
        if (h > r.h) { h = r.h; w = h * ratio(); }
        if (w > r.w) { w = r.w; h = w / ratio(); }
        f = { x: cx - w / 2, y: cy - h / 2, w, h };
        clamp();
        place();
      }
    }, 0);
    $('bgEditShape').addEventListener('change', onShape);

    function finish(result) {
      if (done) return;
      done = true;
      ro.disconnect();
      $('bgEditShape').removeEventListener('change', onShape);
      for (const [id, fn] of handlers) $(id).removeEventListener('click', fn);
      dlg.removeEventListener('closed', onClosed);
      if (kind === 'video') { media.pause(); media.removeAttribute('src'); media.load(); }
      stage.replaceChildren();
      dlg.hide();
      resolve(result);
    }
    const handlers = [
      ['bgEditReset', () => { if (!r) return; locked = false; syncLock(); f = { x: 0, y: 0, w: r.w, h: r.h }; place(); }],
      ['bgEditCancel', () => finish(null)],
      ['bgEditDone', () => {
        if (!r) return finish(null);
        const n = (v) => Math.round(v * 10000) / 10000;
        const c = { x: n(f.x / r.w), y: n(f.y / r.h), w: n(f.w / r.w), h: n(f.h / r.h) };
        finish(c.w >= 0.998 && c.h >= 0.998 ? { x: 0, y: 0, w: 1, h: 1 } : c);
      }],
    ];
    for (const [id, fn] of handlers) $(id).addEventListener('click', fn);
    const onClosed = () => finish(null);
    dlg.addEventListener('closed', onClosed);
    dlg.show();
    if (kind !== 'video' && media.complete && media.naturalWidth) setTimeout(() => layout(true), 0);
  });
}
