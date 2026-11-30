import { getColorFromImage } from '@m3e/web/theme';
import { $, el, icon, onSegChange } from './ui.js';
import { openBgEditor } from './bgEditor.js';

const PRESETS = ['#6750A4', '#0061A4', '#006A6A', '#3A6A00', '#8B5000', '#B3261E', '#984061', '#5C5F62'];

/**
 * Monet-style theming: the seed color comes from the desktop wallpaper
 * (Material color extraction), the Windows accent color, a preset or a
 * custom color; m3e-theme builds the full M3 palette from it.
 */
export async function initTheme() {
  const themeEl = $('theme');
  const z = window.zadmin.app;
  let t = { scheme: 'auto', variant: 'tonal-spot', contrast: 'standard', source: 'wallpaper', color: '#6750A4', bg: 'none', bgDim: 35, bgBlur: 0, bgFit: 'fill', layout: 'normal', ...((await z.themeGet()) || {}) };
  let wallpaperColor = null;
  let accentColor = null;
  // own wallpaper (⚙ → Оформление → Свои обои): { url (file:), kind: 'image' | 'video' } from the main process.
  // Chromium shows it, so animated GIF/WebP/AVIF move and MP4/WebM play.
  let bg = await z.bgGet().catch(() => null);
  let bgUrl = bg && bg.url;
  let bgColor = null;
  let bgPoster = null; // a still frame of a video wallpaper (thumbnail + colour)
  if (t.style !== 'xp') t.style = 'm3'; // test version: Material 3 Expressive or Windows XP
  let lastNonImageSource = t.source === 'image' ? 'wallpaper' : t.source;

  /** a still of the video wallpaper as a data: URL (first frame after ~1 s) */
  async function videoPoster(url) {
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = url;
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('видео не открылось')); });
    try { v.currentTime = Math.min(1, (v.duration || 0) / 3); await new Promise((r) => { v.onseeked = r; setTimeout(r, 1500); }); } catch { /* first frame then */ }
    const k = Math.min(1, 480 / (v.videoWidth || 480));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round((v.videoWidth || 480) * k));
    c.height = Math.max(1, Math.round((v.videoHeight || 270) * k));
    c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
    v.removeAttribute('src');
    v.load();
    return c.toDataURL('image/jpeg', 0.85);
  }

  async function loadBgColor() {
    if (bgColor || !bgUrl) return bgColor;
    const img = new Image();
    if (bg.kind === 'video') img.src = bgPoster = bgPoster || (await videoPoster(bgUrl));
    else img.src = bgUrl;
    await img.decode();
    // colours from the part that is actually shown
    const c = cropOf();
    let src = img;
    if (c.w < 0.999 || c.h < 0.999) {
      const cv = document.createElement('canvas');
      const sw = Math.max(1, c.w * img.naturalWidth), sh = Math.max(1, c.h * img.naturalHeight);
      const k = Math.min(1, 400 / sw);
      cv.width = Math.max(1, Math.round(sw * k));
      cv.height = Math.max(1, Math.round(sh * k));
      cv.getContext('2d').drawImage(img, c.x * img.naturalWidth, c.y * img.naturalHeight, sw, sh, 0, 0, cv.width, cv.height);
      src = new Image();
      src.src = cv.toDataURL('image/png');
      await src.decode();
    }
    bgColor = await getColorFromImage(src);
    return bgColor;
  }

  // a video wallpaper plays only while it can be seen: not in a session, not with the window hidden
  function bgVideo() { return $('appBg').querySelector('video'); }
  function syncVideoPlayback() {
    const v = bgVideo();
    if (!v) return;
    const show = !document.hidden && !document.body.classList.contains('in-session');
    if (show && v.paused) v.play().catch(() => {});
    if (!show && !v.paused) v.pause();
  }
  document.addEventListener('visibilitychange', syncVideoPlayback);
  new MutationObserver(syncVideoPlayback).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  async function loadWallpaperColor() {
    if (wallpaperColor) return wallpaperColor;
    const url = await z.wallpaper();
    if (!url) return null;
    const img = $('wallpaperProbe');
    img.src = url;
    await img.decode();
    wallpaperColor = await getColorFromImage(img);
    return wallpaperColor;
  }

  async function resolveColor() {
    if (t.source === 'wallpaper') return (await loadWallpaperColor().catch(() => null)) || t.color;
    if (t.source === 'accent') return (accentColor = accentColor || (await z.accent())) || t.color;
    if (t.source === 'image') return (await loadBgColor().catch(() => null)) || t.color;
    return t.color;
  }

  // The wallpaper: #appBg > .bg-box (placed by layoutBg for the fit mode) > the picture or video, moved so
  // that only the chosen part (t.bgCrop, fractions) fills the box. «Замостить» uses a CSS background instead.
  const fullCrop = { x: 0, y: 0, w: 1, h: 1 };
  const cropOf = () => {
    const c = t.bgCrop;
    return c && c.w > 0 && c.h > 0 ? c : fullCrop;
  };
  function layoutBg() {
    const bgEl = $('appBg');
    const box = bgEl.querySelector('.bg-box');
    const m = box && box.firstElementChild;
    if (!m) return;
    const nw = m.naturalWidth || m.videoWidth, nh = m.naturalHeight || m.videoHeight;
    if (!nw || !nh) return; // not loaded yet: called again on load
    const c = cropOf();
    const RW = c.w * nw, RH = c.h * nh;
    const W = bgEl.clientWidth, H = bgEl.clientHeight;
    const fit = t.bgFit || 'fill';
    let bw, bh;
    if (fit === 'stretch') { bw = W; bh = H; } else {
      const s = fit === 'fit' ? Math.min(W / RW, H / RH) : fit === 'center' ? 1 : Math.max(W / RW, H / RH);
      bw = RW * s; bh = RH * s;
    }
    Object.assign(box.style, { left: `${(W - bw) / 2}px`, top: `${(H - bh) / 2}px`, width: `${bw}px`, height: `${bh}px` });
    Object.assign(m.style, { width: `${100 / c.w}%`, height: `${100 / c.h}%`, left: `${(-c.x / c.w) * 100}%`, top: `${(-c.y / c.h) * 100}%` });
  }
  new ResizeObserver(() => layoutBg()).observe($('appBg'));

  function applyLook() {
    const on = t.bg === 'image' && !!bgUrl;
    document.body.classList.toggle('has-bg', on);
    const bgEl = $('appBg');
    const video = on && bg.kind === 'video';
    const tile = on && !video && t.bgFit === 'tile';
    bgEl.dataset.fit = t.bgFit || 'fill';
    bgEl.style.backgroundImage = tile ? `url("${bgUrl}")` : '';
    // the shown picture / video element (re-created only when the file or its kind changes)
    let box = bgEl.querySelector('.bg-box');
    const want = on && !tile ? (video ? 'VIDEO' : 'IMG') : null;
    const cur = box && box.firstElementChild;
    if (cur && (cur.tagName !== want || cur.getAttribute('src') !== bgUrl)) {
      if (cur.tagName === 'VIDEO') { cur.pause(); cur.removeAttribute('src'); cur.load(); }
      box.remove();
      box = null;
    }
    if (want && !box) {
      const m = video
        ? Object.assign(el('video', { class: 'bg-media' }), { muted: true, loop: true, autoplay: true, playsInline: true, disablePictureInPicture: true })
        : el('img', { class: 'bg-media', alt: '', decoding: 'async' });
      m.addEventListener(video ? 'loadedmetadata' : 'load', layoutBg);
      m.src = bgUrl;
      box = el('div', { class: 'bg-box' }, [m]);
      bgEl.append(box);
    }
    layoutBg();
    syncVideoPlayback();
    bgEl.style.setProperty('--bg-dim', String((Number(t.bgDim) || 0) / 100));
    bgEl.style.setProperty('--bg-blur', `${Number(t.bgBlur) || 0}px`);
  }

  // Windows XP style: only a light (Luna blue) and a dark (black) theme, fixed XP colours
  const isXp = () => t.style === 'xp';
  const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;
  const schemeNow = () => (isXp() ? (t.scheme === 'dark' || (t.scheme === 'auto' && systemDark()) ? 'dark' : 'light') : t.scheme);

  async function apply() {
    applyLook();
    // main screen: normal or compact (homeCompact.js listens)
    window.dispatchEvent(new CustomEvent('zadmin:layout', { detail: t.layout === 'compact' ? 'compact' : 'normal' }));
    const xp = isXp();
    const scheme = schemeNow();
    const dark = scheme === 'dark' || (scheme === 'auto' && systemDark());
    const html = document.documentElement;
    html.classList.toggle('style-xp', xp);
    html.classList.toggle('xp-dark', xp && dark);
    themeEl.scheme = scheme;
    // "Монохром" swatch: grey palette regardless of the chosen palette style
    themeEl.variant = xp ? 'fidelity' : t.source === 'mono' ? 'monochrome' : t.variant;
    themeEl.contrast = xp ? 'standard' : t.contrast;
    themeEl.color = xp ? (dark ? '#3d6fb5' : '#0054e3') : await resolveColor();
    z.themeResolved({ scheme, variant: themeEl.variant, contrast: themeEl.contrast, color: themeEl.color, dark, style: t.style }).catch(() => {});
    document.documentElement.style.colorScheme = scheme === 'auto' ? 'light dark' : scheme;
    window.dispatchEvent(new Event('zadmin:theme'));
  }

  const save = () => z.themeSet({ ...t });

  function renderSwatches() {
    const wrap = $('thSwatches');
    const sw = (key, color, label, iconName, onClick) => {
      const b = el('button', { class: 'swatch' + (key ? ' selected' : ''), title: label, style: `background:${color}` }, iconName ? [icon(iconName)] : []);
      b.addEventListener('click', onClick);
      return b;
    };
    const items = [
      sw(t.source === 'wallpaper', wallpaperColor || '#777', 'Цвет из обоев (Monet)', 'wallpaper', () => pick({ source: 'wallpaper' })),
      sw(t.source === 'accent', accentColor || '#888', 'Акцентный цвет Windows', 'window', () => pick({ source: 'accent' })),
      ...(bgUrl ? [sw(t.source === 'image', bgColor || '#777', 'Цвет из своих обоев', 'image', () => pick({ source: 'image' }))] : []),
      ...PRESETS.map((c) => sw(t.source === 'preset' && t.color.toLowerCase() === c.toLowerCase(), c, c, null, () => pick({ source: 'preset', color: c }))),
      sw(t.source === 'mono', 'linear-gradient(135deg, #f2f2f2 0 50%, #1c1c1c 50% 100%)', 'Монохром', 'contrast', () => pick({ source: 'mono' })),
    ];
    const custom = el('input', { type: 'color', value: t.source === 'custom' ? t.color : '#6750a4', title: 'Свой цвет' });
    const customSw = el('label', { class: 'swatch' + (t.source === 'custom' ? ' selected' : ''), title: 'Свой цвет', style: `background:conic-gradient(red, yellow, lime, cyan, blue, magenta, red)` }, [icon('colorize'), custom]);
    // While the picker is open, apply the colour live WITHOUT re-rendering the swatches: re-rendering
    // removed this very <input>, and Windows closed the picker right after the first click.
    let live = 0;
    custom.addEventListener('input', () => {
      t = { ...t, source: 'custom', color: custom.value };
      lastNonImageSource = 'custom';
      for (const b of wrap.children) b.classList.toggle('selected', b === customSw);
      cancelAnimationFrame(live);
      live = requestAnimationFrame(() => apply());
    });
    custom.addEventListener('change', () => pick({ source: 'custom', color: custom.value })); // picker closed: save
    wrap.replaceChildren(...items, customSw);
  }

  async function pick(patch) {
    t = { ...t, ...patch };
    if (t.source !== 'image') lastNonImageSource = t.source;
    await apply();
    renderLook();
    save();
  }

  // ---------- ⚙ → Оформление ----------
  const thumb = (id) => $(id).querySelector('m3e-slider-thumb');
  function renderLook() {
    const thumbUrl = bg && bg.kind === 'video' ? bgPoster : bgUrl;
    const th = $('bgThumb');
    th.style.backgroundImage = thumbUrl ? `url("${thumbUrl}")` : '';
    // the thumbnail shows the chosen part
    const c = cropOf();
    th.style.backgroundSize = c.w < 0.999 || c.h < 0.999 ? `${100 / c.w}% ${100 / c.h}%` : '';
    th.style.backgroundPosition = c.w < 0.999 || c.h < 0.999 ? `${c.w < 1 ? (c.x / (1 - c.w)) * 100 : 0}% ${c.h < 1 ? (c.y / (1 - c.h)) * 100 : 0}%` : '';
    th.classList.toggle('empty', !bgUrl);
    th.classList.toggle('is-video', !!(bg && bg.kind === 'video'));
    $('btnBgClear').disabled = !bgUrl;
    $('btnBgEdit').disabled = !bgUrl;
    $('btnBgEdit').title = t.bgFit === 'tile' ? 'Выбрать часть: в режиме «Замостить» не используется' : 'Выбрать часть картинки или видео, как в Telegram';
    $('thBgFit').disabled = !bgUrl || t.bg !== 'image';
    $('thBgFit').value = t.bgFit || 'fill';
    // tiling makes no sense for a video
    const tile = $('thBgFit').querySelector('m3e-option[value="tile"]');
    if (tile) tile.disabled = !!(bg && bg.kind === 'video');
    $('thBgColors').checked = t.source === 'image';
    $('thBgColors').disabled = !bgUrl;
    for (const id of ['thBgDim', 'thBgBlur']) $(id).disabled = !bgUrl || t.bg !== 'image';
    thumb('thBgDim').value = t.bgDim;
    thumb('thBgBlur').value = t.bgBlur;
    $('thBgDimText').textContent = `${t.bgDim} %`;
    $('thBgBlurText').textContent = `${t.bgBlur} px`;
    // style cards; in XP there is no "Авто" and no Monet colours
    for (const c of $('thStyle').querySelectorAll('.style-card')) c.classList.toggle('selected', c.dataset.style === t.style);
    const sch = schemeNow();
    $('thLayout').querySelectorAll('m3e-button-segment').forEach((x) => { x.checked = x.value === (t.layout === 'compact' ? 'compact' : 'normal'); });
    $('thScheme').querySelectorAll('m3e-button-segment').forEach((x) => {
      x.checked = x.value === sch;
      if (x.value === 'auto') x.classList.toggle('hidden', isXp());
    });
    $('thContrast').querySelectorAll('m3e-button-segment').forEach((x) => { x.checked = x.value === t.contrast; });
    $('thVariant').value = t.variant;
    renderSwatches();
  }
  $('btnBgPick').addEventListener('click', async () => {
    let url;
    try { url = await z.bgPick(); } catch (err) { window.dispatchEvent(new CustomEvent('zadmin:toast', { detail: String(err.message).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })); return; }
    if (!url) return;
    bg = url;
    bgUrl = url.url;
    bgColor = null;
    bgPoster = null;
    if (bg.kind === 'video') { try { bgPoster = await videoPoster(bgUrl); } catch { window.dispatchEvent(new CustomEvent('zadmin:toast', { detail: 'Это видео не воспроизводится, попробуйте MP4 (H.264) или WebM' })); } }
    if (bg.kind === 'video' && t.bgFit === 'tile') t.bgFit = 'fill';
    // a new wallpaper: show it whole, and take the colours from it right away (the switch turns it off)
    await pick({ bg: 'image', source: 'image', bgCrop: { ...fullCrop } });
  });
  // «Изменить»: choose the part of the picture / GIF / video that is shown
  $('btnBgEdit').addEventListener('click', async () => {
    if (!bgUrl) return;
    const c = await openBgEditor({ url: bgUrl, kind: bg.kind, crop: cropOf(), aspect: window.innerWidth / Math.max(1, window.innerHeight) });
    if (!c) return;
    bgColor = null;
    await pick({ bgCrop: c, bgFit: t.bgFit === 'tile' ? 'fill' : t.bgFit, bg: 'image' });
  });
  $('btnBgClear').addEventListener('click', async () => {
    await z.bgClear();
    bg = null;
    bgUrl = null;
    bgColor = null;
    bgPoster = null;
    await pick({ bg: 'none', source: t.source === 'image' ? lastNonImageSource : t.source });
  });
  $('thBgColors').addEventListener('change', () => setTimeout(() => pick({ source: $('thBgColors').checked ? 'image' : lastNonImageSource }), 0));
  $('thBgFit').addEventListener('change', () => { const v = $('thBgFit').value; if (v && v !== t.bgFit) pick({ bgFit: v }); });
  for (const [id, key] of [['thBgDim', 'bgDim'], ['thBgBlur', 'bgBlur']]) {
    const live = () => {
      t[key] = Number(thumb(id).value) || 0;
      applyLook();
      $(`${id}Text`).textContent = key === 'bgDim' ? `${t[key]} %` : `${t[key]} px`;
    };
    $(id).addEventListener('input', live);
    $(id).addEventListener('change', () => setTimeout(() => { live(); save(); }, 0));
  }

  // the palette button in the header opens ⚙ right on this section
  $('btnTheme').addEventListener('click', () => window.dispatchEvent(new CustomEvent('zadmin:open-settings', { detail: 'look' })));
  window.addEventListener('zadmin:settings-section', async (e) => {
    if (e.detail !== 'look') return;
    await Promise.all([loadWallpaperColor().catch(() => null), z.accent().then((c) => { accentColor = c; }).catch(() => {}), loadBgColor().catch(() => null)]);
    renderLook();
  });
  onSegChange($('thScheme'), (v) => { if (v && v !== t.scheme) pick({ scheme: v }); });
  onSegChange($('thLayout'), (v) => { if (v && v !== t.layout) pick({ layout: v }); });
  for (const c of $('thStyle').querySelectorAll('.style-card')) {
    c.addEventListener('click', () => {
      const style = c.dataset.style;
      if (style === t.style) return;
      // XP has no "Авто": keep what is on screen now
      const patch = { style };
      if (style === 'xp' && t.scheme === 'auto') patch.scheme = systemDark() ? 'dark' : 'light';
      pick(patch);
    });
  }
  onSegChange($('thContrast'), (v) => { if (v !== t.contrast) pick({ contrast: v }); });
  // same for m3e-select: take the value after it has updated
  $('thVariant').addEventListener('change', () => setTimeout(() => { const v = $('thVariant').value; if (v && v !== t.variant) pick({ variant: v }); }, 0));

  await apply();
}
