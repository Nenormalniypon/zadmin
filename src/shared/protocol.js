/**
 * Shared constants used by the main process and both renderer roles.
 */
module.exports = {
  // --- signaling (operator <-> host signaling server, main process only) ---
  WS_HELLO: 'hello',
  WS_JOIN: 'join',
  WS_JOIN_OK: 'join_ok',
  WS_JOIN_REJECTED: 'join_rejected',
  WS_PERMISSION_RESPONSE: 'permission_response',
  WS_SIGNAL: 'signal',

  // --- permissions the host can grant ---
  PERMS: ['view_screen', 'control_input', 'force_control', 'file_manager', 'clipboard', 'voice_chat', 'system_audio', 'draw', 'pointer', 'ghost', 'screenshot'],
  // rights the operator may ask for later in a running session (voice and computer sound renegotiate WebRTC)
  LATER_PERMS: ['control_input', 'force_control', 'file_manager', 'clipboard', 'voice_chat', 'system_audio', 'draw', 'pointer', 'ghost', 'screenshot'],
  // what 0.5.2 and older could ask for later (an older host ignores everything else)
  LATER_PERMS_OLD: ['control_input', 'file_manager', 'clipboard'],
  // rights added in 0.5.3. Versions before that don't send them: drawing, the pointer and the blue cursor
  // came with "view screen", and the mouse was always paused while the host moved theirs.
  // Screenshots came with "view screen" before 0.5.6.
  IMPLIED_PERMS: { draw: 'view_screen', pointer: 'view_screen', ghost: 'view_screen', screenshot: 'view_screen', force_control: null },
  // rights that only make sense together with another one
  PERM_NEEDS: { control_input: 'view_screen', force_control: 'control_input', draw: 'view_screen', pointer: 'view_screen', ghost: 'view_screen', screenshot: 'view_screen' },
  PERM_LABELS: {
    view_screen: 'Просмотр экрана',
    control_input: 'Удалённое управление',
    force_control: 'Управление, даже когда пользователь двигает мышь',
    file_manager: 'Менеджер файлов',
    clipboard: 'Буфер обмена',
    voice_chat: 'Голосовой чат',
    system_audio: 'Звук компьютера',
    draw: 'Рисование на экране',
    pointer: 'Указка',
    ghost: 'Курсор оператора',
    screenshot: 'Скриншоты',
  },

  // --- 'control' DataChannel, operator -> host ---
  DC_MOUSE_MOVE: 'mouse_move',     // { x, y } normalized 0..1 on the captured monitor
  DC_MOUSE_REL: 'mouse_rel',       // { dx, dy } raw deltas (pointer lock / games)
  DC_MOUSE_DOWN: 'mouse_down',     // { button }
  DC_MOUSE_UP: 'mouse_up',
  DC_MOUSE_WHEEL: 'mouse_wheel',   // { dx, dy }
  DC_KEY_DOWN: 'key_down',         // { code } KeyboardEvent.code -> scan code on the host
  DC_KEY_UP: 'key_up',
  DC_RELEASE_ALL: 'release_all',   // operator window lost focus
  DC_SCREENS_LIST: 'screens_list',       // button 5 ▾
  DC_SELECT_SCREEN: 'select_screen',     // { id }
  DC_VIDEO_PAUSE: 'video_pause',         // button 5 { value }
  DC_AUDIO_PAUSE: 'audio_pause',         // button 4 { value }
  DC_ENCODER: 'encoder',                 // button 2 { fps, kbps, scale, prefer }
  DC_PERM_REQUEST: 'perm_request',       // { perms: [...] } ask the host for more rights
  DC_DRAW_ALLOW: 'draw_allow',           // { value } host user may draw too
  DC_SYSINFO_REQ: 'sysinfo_req',         // "Сведения о ПК"
  DC_PROCS_REQ: 'procs_req',             // process list
  DC_PROC_KILL: 'proc_kill',             // { pid } host user confirms
  DC_WINDOWS_LIST: 'windows_list',       // experimental "Только игра": windows to choose from
  DC_CLIP_SET_FILES: 'clip_set_files',   // { names } files just uploaded to the host clip folder -> host clipboard
  DC_SHOT: 'shot',                       // { w, h } the operator took a screenshot: the host user is told
  DC_PEER_INFO: 'peer_info',            // { version, build } the operator's Z Admin (the host sends its own in DC_HOST_INFO)

  // --- 'control' DataChannel, both directions ---
  DC_CHAT: 'chat',                       // { text }
  DC_CLIP: 'clip',                       // { text } clipboard sync
  DC_CLIP_IMG: 'clip_img',               // { id, i, n, data } clipboard image (PNG data URL) in parts
  DC_DRAW: 'draw',                       // { sid, pts: [[x,y]...], color, w, end }
  DC_DRAW_CLEAR: 'draw_clear',
  DC_GHOST: 'ghost',                     // { x, y } 0..1 or { hide: true }: the operator's blue cursor on the host screen
  DC_POINT: 'point',                     // { x, y } 0..1: the operator points at a spot (a ring shows there)

  // --- 'control' DataChannel, host -> operator ---
  DC_HOST_INFO: 'host_info',
  DC_SCREENS: 'screens',
  DC_NOTICE: 'notice',
  DC_GRANT: 'grant',                     // { granted } rights changed during the session
  DC_HOST_STATS: 'host_stats',           // { encoder, hw }
  DC_TAKEOVER: 'takeover',               // the host user moved their own mouse
  DC_SYSINFO: 'sysinfo',                 // { info }
  DC_PROCS: 'procs',                     // { list }
  DC_WINDOWS: 'windows',                 // { windows }
  DC_CLIP_FILES: 'clip_files',           // { items: [{ path, name, size, isDir }] } the host copied files
  DC_CLIP_DIR: 'clip_dir',               // { path } where the operator may upload files for the host clipboard
  DC_CLIP_SET_FILES_OK: 'clip_set_files_ok', // { ok }

  // --- 'files' DataChannel RPC ops (operator -> host) ---
  FM_OPS: ['roots', 'list', 'authorize', 'openRead', 'read', 'close', 'openWrite', 'write', 'finishWrite', 'abortWrite', 'mkdir', 'rename', 'trash'],

  // --- encoder presets (operator chooses on connect / button 2) ---
  PRESETS: {
    game: { label: 'Игры, 60 FPS', fps: 60, kbps: 12000, scale: 1, prefer: 'motion', codec: 'auto' },
    desktop: { label: 'Рабочий стол', fps: 30, kbps: 4000, scale: 1, prefer: 'balanced', codec: 'auto' },
    slow: { label: 'Медленная сеть (до 1 Мбит/с)', fps: 15, kbps: 800, scale: 2, prefer: 'detail', codec: 'auto' },
  },

  /**
   * A grant as booleans for every right. Rights an older peer doesn't know get their old meaning
   * (IMPLIED_PERMS), rights whose base right is off are off (PERM_NEEDS).
   */
  normalizeGrant(g) {
    const P = module.exports;
    const src = g && typeof g === 'object' ? g : {};
    const out = {};
    for (const k of P.PERMS) {
      if (src[k] === undefined && k in P.IMPLIED_PERMS) out[k] = P.IMPLIED_PERMS[k] ? src[P.IMPLIED_PERMS[k]] === true : false;
      else out[k] = src[k] === true;
    }
    return P.applyNeeds(out);
  },
  /**
   * Warning text when the other side runs another Z Admin, or null. `who` in the genitive case
   * ("пользователя", "оператора"). An older peer sends no build: then only the version is compared.
   */
  peerMismatch(mine, theirs, who) {
    if (!mine || !theirs || typeof theirs.version !== 'string' || !theirs.version) return null;
    const v = theirs.version.slice(0, 20);
    if (v !== mine.version) {
      return `У ${who} другая версия Z Admin: ${v}, у вас ${mine.version}. Лучше обновиться обоим.`;
    }
    const b = typeof theirs.build === 'string' ? theirs.build.slice(0, 64) : '';
    const real = (x) => x && x !== 'dev' && x !== 'unknown';
    if (real(b) && real(mine.build) && b !== mine.build) {
      return `У ${who} та же версия ${v}, но другая сборка. Возможно, программа изменена: скачивайте Z Admin только с GitHub или с сайта.`;
    }
    return null;
  },
  /** "1 файл, 2 файла, 5 файлов": plural(n, 'файл', 'файла', 'файлов') */
  plural(n, one, few, many) {
    const a = Math.abs(n) % 100;
    const b = a % 10;
    return `${n} ${a > 10 && a < 20 ? many : b === 1 ? one : b > 1 && b < 5 ? few : many}`;
  },
  applyNeeds(g) {
    const P = module.exports;
    // view_screen first, then control_input, then what hangs on them
    for (const k of ['control_input', 'force_control', 'draw', 'pointer', 'ghost', 'screenshot']) if (!g[P.PERM_NEEDS[k]]) g[k] = false;
    return g;
  },
};
