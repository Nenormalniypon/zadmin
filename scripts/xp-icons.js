'use strict';

// Own icons in the Windows XP ("Luna") manner for the XP style of the test version: glossy gradient
// fills, dark outlines, a light top edge. Drawn here from scratch (no Microsoft artwork).
// build-xp-icons.js turns them into CSS that swaps every m3e-icon[name=…] for one of these.

// ---- shared gradients (vertical unless noted) ----
const G = {
  blue: ['#9fd0ff', '#2f74dc'], blueD: ['#4b9bf5', '#0d3f9f'], scr: ['#7dbbff', '#1546ad'],
  yel: ['#fff0b5', '#f0b22c'], yelD: ['#ffd862', '#d38d0d'],
  grn: ['#c3f59a', '#36971a'], red: ['#ffab98', '#d1290f'], org: ['#ffd9a0', '#ee8317'],
  pap: ['#ffffff', '#dcd8cc'], met: ['#fbfbfa', '#a8a59d'], dark: ['#777777', '#202020'],
  pur: ['#e6c4ff', '#8338cc'], brn: ['#f0cf98', '#a8692a'], sky: ['#e8f4ff', '#a9cff7'],
  skin: ['#ffe2c6', '#e7a36d'], gray: ['#e9e7e1', '#8d8a82'],
};
const OUT = { blue: '#123f7c', blueD: '#0a2a66', scr: '#0a2a66', yel: '#9a6a08', yelD: '#8a5a00', grn: '#24620e', red: '#7e1606',
  org: '#8f4a05', pap: '#6f6b62', met: '#5b5952', dark: '#000', pur: '#4a1478', brn: '#5c3510', sky: '#3b6aa0', skin: '#8a5426', gray: '#55524b' };
const f = (g) => `url(#${g})`;
const s = (g) => OUT[g];

// ---- base drawings (24×24) ----
const B = {
  monitor: () => `
    <rect x="2" y="3" width="20" height="14" rx="1.6" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <rect x="3.8" y="4.8" width="16.4" height="10.4" rx=".6" fill="${f('scr')}" stroke="${s('scr')}" stroke-width=".6"/>
    <path d="M4.4 5.4h15.2v3.4c-4.8 1.6-10.4 1.6-15.2 0z" fill="#fff" opacity=".35"/>
    <path d="M9 17h6l.8 3H8.2z" fill="${f('gray')}" stroke="${s('gray')}" stroke-width=".7"/>
    <rect x="6.5" y="19.6" width="11" height="2" rx=".8" fill="${f('met')}" stroke="${s('met')}" stroke-width=".7"/>`,
  window: () => `
    <rect x="2.5" y="3.5" width="19" height="17" rx="1.4" fill="${f('pap')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M2.5 4.9a1.4 1.4 0 0 1 1.4-1.4h16.2a1.4 1.4 0 0 1 1.4 1.4V8h-19z" fill="${f('blueD')}"/>
    <rect x="17.4" y="4.6" width="3" height="2.4" rx=".6" fill="${f('red')}" stroke="#fff" stroke-width=".5"/>
    <path d="M4.2 5.2h9" stroke="#fff" stroke-width=".9" opacity=".8"/>`,
  folder: () => `
    <path d="M2.2 6.2a1 1 0 0 1 1-1h5.4l1.8 2h10.4a1 1 0 0 1 1 1v10.6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1z" fill="${f('yelD')}" stroke="${s('yel')}" stroke-width=".8"/>
    <path d="M2.2 9.6a1 1 0 0 1 1-1h17.6a1 1 0 0 1 1 1v9.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".8"/>
    <path d="M3.4 10h17.2" stroke="#fff" stroke-width=".9" opacity=".7"/>`,
  folderOpen: () => `
    <path d="M2.2 6.2a1 1 0 0 1 1-1h5.4l1.8 2h9.2a1 1 0 0 1 1 1V10H2.2z" fill="${f('yelD')}" stroke="${s('yel')}" stroke-width=".8"/>
    <rect x="5" y="7.6" width="13" height="8" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".5"/>
    <path d="M4.6 10.2h17.6a.8.8 0 0 1 .78 1l-1.9 7.8a1 1 0 0 1-1 .8H2.9a.8.8 0 0 1-.78-1z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".8"/>`,
  doc: (c = 'pap') => `
    <path d="M5 2.5h9.5l4.5 4.5v14.5H5z" fill="${f(c)}" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M14.5 2.5V7H19" fill="#e9e5da" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M7.5 10h9M7.5 12.6h9M7.5 15.2h9M7.5 17.8h6" stroke="#6b8ec4" stroke-width=".9"/>`,
  pdf: () => `${B.doc()}<rect x="4" y="13" width="11" height="6" rx="1" fill="${f('red')}" stroke="${s('red')}" stroke-width=".6"/>
    <text x="9.5" y="17.6" font-family="Tahoma,Arial" font-size="4.4" font-weight="700" fill="#fff" text-anchor="middle">PDF</text>`,
  image: () => `
    <rect x="2.5" y="4" width="19" height="16" rx="1" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <rect x="4" y="5.5" width="16" height="13" fill="${f('sky')}"/>
    <circle cx="16.2" cy="8.8" r="1.8" fill="#ffd23a" stroke="#c48a00" stroke-width=".5"/>
    <path d="M4 18.5l4.6-6 3.2 3.6 2.4-2.4 5.8 4.8z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".6"/>`,
  film: () => `
    <rect x="3" y="3" width="18" height="18" rx="1.2" fill="${f('dark')}" stroke="#000" stroke-width=".7"/>
    ${[4.8, 9, 13.2, 17.4].map((y) => `<rect x="4.2" y="${y}" width="1.8" height="1.8" fill="#fff"/><rect x="18" y="${y}" width="1.8" height="1.8" fill="#fff"/>`).join('')}
    <rect x="7.4" y="4.8" width="9.2" height="6.4" fill="${f('scr')}"/><rect x="7.4" y="12.8" width="9.2" height="6.4" fill="${f('org')}"/>`,
  music: () => `
    <path d="M9 17.5V6l11-2.5v11.5" fill="none" stroke="${s('blueD')}" stroke-width="1.8"/>
    <ellipse cx="6.8" cy="17.8" rx="3" ry="2.3" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".7"/>
    <ellipse cx="17.8" cy="15.2" rx="3" ry="2.3" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".7"/>`,
  gear: () => `
    <path d="M10.4 2.5h3.2l.5 2.6 1.9.8 2.2-1.5 2.3 2.3-1.5 2.2.8 1.9 2.6.5v3.2l-2.6.5-.8 1.9 1.5 2.2-2.3 2.3-2.2-1.5-1.9.8-.5 2.6h-3.2l-.5-2.6-1.9-.8-2.2 1.5-2.3-2.3 1.5-2.2-.8-1.9-2.6-.5v-3.2l2.6-.5.8-1.9-1.5-2.2 2.3-2.3 2.2 1.5 1.9-.8z" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <circle cx="12" cy="12" r="3.4" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".8"/>`,
  sliders: () => `
    <rect x="3" y="5" width="18" height="2" rx="1" fill="#8a877f"/><rect x="3" y="11" width="18" height="2" rx="1" fill="#8a877f"/><rect x="3" y="17" width="18" height="2" rx="1" fill="#8a877f"/>
    <rect x="13" y="3" width="4" height="6" rx="1" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7"/>
    <rect x="6" y="9" width="4" height="6" rx="1" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7"/>
    <rect x="15" y="15" width="4" height="6" rx="1" fill="${f('org')}" stroke="${s('org')}" stroke-width=".7"/>`,
  speaker: () => `
    <path d="M3 9h4l5-4.5v15L7 15H3z" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <path d="M15 9a4.5 4.5 0 0 1 0 6M17.4 6.6a8 8 0 0 1 0 10.8" fill="none" stroke="${s('blue')}" stroke-width="1.5" stroke-linecap="round"/>`,
  headphones: () => `
    <path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" fill="none" stroke="${s('dark')}" stroke-width="1.8"/>
    <rect x="2.8" y="13" width="5" height="8" rx="2" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".7"/>
    <rect x="16.2" y="13" width="5" height="8" rx="2" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".7"/>`,
  mic: () => `
    <rect x="8.5" y="2.5" width="7" height="12" rx="3.5" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <path d="M9 6h6M9 8.4h6M9 10.8h6" stroke="#8a877f" stroke-width=".6"/>
    <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3.5M8 21.5h8" fill="none" stroke="${s('dark')}" stroke-width="1.5" stroke-linecap="round"/>`,
  mouse: () => `
    <rect x="6" y="3" width="12" height="18" rx="6" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".9"/>
    <path d="M12 3v7M6.2 10h11.6" stroke="${s('pap')}" stroke-width=".8"/>
    <rect x="11" y="5" width="2" height="3.4" rx="1" fill="${f('blue')}"/>`,
  cursor: () => `
    <path d="M6 2.5v16.8l4-3.8 2.8 6 2.6-1.2-2.8-5.9 5.6-.3z" fill="#fff" stroke="#000" stroke-width="1.1" stroke-linejoin="round"/>`,
  ring: () => `
    <circle cx="12" cy="12" r="8.5" fill="none" stroke="${f('red')}" stroke-width="2.6"/>
    <circle cx="12" cy="12" r="4" fill="${f('red')}" stroke="${s('red')}" stroke-width=".7"/>`,
  hand: () => `
    <path d="M8 21c-2-1.6-4.6-5-4.6-7.4 0-1 1.6-1.4 2.4-.4l1.6 2V5.4a1.3 1.3 0 0 1 2.6 0V11V3.8a1.3 1.3 0 0 1 2.6 0V11V4.8a1.3 1.3 0 0 1 2.6 0V11.4V7a1.3 1.3 0 0 1 2.6 0v8.6c0 2.6-1.4 4.4-2.6 5.4z" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".8" stroke-linejoin="round"/>`,
  keyboard: () => `
    <rect x="1.8" y="6" width="20.4" height="12" rx="1.4" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".9"/>
    ${[3.6, 6.6, 9.6, 12.6, 15.6, 18.6].map((x) => `<rect x="${x}" y="8" width="2" height="2" rx=".3" fill="#fff" stroke="#9a968c" stroke-width=".4"/><rect x="${x}" y="11" width="2" height="2" rx=".3" fill="#fff" stroke="#9a968c" stroke-width=".4"/>`).join('')}
    <rect x="6.6" y="14.2" width="10.8" height="2" rx=".3" fill="#fff" stroke="#9a968c" stroke-width=".4"/>`,
  gamepad: () => `
    <path d="M6.5 7h11a4.5 4.5 0 0 1 4.3 3.2l1 4.6a2.6 2.6 0 0 1-4.5 2.3L16 15H8l-2.3 2.1a2.6 2.6 0 0 1-4.5-2.3l1-4.6A4.5 4.5 0 0 1 6.5 7z" fill="${f('dark')}" stroke="#000" stroke-width=".8"/>
    <path d="M6.8 9.4v3.6M5 11.2h3.6" stroke="#fff" stroke-width="1.3"/>
    <circle cx="16.2" cy="10" r="1" fill="#3ec43e"/><circle cx="18" cy="11.8" r="1" fill="#e33"/><circle cx="14.4" cy="11.8" r="1" fill="#3a7bff"/><circle cx="16.2" cy="13.6" r="1" fill="#ffc81a"/>`,
  chat: () => `
    <path d="M3 4.5h18a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-9.5L7 20v-4H3a1 1 0 0 1-1-1V5.5a1 1 0 0 1 1-1z" fill="${f('pap')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M5.5 8.4h13M5.5 11.4h9" stroke="#5a86c8" stroke-width="1.1" stroke-linecap="round"/>`,
  chat2: () => `
    <path d="M9 3h12a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-1.5V15l-3-2.5H9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".8"/>
    <path d="M3 8.5h11a1 1 0 0 1 1 1V17a1 1 0 0 1-1 1H8.5L5 21v-3H3a1 1 0 0 1-1-1V9.5a1 1 0 0 1 1-1z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".8"/>`,
  mail: () => `
    <rect x="2.5" y="5" width="19" height="14" rx="1" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".9"/>
    <path d="M2.8 5.4l9.2 7.4 9.2-7.4" fill="none" stroke="${s('pap')}" stroke-width=".9"/>
    <path d="M13 15.5h6l-2.2-2.2M19 15.5l-2.2 2.2" fill="none" stroke="${s('grn')}" stroke-width="1.6" stroke-linecap="round"/>`,
  clip: () => `
    <path d="M15.5 6.5L8.3 13.7a2.2 2.2 0 0 0 3.1 3.1l8-8a3.8 3.8 0 0 0-5.4-5.4l-8.4 8.4a5.4 5.4 0 0 0 7.6 7.6l6.4-6.4" fill="none" stroke="#6b6b6b" stroke-width="1.7" stroke-linecap="round"/>`,
  shield: () => `
    <path d="M12 2.2l8.2 3v6.2c0 5-3.6 8.6-8.2 10.4C7.4 20 3.8 16.4 3.8 11.4V5.2z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M12 2.2v19.6C7.4 20 3.8 16.4 3.8 11.4V5.2z" fill="#fff" opacity=".22"/>
    <path d="M8 12l2.8 2.8 5.4-5.6" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>`,
  lock: () => `
    <path d="M7.5 10V7.5a4.5 4.5 0 0 1 9 0V10" fill="none" stroke="#7a7770" stroke-width="2"/>
    <rect x="4.5" y="10" width="15" height="11" rx="1.4" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".9"/>
    <circle cx="12" cy="14.6" r="1.5" fill="#6b4a00"/><rect x="11.3" y="15" width="1.4" height="3" fill="#6b4a00"/>`,
  globe: () => `
    <circle cx="12" cy="12" r="9.3" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M7 6.4c2 .2 2.6 1.6 4 1.4 1.6-.2 1 2.2-.6 2.6-1.4.4-1.6 2.2-3.2 2-1.4-.2-1.6-2.4-3.2-2.8M14.6 13c1.6-.4 3 .4 3.2 2 .2 1.4-1 2.8-2.6 3.2-1.2.2-1.8-1.6-1.2-2.8.4-.8-.4-2 .6-2.4z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".5"/>
    <ellipse cx="9" cy="7" rx="4" ry="2" fill="#fff" opacity=".35"/>`,
  network: () => `
    <rect x="9" y="2.5" width="6" height="5" rx=".6" fill="${f('scr')}" stroke="${s('scr')}" stroke-width=".7"/>
    <rect x="2" y="15.5" width="6" height="5" rx=".6" fill="${f('scr')}" stroke="${s('scr')}" stroke-width=".7"/>
    <rect x="16" y="15.5" width="6" height="5" rx=".6" fill="${f('scr')}" stroke="${s('scr')}" stroke-width=".7"/>
    <path d="M12 7.5v4.5M5 15.5v-3.5h14v3.5" fill="none" stroke="#3f3f3f" stroke-width="1.3"/>`,
  link: () => `
    <rect x="2.5" y="8.5" width="11" height="7" rx="3.5" fill="none" stroke="${s('blue')}" stroke-width="2.2"/>
    <rect x="10.5" y="8.5" width="11" height="7" rx="3.5" fill="none" stroke="${f('blue')}" stroke-width="2.2"/>`,
  person: () => `
    <circle cx="12" cy="7.4" r="4.2" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".8"/>
    <path d="M3.8 21.5c0-4.6 3.6-7.6 8.2-7.6s8.2 3 8.2 7.6z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".8"/>`,
  people: () => `
    <circle cx="15.5" cy="7" r="3.4" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".7"/>
    <path d="M9.4 19.5c0-4 2.6-6.4 6.1-6.4s6.1 2.4 6.1 6.4z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7"/>
    <circle cx="8.5" cy="8.6" r="3.6" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".7"/>
    <path d="M2 21.5c0-4.2 2.8-6.8 6.5-6.8s6.5 2.6 6.5 6.8z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7"/>`,
  card: () => `
    <rect x="2" y="5" width="20" height="14" rx="1.4" fill="${f('sky')}" stroke="${s('sky')}" stroke-width=".9"/>
    <circle cx="7.6" cy="10.6" r="2.2" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".5"/>
    <path d="M4.4 16.4c.3-2 1.6-3 3.2-3s2.9 1 3.2 3z" fill="${f('blue')}"/>
    <path d="M12.6 9.6h7M12.6 12.4h7M12.6 15.2h4.6" stroke="#4a6fa8" stroke-width="1.1"/>`,
  clipboard: () => `
    <rect x="4.5" y="3.5" width="15" height="18" rx="1.2" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".9"/>
    <rect x="6.5" y="6" width="11" height="13.5" fill="${f('pap')}"/>
    <rect x="8.5" y="2" width="7" height="3.6" rx=".8" fill="${f('met')}" stroke="${s('met')}" stroke-width=".7"/>
    <path d="M8.5 10h7M8.5 12.6h7M8.5 15.2h5" stroke="#6b8ec4" stroke-width=".9"/>`,
  copy: () => `
    <path d="M3 2.5h9l3 3v11H3z" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M9 7.5h9l3 3v11H9z" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M11.4 12.5h7M11.4 15h7M11.4 17.5h5" stroke="#6b8ec4" stroke-width=".8"/>`,
  pencil: () => `
    <path d="M4 20l1-4.6L16.2 4.2a1.6 1.6 0 0 1 2.2 0l1.4 1.4a1.6 1.6 0 0 1 0 2.2L8.6 19z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".8"/>
    <path d="M4 20l1-4.6 3.6 3.6z" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".6"/><path d="M4 20l.5-2 1.5 1.5z" fill="#333"/>
    <path d="M15 5.4l3.6 3.6" stroke="${f('red')}" stroke-width="2.2"/>`,
  marker: () => `
    <path d="M6 16l9.6-9.6 3 3L9 19H6z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".8"/>
    <path d="M15.6 6.4l2-2a1.4 1.4 0 0 1 2 0l1 1a1.4 1.4 0 0 1 0 2l-2 2" fill="${f('dark')}" stroke="#000" stroke-width=".7"/>
    <path d="M3 21h8" stroke="#f5d000" stroke-width="2.4" stroke-linecap="round"/>`,
  bucket: () => `
    <path d="M5 9.5l6.5-6.5 7 7-6.5 6.5a2 2 0 0 1-2.8 0L5 12.3a2 2 0 0 1 0-2.8z" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <path d="M4.4 11h13.6" stroke="${s('met')}" stroke-width=".8"/>
    <path d="M19.4 13.4c1 1.6 1.8 2.8 1.8 3.8a1.8 1.8 0 0 1-3.6 0c0-1 .8-2.2 1.8-3.8z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".6"/>
    <rect x="2.5" y="19.5" width="19" height="2.4" fill="${f('blue')}"/>`,
  dropper: () => `
    <path d="M14.6 4.6a2.6 2.6 0 0 1 3.7 3.7l-1.6 1.6-3.7-3.7z" fill="${f('dark')}" stroke="#000" stroke-width=".7"/>
    <path d="M13 6.2l3.7 3.7-8.4 8.4-3.4.6.6-3.4z" fill="${f('sky')}" stroke="${s('sky')}" stroke-width=".8"/>
    <path d="M6.8 14.8l2.4 2.4-1.2 1.2-2.6.4.4-2.6z" fill="${f('blue')}"/>`,
  eraser: () => `
    <path d="M3 15.5l9-9 7.5 7.5-6 6H8z" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M12 6.5l7.5 7.5 1.6-1.6a1.5 1.5 0 0 0 0-2.1L15.7 4.9a1.5 1.5 0 0 0-2.1 0z" fill="${f('red')}" stroke="${s('red')}" stroke-width=".8"/>
    <path d="M8 20h13" stroke="#8a877f" stroke-width="1.1"/>`,
  palette: () => `
    <path d="M12 2.5C6.5 2.5 2.5 6.6 2.5 11.6c0 5 4 9 9 9 1.6 0 2.2-1 2-2.2-.4-1.8 1-2.8 2.6-2.6 2.8.4 5.4-1 5.4-4.8 0-5-4.2-8.5-9.5-8.5z" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".8"/>
    <circle cx="7.4" cy="11.6" r="1.7" fill="#e3261b"/><circle cx="9.4" cy="6.8" r="1.7" fill="#ffc400"/><circle cx="14.6" cy="6.4" r="1.7" fill="#2fa62f"/><circle cx="18" cy="10.2" r="1.7" fill="#2a63e0"/>`,
  magnifier: () => `
    <circle cx="10" cy="10" r="6.3" fill="${f('sky')}" stroke="#4d4b46" stroke-width="2"/>
    <ellipse cx="8.4" cy="8" rx="2.6" ry="1.6" fill="#fff" opacity=".7"/>
    <path d="M14.6 14.6l6 6" stroke="${f('dark')}" stroke-width="3.2" stroke-linecap="round"/>`,
  eye: () => `
    <path d="M1.8 12c2.6-4.4 6.2-6.8 10.2-6.8s7.6 2.4 10.2 6.8c-2.6 4.4-6.2 6.8-10.2 6.8S4.4 16.4 1.8 12z" fill="${f('pap')}" stroke="${s('blue')}" stroke-width=".9"/>
    <circle cx="12" cy="12" r="4.2" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7"/><circle cx="12" cy="12" r="1.8" fill="#0b1f45"/><circle cx="10.6" cy="10.6" r=".9" fill="#fff"/>`,
  camera: () => `
    <rect x="2.5" y="6.5" width="19" height="13" rx="1.6" fill="${f('dark')}" stroke="#000" stroke-width=".8"/>
    <path d="M8 6.5l1.6-2.6h4.8L16 6.5" fill="${f('dark')}" stroke="#000" stroke-width=".8"/>
    <circle cx="12" cy="13" r="4.2" fill="${f('scr')}" stroke="#ccc" stroke-width="1"/><circle cx="10.8" cy="11.8" r="1.2" fill="#fff" opacity=".7"/>
    <rect x="17" y="8.4" width="2.6" height="1.6" rx=".4" fill="#ffd23a"/>`,
  crop: () => `
    <path d="M6 2.5V18h15.5" fill="none" stroke="${s('dark')}" stroke-width="2.2"/>
    <path d="M2.5 6H18v15.5" fill="none" stroke="${f('blueD')}" stroke-width="2.2"/>
    <rect x="9" y="9" width="6" height="6" fill="${f('sky')}"/>`,
  clock: () => `
    <circle cx="12" cy="12" r="9.3" fill="${f('pap')}" stroke="${s('blue')}" stroke-width="1.4"/>
    ${[0, 90, 180, 270].map((a) => `<rect x="11.4" y="3.6" width="1.2" height="2" fill="#3b3b3b" transform="rotate(${a} 12 12)"/>`).join('')}
    <path d="M12 12V6.8M12 12l4 2.4" stroke="#1a1a1a" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="1" fill="${f('red')}"/>`,
  hourglass: () => `
    <rect x="5" y="2.5" width="14" height="2.2" rx=".6" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".6"/>
    <rect x="5" y="19.3" width="14" height="2.2" rx=".6" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".6"/>
    <path d="M7 4.7h10c0 3.8-3.2 5.2-3.2 7.3s3.2 3.5 3.2 7.3H7c0-3.8 3.2-5.2 3.2-7.3S7 8.5 7 4.7z" fill="${f('sky')}" stroke="${s('sky')}" stroke-width=".7"/>
    <path d="M9 17.8h6c-.6-1.6-2-2.2-3-2.6-1 .4-2.4 1-3 2.6zM9.6 7h4.8c-.6 1.4-1.6 2-2.4 2.6-.8-.6-1.8-1.2-2.4-2.6z" fill="#e7b33a"/>`,
  bin: () => `
    <path d="M5 7h14l-1.4 13.2a1.4 1.4 0 0 1-1.4 1.3H7.8a1.4 1.4 0 0 1-1.4-1.3z" fill="${f('met')}" stroke="${s('met')}" stroke-width=".9"/>
    <rect x="3.5" y="4.5" width="17" height="2.8" rx=".8" fill="${f('gray')}" stroke="${s('gray')}" stroke-width=".8"/>
    <path d="M9.6 10v8.6M12 10v8.6M14.4 10v8.6" stroke="#8a877f" stroke-width=".9"/>
    <path d="M9.6 3.5h4.8" stroke="${s('gray')}" stroke-width="1.6" stroke-linecap="round"/>`,
  arrowDown: (c = 'grn') => `
    <path d="M8.4 2.5h7.2v8.6h4.6L12 20.6 3.8 11.1h4.6z" fill="${f(c)}" stroke="${s(c)}" stroke-width=".9" stroke-linejoin="round"/>
    <path d="M9.4 3.6h2.6v7" stroke="#fff" stroke-width=".9" opacity=".6"/>`,
  arrowRight: (c = 'grn') => `
    <path d="M2.5 8.4h8.6V3.8L20.6 12l-9.5 8.2v-4.6H2.5z" fill="${f(c)}" stroke="${s(c)}" stroke-width=".9" stroke-linejoin="round"/>
    <path d="M3.6 9.4h7" stroke="#fff" stroke-width=".9" opacity=".6"/>`,
  refresh: () => `
    <path d="M18.6 9.2A7.2 7.2 0 0 0 5.4 8.4" fill="none" stroke="${f('grn')}" stroke-width="3"/>
    <path d="M20.6 4.4l-.4 7.2-6.6-2.8z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7"/>
    <path d="M5.4 14.8a7.2 7.2 0 0 0 13.2.8" fill="none" stroke="${f('blue')}" stroke-width="3"/>
    <path d="M3.4 19.6l.4-7.2 6.6 2.8z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7"/>`,
  undo: () => `
    <path d="M7 9.6h8a5 5 0 0 1 0 10H9" fill="none" stroke="${f('blue')}" stroke-width="3" stroke-linecap="round"/>
    <path d="M2.6 9.6L8.6 4v11.2z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7" stroke-linejoin="round"/>`,
  check: () => `
    <path d="M3 12.6l3.2-3.2 4 4 7.8-8.2 3.2 3.2-11 11.2z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".9" stroke-linejoin="round"/>`,
  okCircle: () => `
    <circle cx="12" cy="12" r="9.4" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".9"/>
    <ellipse cx="12" cy="7" rx="6.4" ry="3.2" fill="#fff" opacity=".35"/>
    <path d="M7 12.4l3.2 3.2 6.8-7" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`,
  closeX: () => `
    <rect x="2.5" y="2.5" width="19" height="19" rx="3.4" fill="${f('red')}" stroke="${s('red')}" stroke-width=".9"/>
    <path d="M3.4 6.4a3 3 0 0 1 3-3h11.2a3 3 0 0 1 3 3v2.2c-5.6 1.6-11.6 1.6-17.2 0z" fill="#fff" opacity=".28"/>
    <path d="M8 8l8 8M16 8l-8 8" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`,
  minus: () => `
    <rect x="2.5" y="9" width="19" height="6" rx="1.6" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>`,
  info: () => `
    <circle cx="12" cy="12" r="9.4" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>
    <ellipse cx="12" cy="7" rx="6.4" ry="3.2" fill="#fff" opacity=".35"/>
    <circle cx="12" cy="7.4" r="1.5" fill="#fff"/><rect x="10.6" y="10" width="2.8" height="8" rx=".6" fill="#fff"/>`,
  warning: () => `
    <path d="M12 2.6l10 17.8a1 1 0 0 1-.9 1.5H2.9a1 1 0 0 1-.9-1.5z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".9" stroke-linejoin="round"/>
    <rect x="10.8" y="8.4" width="2.4" height="7" rx=".6" fill="#222"/><circle cx="12" cy="18" r="1.3" fill="#222"/>`,
  error: () => `
    <circle cx="12" cy="12" r="9.4" fill="${f('red')}" stroke="${s('red')}" stroke-width=".9"/>
    <ellipse cx="12" cy="7" rx="6.4" ry="3.2" fill="#fff" opacity=".3"/>
    <path d="M8.4 8.4l7.2 7.2M15.6 8.4l-7.2 7.2" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`,
  block: () => `
    <circle cx="12" cy="12" r="8.6" fill="none" stroke="${f('red')}" stroke-width="3"/>
    <path d="M6 18L18 6" stroke="${f('red')}" stroke-width="3"/>`,
  play: () => `
    <circle cx="12" cy="12" r="9.4" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".9"/>
    <path d="M9.6 7.4l7 4.6-7 4.6z" fill="#fff"/>`,
  stop: () => `
    <rect x="3.5" y="3.5" width="17" height="17" rx="2" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M4.4 6a2 2 0 0 1 2-1.6h11.2a2 2 0 0 1 2 1.6v2.4c-5 1.4-10.2 1.4-15.2 0z" fill="#fff" opacity=".3"/>`,
  record: () => `
    <circle cx="12" cy="12" r="9" fill="${f('pap')}" stroke="${s('pap')}" stroke-width="1"/>
    <circle cx="12" cy="12" r="4.4" fill="${f('red')}" stroke="${s('red')}" stroke-width=".7"/>`,
  radioOff: () => `<circle cx="12" cy="12" r="8.4" fill="${f('pap')}" stroke="#1c5180" stroke-width="1.2"/>`,
  radioOn: () => `<circle cx="12" cy="12" r="8.4" fill="${f('pap')}" stroke="#1c5180" stroke-width="1.2"/><circle cx="12" cy="12" r="4" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".6"/>`,
  phoneEnd: () => `
    <path d="M2.4 13.6c5.4-4.6 13.8-4.6 19.2 0l-2.4 3-3.6-1.4v-2.8a12 12 0 0 0-7.2 0v2.8l-3.6 1.4z" fill="${f('red')}" stroke="${s('red')}" stroke-width=".9" stroke-linejoin="round"/>`,
  logout: () => `
    <rect x="3" y="3" width="10" height="18" rx="1" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".9"/>
    <circle cx="10.4" cy="12" r=".9" fill="#ffd23a"/>
    <path d="M12 12h9M17.6 8.4L21.4 12l-3.8 3.6" fill="none" stroke="${f('grn')}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  speed: () => `
    <path d="M2.6 17a9.4 9.4 0 1 1 18.8 0z" fill="${f('pap')}" stroke="${s('blue')}" stroke-width="1.2"/>
    <path d="M5 17a7 7 0 0 1 3.4-6" stroke="#3ec43e" stroke-width="2"/><path d="M15.6 11a7 7 0 0 1 3.4 6" stroke="#e33" stroke-width="2"/>
    <path d="M12 17l4.4-7.2" stroke="#1a1a1a" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="17" r="1.4" fill="${f('dark')}"/>`,
  sun: () => `
    ${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<path d="M12 1.6l1.4 3.4h-2.8z" fill="#f5a20a" transform="rotate(${a} 12 12)"/>`).join('')}
    <circle cx="12" cy="12" r="5.6" fill="${f('yel')}" stroke="${s('yelD')}" stroke-width=".8"/>`,
  moon: () => `
    <path d="M14.6 2.8A9.4 9.4 0 1 0 21.2 15 7.6 7.6 0 0 1 14.6 2.8z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".8"/>`,
  chip: () => `
    <rect x="5" y="5" width="14" height="14" rx="1.2" fill="${f('dark')}" stroke="#000" stroke-width=".8"/>
    ${[7.4, 10.6, 13.8].map((p) => `<rect x="${p}" y="2.2" width="1.6" height="2.8" fill="#d6b04a"/><rect x="${p}" y="19" width="1.6" height="2.8" fill="#d6b04a"/><rect x="2.2" y="${p}" width="2.8" height="1.6" fill="#d6b04a"/><rect x="19" y="${p}" width="2.8" height="1.6" fill="#d6b04a"/>`).join('')}
    <rect x="8" y="8" width="8" height="8" rx=".6" fill="#3a3a3a" stroke="#888" stroke-width=".5"/>`,
  drive: () => `
    <path d="M2.5 12.5l2.4-7.2a1.4 1.4 0 0 1 1.3-.9h11.6a1.4 1.4 0 0 1 1.3.9l2.4 7.2z" fill="${f('met')}" stroke="${s('met')}" stroke-width=".8"/>
    <rect x="2.5" y="12.5" width="19" height="7" rx="1" fill="${f('gray')}" stroke="${s('gray')}" stroke-width=".8"/>
    <circle cx="17.6" cy="16" r="1.1" fill="#3ec43e" stroke="#1d6a10" stroke-width=".4"/><path d="M5 16h7" stroke="#5f5c55" stroke-width="1.1"/>`,
  floppy: () => `
    <path d="M3 3.5a1 1 0 0 1 1-1h13.6L21 5.9V20.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".9"/>
    <rect x="7" y="2.5" width="9.4" height="6.6" fill="${f('met')}" stroke="${s('met')}" stroke-width=".6"/><rect x="13" y="3.6" width="2.2" height="4.2" fill="#3b3b3b"/>
    <rect x="5.4" y="12" width="13.2" height="9.5" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".6"/>
    <path d="M7.4 14.6h9M7.4 17.2h9" stroke="#6b8ec4" stroke-width=".8"/>`,
  terminal: () => `
    <rect x="2" y="3.5" width="20" height="17" rx="1" fill="#000" stroke="${s('blue')}" stroke-width=".9"/>
    <rect x="2" y="3.5" width="20" height="3.4" rx="1" fill="${f('blueD')}"/>
    <path d="M5 10.4l3.4 2.6L5 15.6M10.4 16.2h6" fill="none" stroke="#d8d8d8" stroke-width="1.4"/>`,
  home: () => `
    <path d="M2 12.2L12 3l10 9.2" fill="none" stroke="${s('red')}" stroke-width="1"/>
    <path d="M4.6 11.4L12 4.6l7.4 6.8v9.1H4.6z" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <path d="M1.6 12.6L12 3l10.4 9.6-1.4 1.4L12 5.8 3 14z" fill="${f('red')}" stroke="${s('red')}" stroke-width=".7"/>
    <rect x="10" y="14" width="4" height="6.5" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".6"/>
    <rect x="15.4" y="12.6" width="2.8" height="2.8" fill="${f('sky')}" stroke="${s('sky')}" stroke-width=".5"/>`,
  flask: () => `
    <path d="M9 2.5h6M10 2.5v6.6L4 19a1.8 1.8 0 0 0 1.6 2.6h12.8A1.8 1.8 0 0 0 20 19l-6-9.9V2.5" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".9"/>
    <path d="M7 14.6h10l2.6 4.6a1.2 1.2 0 0 1-1 1.8H5.4a1.2 1.2 0 0 1-1-1.8z" fill="${f('grn')}"/>
    <circle cx="10" cy="17.4" r="1" fill="#fff" opacity=".7"/><circle cx="13.6" cy="18.6" r=".7" fill="#fff" opacity=".7"/>`,
  gavel: () => `
    <rect x="9" y="3" width="10" height="5" rx="1" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".8" transform="rotate(45 14 5.5)"/>
    <path d="M11.4 11.4L4 18.8" stroke="${f('brn')}" stroke-width="2.6" stroke-linecap="round"/>
    <rect x="12" y="19" width="10" height="2.6" rx=".6" fill="${f('dark')}"/>`,
  star: () => `
    <path d="M12 2.4l2.9 6 6.6.9-4.8 4.6 1.2 6.6L12 17.4l-5.9 3.1 1.2-6.6L2.5 9.3l6.6-.9z" fill="${f('yel')}" stroke="${s('yelD')}" stroke-width=".9" stroke-linejoin="round"/>`,
  text: () => `
    <rect x="2.5" y="3" width="19" height="18" rx="1" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <text x="12" y="17" font-family="Times New Roman,serif" font-size="14" font-weight="700" fill="#1d3f8a" text-anchor="middle">A</text>`,
  hd: () => `
    <rect x="2" y="5" width="20" height="14" rx="2" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".9"/>
    <text x="12" y="15.6" font-family="Tahoma,Arial" font-size="8" font-weight="700" fill="#fff" text-anchor="middle">HD</text>`,
  gif: () => `
    <rect x="2" y="5" width="20" height="14" rx="2" fill="${f('pur')}" stroke="${s('pur')}" stroke-width=".9"/>
    <text x="12" y="15.4" font-family="Tahoma,Arial" font-size="7" font-weight="700" fill="#fff" text-anchor="middle">GIF</text>`,
  fx: () => `
    <rect x="2.5" y="3" width="19" height="18" rx="1" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <text x="12" y="16.4" font-family="Times New Roman,serif" font-size="11" font-style="italic" font-weight="700" fill="#1d3f8a" text-anchor="middle">fx</text>`,
  table: () => `
    <rect x="2.5" y="3.5" width="19" height="17" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    <rect x="2.5" y="3.5" width="19" height="4" fill="${f('grn')}"/>
    <path d="M2.5 11.8h19M2.5 16.2h19M9 7.5v13M15 7.5v13" stroke="#8a877f" stroke-width=".7"/>`,
  list: () => `
    <rect x="2.5" y="3" width="19" height="18" rx="1" fill="${f('pap')}" stroke="${s('pap')}" stroke-width=".8"/>
    ${[7, 11.5, 16].map((y) => `<rect x="5" y="${y - 1}" width="2.2" height="2.2" fill="${f('blue')}"/><path d="M9 ${y}h10" stroke="#5a5a5a" stroke-width="1.1"/>`).join('')}`,
  fullscreen: () => `
    <rect x="3" y="3" width="18" height="18" rx="1" fill="${f('sky')}" stroke="${s('blue')}" stroke-width=".9"/>
    <path d="M5 9.6V5h4.6M19 9.6V5h-4.6M5 14.4V19h4.6M19 14.4V19h-4.6" fill="none" stroke="${s('blueD')}" stroke-width="1.8"/>`,
  pip: () => `
    <rect x="2.5" y="4" width="19" height="16" rx="1" fill="${f('sky')}" stroke="${s('blue')}" stroke-width=".9"/>
    <rect x="11.5" y="11" width="8" height="7" rx=".6" fill="${f('blueD')}" stroke="${s('blueD')}" stroke-width=".7"/>`,
  dashCircle: () => `<circle cx="12" cy="12" r="8.5" fill="none" stroke="${f('blue')}" stroke-width="2.6" stroke-dasharray="4 2.6"/>`,
  dot: () => `<circle cx="12" cy="12" r="6" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".9"/>`,
  square: () => `<rect x="4" y="4" width="16" height="16" rx="1.2" fill="${f('sky')}" stroke="${s('blue')}" stroke-width="1.2"/>`,
  tag: () => `
    <path d="M3 4a1 1 0 0 1 1-1h8l9 9-9 9-9-9z" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".9"/><circle cx="7.4" cy="7.4" r="1.6" fill="#fff" stroke="${s('yel')}" stroke-width=".6"/>`,
  radioTower: () => `
    <rect x="3" y="8" width="18" height="12" rx="1.6" fill="${f('brn')}" stroke="${s('brn')}" stroke-width=".9"/>
    <circle cx="8.4" cy="14" r="3.4" fill="${f('dark')}" stroke="#000" stroke-width=".6"/><path d="M14 11.4h4.6M14 14h4.6M14 16.6h4.6" stroke="#3b2510" stroke-width=".9"/>
    <path d="M6 8l10-5" stroke="#5b5952" stroke-width="1.1"/>`,
  arrowsUpDown: () => `
    <path d="M7.5 3L3 8h3v13h3V8h3z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7" stroke-linejoin="round"/>
    <path d="M16.5 21L12 16h3V3h3v13h3z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".7" stroke-linejoin="round"/>`,
  power: () => `
    <circle cx="12" cy="12" r="9.4" fill="${f('red')}" stroke="${s('red')}" stroke-width=".9"/>
    <path d="M8.2 8.2a5.4 5.4 0 1 0 7.6 0M12 5.4v6.4" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"/>`,
};

// ---- small badges drawn over a base icon ----
const O = {
  plus: `<circle cx="18" cy="18" r="5.2" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".8"/><path d="M18 15.2v5.6M15.2 18h5.6" stroke="#fff" stroke-width="1.8"/>`,
  no: `<circle cx="18" cy="18" r="5" fill="#fff" stroke="#d1290f" stroke-width="1.6"/><path d="M14.6 21.4l6.8-6.8" stroke="#d1290f" stroke-width="1.6"/>`,
  up: `<path d="M18 12.6l5 5.4h-3v4.8h-4V18h-3z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7" stroke-linejoin="round"/>`,
  down: `<path d="M18 23.4l5-5.4h-3v-4.8h-4V18h-3z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".7" stroke-linejoin="round"/>`,
  arrow: `<path d="M13 20.6h5.6v2.6l4.6-4.4-4.6-4.4v2.6H13z" fill="${f('grn')}" stroke="${s('grn')}" stroke-width=".6" stroke-linejoin="round"/>`,
  zip: `<path d="M12 9.6v10.6" stroke="#5b5952" stroke-width="2.2" stroke-dasharray="1.2 1"/><rect x="10.6" y="16.8" width="2.8" height="3.2" rx=".5" fill="${f('met')}" stroke="${s('met')}" stroke-width=".5"/>`,
  person: `<circle cx="18" cy="14.4" r="2.4" fill="${f('skin')}" stroke="${s('skin')}" stroke-width=".5"/><path d="M13.6 22.6c0-2.6 2-4.2 4.4-4.2s4.4 1.6 4.4 4.2z" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".5"/>`,
  lock: `<path d="M15.6 16v-1.6a2.4 2.4 0 0 1 4.8 0V16" fill="none" stroke="#6b6b6b" stroke-width="1.2"/><rect x="14" y="16" width="8" height="6.4" rx=".8" fill="${f('yel')}" stroke="${s('yel')}" stroke-width=".6"/>`,
  remote: `<path d="M16.6 13.6a5 5 0 0 1 5 5M16.6 16.4a2.4 2.4 0 0 1 2.4 2.4" fill="none" stroke="${s('grn')}" stroke-width="1.4" stroke-linecap="round"/><circle cx="16.6" cy="18.8" r="1.2" fill="${f('grn')}"/>`,
  heart: `<path d="M18 22.6s-5-3-5-6a2.6 2.6 0 0 1 5-1 2.6 2.6 0 0 1 5 1c0 3-5 6-5 6z" fill="${f('red')}" stroke="${s('red')}" stroke-width=".6"/>`,
  wave: `<path d="M13 18.4h1.6l1.2-3 1.6 6 1.6-6 1.2 3H22" fill="none" stroke="${s('grn')}" stroke-width="1.4" stroke-linejoin="round"/>`,
  update: `<circle cx="18" cy="18" r="5.2" fill="${f('blue')}" stroke="${s('blue')}" stroke-width=".8"/><path d="M18 15v4.6M15.8 17.6l2.2 2.4 2.2-2.4" fill="none" stroke="#fff" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>`,
  bolt: `<path d="M19.4 12.4l-4.6 6h3l-1.4 5 5-6.6h-3.2z" fill="${f('yel')}" stroke="${s('yelD')}" stroke-width=".6" stroke-linejoin="round"/>`,
};

// ---- every Material icon the app uses -> [base, arg?] (+ badge) ----
const MAP = {
  computer: 'monitor', monitor: 'monitor', desktop_windows: 'monitor', devices: 'monitor', settings_remote: ['monitor', null, 'remote'], screen_share: ['monitor', null, 'arrow'],
  cast_connected: ['monitor', null, 'remote'], desktop_access_disabled: ['monitor', null, 'no'], monitor_heart: ['monitor', null, 'heart'],
  window: 'window', web_asset: 'window', select_window: 'window', filter_none: 'copy', crop_square: 'square', open_in_new: ['window', null, 'arrow'],
  picture_in_picture_alt: 'pip', fullscreen: 'fullscreen', open_in_full: 'fullscreen', zoom_out_map: 'fullscreen', fullscreen_exit: 'pip', close_fullscreen: 'pip', resize: 'fullscreen', expand: 'arrowsUpDown',
  folder: 'folder', folder_open: 'folderOpen', create_new_folder: ['folder', null, 'plus'], drive_folder_upload: ['folder', null, 'up'], folder_zip: ['folder', null, 'zip'], files: 'copy',
  description: 'doc', article: 'doc', draft: 'doc', upload_file: ['doc', null, 'up'], picture_as_pdf: 'pdf', list_alt: 'list', list: 'list', table: 'table', label: 'tag',
  image: 'image', wallpaper: 'image', add_photo_alternate: ['image', null, 'plus'], hide_image: ['image', null, 'no'], gif: 'gif', movie: 'film',
  music_note: 'music', graphic_eq: ['speaker', null, 'wave'], radio: 'radioTower', title: 'text', text_fields: 'text', function: 'fx', hd: 'hd',
  settings: 'gear', tune: 'sliders', developer_board: 'chip', memory: 'chip', memory_alt: 'chip', hard_drive: 'drive', save: 'floppy', save_as: ['floppy', null, 'plus'], terminal: 'terminal',
  volume_up: 'speaker', volume_down: 'speaker', volume_off: ['speaker', null, 'no'], headphones: 'headphones',
  mic: 'mic', mic_off: ['mic', null, 'no'], record_voice_over: ['person', null, 'wave'], voice_over_off: ['person', null, 'no'], voice_chat: ['chat', null, 'wave'],
  mouse: 'mouse', ads_click: 'ring', arrow_selector_tool: 'cursor', near_me: 'cursor', input: ['keyboard', null, 'arrow'], pan_tool: 'hand', back_hand: 'hand',
  keyboard: 'keyboard', keyboard_command_key: 'keyboard', sports_esports: 'gamepad', person: 'person', person_add: ['person', null, 'plus'],
  chat: 'chat', forum: 'chat2', reply: ['chat', null, 'arrow'], tooltip: 'chat', send: 'mail', forward: ['arrowRight', 'grn'], share: 'mail', attach_file: 'clip',
  shield: 'shield', verified_user: 'shield', shield_person: ['shield', null, 'person'], add_moderator: ['shield', null, 'plus'], enhanced_encryption: 'lock', gavel: 'gavel',
  lan: 'network', link: 'link', person: 'person', group: 'people', badge: 'card',
  content_paste: 'clipboard', content_paste_go: ['clipboard', null, 'arrow'], content_copy: 'copy',
  edit: 'pencil', draw: 'pencil', create: 'pencil', pen_size_2: 'pencil', ink_highlighter: 'marker', colorize: 'dropper', format_color_fill: 'bucket', ink_eraser: 'eraser',
  palette: 'palette', colors: 'palette', contrast: ['sun', null, null], brightness_auto: 'sun', light_mode: 'sun', sunny: 'sun', dark_mode: 'moon',
  zoom_in: 'magnifier', search: 'magnifier', visibility: 'eye', screenshot_monitor: 'camera', crop: 'crop', crop_free: 'crop', crop_landscape: 'crop',
  history: 'clock', progress_activity: 'hourglass', delete: 'bin', delete_sweep: 'bin',
  download: 'arrowDown', downloading: 'arrowDown', deployed_code_update: ['drive', null, 'update'], upload: ['arrowDown', 'blue'], arrow_upward: ['arrowDown', 'blue'],
  call_received: ['arrowDown', 'grn'], call_made: ['arrowRight', 'blue'], north_east: ['arrowRight', 'blue'], arrow_forward: ['arrowRight', 'grn'], arrow_back: ['arrowRight', 'grn'],
  chevron_left: ['arrowRight', 'blue'], arrow_drop_down: ['arrowDown', 'blue'],
  refresh: 'refresh', cached: 'refresh', undo: 'undo', redo: 'undo', shape_line: 'square',
  check: 'check', check_circle: 'okCircle', radio_button_checked: 'radioOn', radio_button_unchecked: 'radioOff',
  close: 'closeX', remove: 'minus', block: 'block', info: 'info', warning: 'warning', error: 'error',
  play_arrow: 'play', stop: 'stop', square: 'square', rectangle: 'square', circle: 'dot',
  call_end: 'phoneEnd', logout: 'logout', speed: 'speed', home: 'home', science: 'flask', star: 'star', power_settings_new: 'power',
};
// these point the other way round
const MIRROR = new Set(['arrow_back', 'chevron_left', 'redo']);
const ROTATE = { upload: 180, arrow_upward: 180, north_east: -45, call_made: -45 };

module.exports = { G, OUT, B, O, MAP, MIRROR, ROTATE };
