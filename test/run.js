'use strict';
// Automatic check of the main things: npm test (from the sources) or npm run test:exe (the built exe).
// Two sessions at the same time, each with two muted copies of Z Admin and their own profiles:
// one goes through the features, the other one loses the internet.
// The user's own copy, its settings, clipboard, Downloads and Start menu are not touched.
const { spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sleep, until, Copy, Network, killAll, soundHelper } = require('./lib');

const APP = path.join(__dirname, '..');
const ELECTRON = require('electron');
const pkg = require('../package.json');

function builtExe() {
  const dir = path.join(APP, 'release');
  const f = fs.existsSync(dir) && fs.readdirSync(dir).find((n) => n.endsWith(`-${pkg.version}.exe`));
  if (!f) throw new Error(`Нет собранного exe версии ${pkg.version}, сначала npm run dist`);
  return path.join(dir, f);
}

const exe = process.argv.includes('--exe') ? builtExe() : null;
const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'zadmin-test-'));
const js = JSON.stringify;
const P = require('../src/shared/protocol');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const assert = (ok, text) => { if (!ok) throw new Error(text); };

const clickText = (label) => `(() => { const b = [...document.querySelectorAll('m3e-button')].find((x) => x.textContent.trim().endsWith(${js(label)}) && !x.disabled); if (b) setTimeout(() => b.click(), 0); return !!b; })()`; // later: the click may close the window
const visible = (id) => `!document.getElementById(${js(id)}).classList.contains('hidden')`;

/** Host, operator and the network between them. */
function session(folder, { slowHost = false } = {}) {
  const dir = path.join(root, folder);
  const host = new Copy('host', dir, { exe, electron: ELECTRON, app: APP });
  const op = new Copy('operator', dir, { exe, electron: ELECTRON, app: APP });
  const network = new Network();
  const frames = () => op.page.ev(`(() => { const v = document.getElementById('remoteVideo'); return v.srcObject && v.videoWidth ? v.getVideoPlaybackQuality().totalVideoFrames : 0; })()`);
  const inSession = () => op.page.ev(`document.body.classList.contains('in-session')`);

  /** The picture moves: at least 10 new frames. */
  async function picture(ms) {
    const first = await until('картинка у оператора', frames, ms);
    await until('новые кадры', async () => (await frames()) > first + 10, 15000);
  }
  const audioPackets = () => op.page.ev(`(async () => { let n = 0; (await window.__pc.getStats()).forEach((s) => { if (s.type === 'inbound-rtp' && s.kind === 'audio') n += s.packetsReceived; }); return n; })()`);

  /** «Разрешить» in the host's confirmation window. */
  async function allowConsent() {
    const w = await host.window((u) => /popup\.html#(?!permission|chat)/.test(u));
    await until('кнопка «Разрешить»', () => w.ev(clickText('Разрешить')));
    w.close();
  }

  async function connect(link, password) {
    await until('кнопка «Подключиться»', () => op.page.ev(`!document.getElementById('btnConnect').disabled`));
    await op.page.ev(`(() => { const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }; set('opLink', ${js(link)}); set('opPassword', ${js(password)}); document.getElementById('btnConnect').click(); })()`);
  }

  let link = '';
  let password = '';

  const start = [
    ['Запуск двух копий', async () => {
      if (exe) { await host.launch(); await op.launch(); } else await Promise.all([host.launch(), op.launch()]); // the exe unpacks itself once
    }, true],

    ['Ссылка и пароль', async () => {
      await host.page.ev(`document.getElementById('btnHostStart').click()`);
      const direct = await until('ссылка', () => host.page.ev(`(${visible('hostReady')}) && /^ws:/.test(document.getElementById('hostLink').textContent.trim()) && document.getElementById('hostLink').textContent.trim()`), 30000);
      password = (await host.page.ev(`document.getElementById('hostPassword').textContent`)).trim();
      link = await network.link(direct);
      await network.wire(host, op);
      if (slowHost) await host.page.ev(`(() => { const md = navigator.mediaDevices, real = md.getUserMedia; md.getUserMedia = async (c) => { md.getUserMedia = real; await new Promise((r) => setTimeout(r, 9000)); return md.getUserMedia(c); }; })()`);
    }, true],
  ];

  const wrongPassword = [
    ['Неверный пароль не пускает', async () => {
      await connect(link, password.startsWith('A') ? password.replace(/^./, 'B') : password.replace(/^./, 'A'));
      await until('отказ', () => op.page.ev(`/парол/i.test(document.getElementById('opStatus').textContent) && document.getElementById('opStatus').classList.contains('error')`));
      assert(!(await inSession()), 'оператор вошёл с неверным паролем');
      assert(!(await host.windows((u) => u.includes('#permission'))).length, 'хосту показан запрос после неверного пароля');
      // an immediate second try is refused too, even with the right password (the host allows one per 1.5 s)
      await connect(link, password);
      await until('защита от перебора', () => op.page.ev(`/Слишком частые/.test(document.getElementById('opStatus').textContent)`));
      await sleep(2000);
    }],
  ];

  const connected = [
    ['Подключение и картинка', async () => {
      await connect(link, password);
      const w = await host.window((u) => u.includes('popup.html#permission'), 15000).catch(async (err) => { throw new Error(`${err.message}; у оператора: ${await op.page.ev(`document.getElementById('opStatus').textContent`)}`); });
      // files on; clipboard and mouse off: both copies share this PC's clipboard and cursor
      await until('права', () => w.ev(`(() => {
        const set = (text, on) => { const l = [...document.querySelectorAll('label.check')].find((x) => x.textContent.includes(text)); if (!l) return false; const c = l.querySelector('m3e-checkbox'); c.checked = on; c.dispatchEvent(new Event('change', { bubbles: true })); return true; };
        return set('Менеджер файлов', true) && set('Общий буфер обмена', false) && set('Удалённое управление', false);
      })()`));
      await sleep(300);
      await w.ev(clickText('Разрешить'));
      w.close();
      if (slowHost) await until('повтор предложения', () => /Оператор повторил предложение/.test(host.log()), 20000);
      await picture(40000);
      await until('сеанс у хоста', () => host.page.ev(visible('hostActive')));
    }, true],
  ];

  const banner = () => host.window((u) => u.includes('banner.html'));
  const saved = () => JSON.parse(fs.readFileSync(path.join(host.dir, 'settings.json'), 'utf8')).hostVoice || {};
  const slide = (id, v) => `(() => { const s = document.getElementById('${id}'); s.querySelector('m3e-slider-thumb').value = ${v}; s.dispatchEvent(new Event('input')); })()`;
  const SILENT = 1e-7;

  const voice = [
    ['Голос слышен в обе стороны', async () => {
      await until('голос пользователя у оператора', async () => (await op.heard('remoteVoice')) > SILENT * 10, 20000);
      await until('голос оператора у пользователя', async () => (await host.heard('hostRemoteVoice')) > SILENT * 10, 20000);
    }],

    ['Микрофон и динамик на красной плашке', async () => {
      const w = await banner();
      await until('кнопки на плашке', () => w.ev(`(${visible('mic')}) && (${visible('speaker')})`));
      assert(await w.ev('document.documentElement.scrollWidth <= innerWidth'), 'плашка не помещается в окно');
      const off = (id) => w.ev(`document.getElementById('${id}').classList.contains('off')`);
      await w.ev(`document.getElementById('mic').click()`);
      await until('микрофон перечёркнут', () => off('mic'));
      await sleep(700);
      const quiet = await op.heard('remoteVoice');
      assert(quiet < SILENT, `оператор слышит выключенный микрофон (${quiet})`);
      assert((await host.heard('hostRemoteVoice')) > SILENT * 10, 'вместе с микрофоном пропал голос оператора');
      assert(saved().micOff === true, 'выключенный микрофон не запомнился');
      await w.ev(`document.getElementById('mic').click()`);
      await until('голос вернулся', async () => (await op.heard('remoteVoice')) > SILENT * 10);
      await w.ev(`document.getElementById('speaker').click()`);
      await until('голос оператора выключен', () => host.page.ev(`document.getElementById('hostRemoteVoice').muted`));
      assert(await off('speaker') && saved().spkOff === true, 'выключенный динамик не запомнился');
      assert((await op.heard('remoteVoice')) > SILENT * 10, 'вместе с динамиком выключился микрофон');
      await w.ev(`document.getElementById('speaker').click()`);
      await until('голос оператора включён', () => host.page.ev(`!document.getElementById('hostRemoteVoice').muted`));
      w.close();
    }],

    ['Громкость до 200 %', async () => {
      // energy grows as the square: twice as loud is four times the energy
      const ways = [[host, 'hostMicVolume', op, 'remoteVoice', 'volVoice'], [op, 'volMic', host, 'hostRemoteVoice', 'hostVoiceVolume']];
      await Promise.all(ways.map(async ([from, mic, to, element, own]) => {
        const at = async (v) => { await from.page.ev(slide(mic, v)); await sleep(700); return to.heard(element, 4000); };
        const beep = await at(200);
        assert(beep < 0.4, `${from.name}: громкий звук на 200 % не сдерживается (${beep})`);
        await from.page.ev('window.__quietMic()'); // the test sound is at full volume already, a quiet one shows the boost
        await sleep(1500);
        const usual = await at(100);
        const loud = await at(200);
        assert(loud > usual * 2.8 && loud < usual * 5, `${from.name}: на 200 % громкость не удвоилась (${usual} и ${loud})`);
        await from.page.ev(slide(mic, 100));
        // above 100 % the voice plays through the booster and the element itself stays silent
        await to.page.ev(slide(own, 200));
        assert(await to.page.ev(`document.getElementById('${element}').muted`), `${to.name}: голос не идёт через усилитель`);
        await to.page.ev(slide(own, 60));
        assert(await to.page.ev(`(() => { const e = document.getElementById('${element}'); return !e.muted && Math.abs(e.volume - 0.6) < 0.01; })()`), `${to.name}: громкость 60 % не встала`);
        await to.page.ev(slide(own, 100));
      }));
      await until('громкость запомнилась', () => saved().mic === 1 && saved().voice === 1);
    }],

    ['Микрофон отключился и вернулся', async () => {
      await Promise.all([[host, op, 'remoteVoice'], [op, host, 'hostRemoteVoice']].map(async ([from, to, element]) => {
        await from.page.ev('window.__unplugMic()');
        await sleep(1500);
        const quiet = await to.heard(element);
        assert(quiet < SILENT, `${from.name}: микрофон отключён, а звук идёт (${quiet})`);
        await from.page.ev('window.__plugMic()');
        await until(`голос снова слышен (${from.name})`, async () => (await to.heard(element)) > SILENT * 10, 20000);
      }));
    }],
  ];

  const features = [
    ['Выключенные права не действуют', async () => {
      const err = await host.page.ev(`window.zadmin.host.clipRead().then(() => '', (e) => e.message)`);
      assert(err, 'буфер обмена доступен без права');
      assert(await op.page.ev(`document.getElementById('tbMouse').disabled`), 'кнопка мыши включена без права');
    }],

    ['Код сверки одинаковый', async () => {
      const a = await host.page.ev('window.zadmin.host.sas()');
      const b = await op.page.ev('window.zadmin.op.sas()');
      assert(a.length === 4 && js(a) === js(b), `${js(a)} и ${js(b)}`);
    }],

    ['Звук компьютера', async () => {
      await until('помощник звука в журнале', () => /Звук компьютера: без звука самого Z Admin/.test(host.log()));
      assert(soundHelper(host), 'помощник звука не запущен');
      const n = await audioPackets();
      await until('пакеты звука', async () => (await audioPackets()) > n + 20);
    }],

    ['Чат в обе стороны', async () => {
      await op.page.ev(`document.getElementById('tbChat').click()`);
      const say = (id, text) => `(() => { const p = document.getElementById(${js(id)}); const i = p.querySelector('.chat-field'); i.value = ${js(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`;
      const has = (id, text) => `[...document.querySelectorAll('#${id} .bubble.theirs .bubble-text')].some((b) => b.textContent === ${js(text)})`;
      await op.page.ev(say('opChat', 'Привет <b>хост</b>'));
      await sleep(500);
      await host.page.ev(`document.getElementById('btnHostChat').click()`);
      const w = await host.window((u) => u.includes('popup.html#chat'));
      await until('сообщение у хоста', () => w.ev(has('popupChat', 'Привет <b>хост</b>')));
      await w.ev(say('popupChat', 'Привет, оператор'));
      await until('сообщение у оператора', () => op.page.ev(has('opChat', 'Привет, оператор')));

      // a file pasted with Ctrl+V: the host downloads it by itself
      await op.page.ev(`(() => {
        const d = new DataTransfer(); d.items.add(new File(['Проверка '.repeat(20000)], 'отчёт.txt', { type: 'text/plain' }));
        const i = document.querySelector('#opChat .chat-field'); i.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
        i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await until('кнопка «Скачать»', () => w.ev(clickText('Скачать')));
      const f = path.join(host.downloads, 'Z Admin', 'отчёт.txt');
      await until('файл из чата', () => fs.existsSync(f) && fs.readFileSync(f, 'utf8') === 'Проверка '.repeat(20000));
      w.close();
      await op.page.ev(`document.getElementById('tbChat').click()`);
    }],

    ['Менеджер файлов', async () => {
      const src = path.join(dir, 'мои файлы');
      const dst = path.join(dir, 'у хоста');
      const back = path.join(dir, 'обратно');
      for (const d of [src, dst, back]) fs.mkdirSync(d);
      fs.writeFileSync(path.join(src, 'фото 1.bin'), crypto.randomBytes(3 * 1024 * 1024 + 17));
      await op.page.ev(`document.getElementById('tb3').click()`);
      const open = (pane, dir) => op.page.ev(`(() => { const i = document.querySelector('#${pane} .fm-path'); i.value = ${js(dir)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
      const pick = (pane) => until('файл в списке', () => op.page.ev(`(() => { const tr = [...document.querySelectorAll('#${pane} tr.item')].find((x) => x.textContent.includes('фото 1.bin')); if (!tr) return false; tr.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); document.querySelector('#${pane} .fm-table').dispatchEvent(new KeyboardEvent('keydown', { key: 'F5', bubbles: true })); return true; })()`));
      await until('панели файлов', () => op.page.ev(`document.querySelectorAll('#fmLocal tr.item').length > 0 && document.querySelectorAll('#fmRemote tr.item').length > 0`));
      const same = (f) => () => fs.existsSync(f) && fs.statSync(f).size === fs.statSync(path.join(src, 'фото 1.bin')).size && sha(f) === sha(path.join(src, 'фото 1.bin'));
      await open('fmLocal', src);
      await open('fmRemote', dst);
      await sleep(700);
      await pick('fmLocal');
      await allowConsent();
      await until('файл у хоста', same(path.join(dst, 'фото 1.bin')), 30000);
      await open('fmLocal', back);
      await sleep(700);
      await pick('fmRemote');
      await allowConsent();
      await until('файл обратно', same(path.join(back, 'фото 1.bin')), 30000);
      await op.page.ev(`document.getElementById('fmClose').click()`);
    }],

    ['Рисование', async () => {
      const draw = async (points) => {
        const send = (type, [x, y], buttons) => op.page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1 });
        await send('mousePressed', points[0], 1);
        for (const p of points.slice(1)) await send('mouseMoved', p, 1);
        await send('mouseReleased', points[points.length - 1], 0);
      };
      const tool = async (name) => { await op.page.ev(`document.querySelector('#drawBar [data-tool="${name}"]').click()`); await sleep(300); };
      const count = (sel) => `(() => { const c = document.querySelector('${sel}'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 60) n++; return n / (c.width * c.height); })()`;
      const mine = () => op.page.ev(count('.draw-layer'));
      const theirs = async () => { let m = 0; for (const w of await host.windows((u) => u.includes('overlay.html'))) { m = Math.max(m, await w.ev(count('#c'))); w.close(); } return m; };
      await op.page.ev(`document.getElementById('fileManager').classList.add('hidden'); document.getElementById('tbDraw').click()`); // hidden: if the step before failed
      await until('панель рисования', () => op.page.ev(visible('drawBar')));
      await sleep(500);
      const r = await op.page.ev(`(() => { const r = document.querySelector('.draw-layer').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; })()`);
      const at = (x, y) => [Math.round(r[0] + r[2] * x), Math.round(r[1] + r[3] * y)];
      await op.page.ev(`(() => { const f = document.getElementById('dbFill'); if (f.selected) f.click(); })()`);
      const color = (c) => op.page.ev(`document.querySelector('#dbColors [data-color="${c}"]').click()`);
      await color('#212121');
      await tool('rect');
      await draw([at(0.35, 0.35), at(0.5, 0.5), at(0.65, 0.65)]);
      const outline = await until('рамка у оператора', mine);
      await until('рамка у хоста', theirs);
      await tool('bucket');
      await color('#ffffff');
      await draw([at(0.5, 0.5)]);
      // a 30 % x 30 % rectangle is 9 % of the screen
      await until('заливка у оператора', async () => (await mine()) > 0.07);
      await until('заливка у хоста', async () => (await theirs()) > 0.07);
      await op.page.ev(`document.getElementById('dbUndo').click()`);
      await until('отмена заливки у обоих', async () => Math.abs((await mine()) - outline) < 0.005 && (await theirs()) < 0.05);
      await op.page.ev(`document.getElementById('dbRedo').click()`);
      await until('возврат заливки у обоих', async () => (await mine()) > 0.07 && (await theirs()) > 0.07);
      // the bucket on a filled area changes its colour, as in Paint; the outline stays as thick as it was
      const share = (sel, c) => `(() => { const c = document.querySelector('${sel}'); if (!c || !c.width) return 0; const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] === 255 && d[i] === ${parseInt(c.slice(1, 3), 16)} && d[i + 1] === ${parseInt(c.slice(3, 5), 16)} && d[i + 2] === ${parseInt(c.slice(5, 7), 16)}) n++; return n / (c.width * c.height); })()`;
      const mineIn = (c) => op.page.ev(share('.draw-layer', c));
      const theirsIn = async (c) => { let m = 0; for (const w of await host.windows((u) => u.includes('overlay.html'))) { m = Math.max(m, await w.ev(share('#c', c))); w.close(); } return m; };
      const black = [await mineIn('#212121'), await theirsIn('#212121')];
      for (const c of ['#2979ff', '#ff3b6b', '#ffffff', '#00c853', '#ffd600', '#7c4dff', '#9e9e9e', '#ff6d00']) {
        await color(c);
        await draw([at(0.5, 0.5)]);
        await until(`перекраска в ${c} у обоих`, async () => (await mineIn(c)) > 0.07 && (await theirsIn(c)) > 0.07, 5000);
      }
      const now = [await mineIn('#212121'), await theirsIn('#212121')];
      assert(now.every((x, i) => x > black[i] * 0.98), `рамка стала тоньше: было ${black}, стало ${now}`);
      await op.page.ev(`document.getElementById('dbUndo').click()`);
      await until('отмена перекраски у обоих', async () => (await mineIn('#9e9e9e')) > 0.07 && (await theirsIn('#9e9e9e')) > 0.07);
      await op.page.ev(`document.getElementById('tbDrawClear').click()`);
      await until('очистка у обоих', async () => (await mine()) === 0 && (await theirs()) === 0);
      await op.page.ev(`document.getElementById('dbClose').click()`);
    }],

    ['Переключатели, обычные и в стиле XP', async () => {
      const chosen = (id) => op.page.ev(`[...document.querySelectorAll('#${id} > m3e-button')].filter((b) => b.selected).map((b) => b.value).join()`);
      const click = (id, v) => op.page.ev(`document.querySelector('#${id} > m3e-button[value="${v}"]').click()`);
      const pick = async (id, v) => { await click(id, v); await until(`${id} = ${v}`, async () => (await chosen(id)) === v, 3000); };
      await op.page.ev(`document.getElementById('tb2').click()`);
      await until('кодировщик', async () => !!(await chosen('encFps')));
      await pick('encFps', '15');
      await pick('encFps', '60');
      await click('encFps', '60'); // the chosen one again: must stay chosen
      await sleep(200);
      assert((await chosen('encFps')) === '60', 'повторный щелчок снял выбор');
      await op.page.ev(`document.querySelector('#thStyle .style-card[data-style="xp"]').click()`);
      const radios = '#encFps + .xp-radios .xp-radio';
      await until('переключатели XP', () => op.page.ev(`document.querySelectorAll('${radios}').length === 4 && getComputedStyle(document.getElementById('encFps')).display === 'none' && document.querySelector('${radios}.on').dataset.value === '60'`));
      assert((await op.page.ev(`document.querySelectorAll('.xp-radios').length === document.querySelectorAll('m3e-button-group').length`)), 'не у всех переключателей есть вид XP');
      await op.page.ev(`document.querySelector('${radios}[data-value="30"]').click()`);
      await until('выбор в XP', async () => (await chosen('encFps')) === '30' && op.page.ev(`[...document.querySelectorAll('${radios}.on')].map((x) => x.dataset.value).join() === '30'`), 3000);
      await op.page.ev(`document.querySelector('#thStyle .style-card[data-style="m3"]').click()`);
      await until('обычный вид', () => op.page.ev(`!document.querySelector('.xp-radios')`));
      assert(await chosen('thScheme') && await chosen('thContrast') && await chosen('thLayout'), 'в оформлении ничего не выбрано');
      await op.page.ev(`document.getElementById('encoderDialog').hide()`);
    }],

    ['Поиск по настройкам', async () => {
      const find = async (q) => {
        await op.page.ev(`(() => { const i = document.getElementById('setSearch'); i.value = ${js(q)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
        return op.page.ev(`[...document.querySelectorAll('#setBody > section')].filter((s) => s.getClientRects().length).map((s) => s.dataset.sec + ':' + [...s.querySelectorAll('.plates > *, .tbh-items > *')].filter((r) => r.getClientRects().length).length).join()`);
      };
      await op.page.ev(`document.getElementById('btnAppSettings').click()`);
      await until('настройки', () => op.page.ev(`!!document.getElementById('setSearch').getClientRects().length`));
      const before = await find('');
      assert(/^\w+:\d+$/.test(before), `без поиска открыт не один раздел: ${before}`);
      for (const [q, want] of [['микрофон', /^sound:3,toolbar:1$/], ['Обои', /^look:5$/], ['обновления', /^general:1,about:1$/], ['контраст', /^look:1$/], ['ыыы', /^$/]]) {
        const got = await find(q);
        assert(want.test(got), `«${q}»: ${got || 'ничего'}`);
      }
      assert(await op.page.ev(`!document.getElementById('setNone').classList.contains('hidden')`), 'нет надписи «Ничего не нашлось»');
      await find('контраст');
      await op.page.ev(`[...document.querySelectorAll('.ss-sec')].find((b) => b.getClientRects().length).click()`);
      const after = await op.page.ev(`[document.getElementById('setSearch').value, document.querySelector('#setNav .active').dataset.sec, document.querySelectorAll('#setBody .ss-off:not(.ss-sec)').length].join()`);
      assert(after === ',look,0', `после перехода в раздел: ${after}`);
      // the plates: 20px outside the group, 5px between the rows; the whole row switches
      const corners = () => op.page.ev(`(() => { const r = [...document.getElementById('thScheme').closest('.plates').children].map((x) => getComputedStyle(x)); return [r[0].borderTopLeftRadius, r[0].borderBottomLeftRadius, r[r.length - 1].borderTopLeftRadius, r[r.length - 1].borderBottomLeftRadius].join(); })()`);
      await until('углы плашек', async () => (await corners()) === '20px,5px,5px,20px', 3000); // they spring back after the search
      const sw = () => op.page.ev(`document.getElementById('labAv1').checked`);
      const was = await sw();
      await op.page.ev(`document.getElementById('labAv1').closest('label').click()`);
      await until('переключение щелчком по плашке', async () => (await sw()) !== was, 3000);
      await op.page.ev(`document.getElementById('labAv1').closest('label').click()`);
      await until('переключение обратно', async () => (await sw()) === was, 3000);
      await op.page.ev(`document.getElementById('appDialog').hide()`);
    }],

    ['Переключение мониторов', async () => {
      // this PC may have one monitor: the list comes from the test, the clicks are only recorded
      const say = (m) => op.page.ev(`window.__control.onmessage({ data: ${js(js(m))} })`);
      const state = () => op.page.ev(`(() => { const b = document.getElementById('tbNextMon'); return b.disabled + ' ' + document.getElementById('tbMonNum').textContent; })()`);
      const real = await op.page.ev(`(() => { const c = window.__control; window.__sent = []; c.send = (t) => { const m = JSON.parse(t); if (m.type === ${js(P.DC_SELECT_SCREEN)}) window.__sent.push(m.id); else RTCDataChannel.prototype.send.call(c, t); }; return document.querySelectorAll('#monitorMenu m3e-menu-item').length; })()`);
      assert(real > 0, 'список мониторов пуст');
      const list = (n) => ({ type: P.DC_SCREENS, screens: ['a', 'b', 'c'].slice(0, n).map((id) => ({ id, name: id, primary: id === 'a', width: 1920, height: 1080 })).concat(n > 1 ? [{ id: 'all', name: 'all', width: 5760, height: 1080 }] : []) });
      const at = (id) => say({ type: P.DC_NOTICE, text: 'тест', screenId: id });
      const next = async () => { await op.page.ev(`document.getElementById('tbNextMon').click()`); return op.page.ev('window.__sent.pop() || ""'); };
      await say(list(1)); await at('a');
      assert(!(await op.page.ev(visible('tbMonitor'))), 'кнопка видна при одном мониторе');
      await say(list(3));
      assert(await op.page.ev(visible('tbMonitor')), 'кнопки нет при трёх мониторах');
      for (const [now, num, then] of [['a', '1', 'b'], ['b', '2', 'c'], ['c', '3', 'a'], ['all', 'Все', 'a']]) {
        await at(now);
        await until(`номер ${num}`, async () => (await state()) === `false ${num}`, 3000);
        const got = await next();
        assert(got === then, `после ${now} ждали ${then}, а выбран ${got}`);
      }
      await op.page.ev(`document.getElementById('tbMonList').click()`);
      await until('список по стрелке', () => op.page.ev(`document.getElementById('monitorMenu').matches(':popover-open') && [...document.querySelectorAll('#monitorMenu > m3e-menu-item-group')].map((g) => g.children.length).join() === '3,1'`), 5000);
      await op.page.ev(`document.querySelectorAll('#monitorMenu m3e-menu-item')[1].click()`);
      await until('выбор из списка', () => op.page.ev(`window.__sent.pop() === 'b'`), 3000);
      await op.page.ev('delete window.__control.send');
    }],

    ['Завершает пользователь', async () => {
      await host.page.ev(`document.getElementById('btnHostEnd').click()`);
      await until('оператор вышел из сеанса', async () => !(await inSession()), 8000);
      await until('оператор видит, кто завершил', () => op.page.ev(`/^Пользователь завершил сеанс/.test(document.getElementById('opStatus').textContent)`), 3000);
      await until('помощник звука закрылся', () => !soundHelper(host), 8000, 800);
    }],
  ];

  const internet = [
    ['Обрыв интернета на 25 секунд', async () => {
      const w = await banner();
      await w.ev(`document.getElementById('mic').click()`); // must still be off in the new connection
      w.close();
      const before = (await host.windows((u) => u.includes('#permission'))).length;
      network.drop();
      const t = Date.now();
      await until('надпись «Нет связи»', () => op.page.ev(`(${visible('stageOverlay')}) && /Нет связи/.test(document.getElementById('stageOverlayText').textContent)`), 25000);
      await sleep(Math.max(0, 25000 - (Date.now() - t)));
      network.restore();
      await until('сеанс снова идёт', () => op.page.ev(`document.body.classList.contains('in-session') && document.getElementById('stageOverlay').classList.contains('hidden')`), 45000);
      await picture(30000);
      assert(before === 0 && !(await host.windows((u) => u.includes('#permission'))).length, 'хосту снова показан запрос разрешения');
    }],

    ['Выключенный микрофон остался выключенным', async () => {
      const quiet = await op.heard('remoteVoice');
      assert(quiet < SILENT, `после обрыва оператор слышит выключенный микрофон (${quiet})`);
      const w = await banner();
      await w.ev(`document.getElementById('mic').click()`);
      w.close();
      await until('голос после включения', async () => (await op.heard('remoteVoice')) > SILENT * 10);
    }],

    ['Завершает оператор', async () => {
      await op.page.ev(`document.getElementById('tbEnd').click()`);
      await until('хост вышел из сеанса', async () => !(await host.page.ev(visible('hostActive'))), 8000);
    }],
  ];

  const logs = [
    ['Нет ошибок в журнале', () => {
      const bad = [host, op].flatMap((c) => c.log().split(/\r?\n/).filter((l) => /\[ошибка|\[окно упало|Uncaught/.test(l)).map((l) => `${c.name}: ${l.slice(0, 200)}`));
      assert(!bad.length, bad.slice(0, 5).join('\n    '));
    }],
  ];

  return {
    features: [...start, ...wrongPassword, ...connected, ...voice, ...features, ...logs],
    internet: [...start, ...connected, ...internet, ...logs],
    network,
  };
}

const shortcut = [
  ['Ярлык в «Пуске»', () => {
    const dir = path.join(root, 'shortcut');
    fs.mkdirSync(dir);
    spawnSync(ELECTRON, [path.join(__dirname, 'shortcut.js'), dir], { stdio: 'ignore', timeout: 30000 });
    const bad = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')).filter((r) => !r.ok);
    assert(!bad.length, bad.map((r) => r.name).join('; '));
  }],
];

/** Runs steps in order; a failed required step skips the rest. Prints the group when it is done. */
async function group(title, steps) {
  const lines = [];
  let failed = 0;
  let stop = false;
  for (const [name, fn, required] of steps) {
    if (stop) { lines.push(`  -   ${name}: пропущено`); failed++; continue; }
    const t = Date.now();
    try {
      await fn();
      lines.push(`  ок  ${name} (${((Date.now() - t) / 1000).toFixed(1)} с)`);
    } catch (err) {
      failed++;
      lines.push(`  НЕТ ${name}: ${err.message}`);
      if (required) stop = true;
    }
  }
  console.log(`\n${title}\n${lines.join('\n')}`);
  return failed;
}

(async () => {
  console.log(exe ? `Проверяю ${path.basename(exe)}` : `Проверяю исходники ${pkg.version}`);
  const t = Date.now();
  const a = session('features');
  const b = session('internet', { slowHost: true }); // this one also has a slow PC
  const failed = (await Promise.all([
    group('Ярлык', shortcut),
    group('Сеанс и функции', a.features),
    group('Обрыв интернета', b.internet),
  ])).reduce((x, y) => x + y, 0);
  a.network.close();
  b.network.close();
  killAll(root);
  const secs = Math.round((Date.now() - t) / 1000);
  if (failed) {
    console.log(`\nНе прошло: ${failed}, ${secs} с. Журналы: ${root}`);
  } else {
    console.log(`\nВсё работает, ${secs} с`);
    await sleep(1500);
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch { console.log(`Временная папка осталась: ${root}`); }
  }
  process.exit(failed ? 1 : 0);
})();
