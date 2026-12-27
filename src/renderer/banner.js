'use strict';
const full = document.getElementById('full');
const mini = document.getElementById('mini');
let busy = false;
let soundsOn = true;

// ---- small UI sounds (same voice as the main window) ----
let ctx = null;
function tone({ f0, f1, dur, gain, type = 'sine' }) {
  if (!soundsOn) return;
  try {
    ctx = ctx || new AudioContext();
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  } catch { /* no audio device */ }
}
const hoverSound = () => tone({ f0: 2100, f1: 1700, dur: 0.035, gain: 0.03, type: 'triangle' });
const clickSound = () => tone({ f0: 720, f1: 320, dur: 0.07, gain: 0.11 });
for (const b of document.querySelectorAll('button')) {
  b.addEventListener('pointerenter', hoverSound);
  b.addEventListener('pointerdown', clickSound);
}

function swap(hide, show) {
  return new Promise((resolve) => {
    hide.classList.add('leave');
    setTimeout(() => {
      hide.classList.add('hidden');
      hide.classList.remove('leave');
      show.classList.remove('hidden');
      show.classList.add('enter');
      setTimeout(() => { show.classList.remove('enter'); resolve(); }, 260);
    }, 140);
  });
}

document.getElementById('end').addEventListener('click', () => window.banner.end());
document.getElementById('chat').addEventListener('click', () => window.banner.chat());
document.getElementById('pen').addEventListener('click', () => window.banner.pen());
document.getElementById('mic').addEventListener('click', () => window.banner.voice('mic'));
document.getElementById('speaker').addEventListener('click', () => window.banner.voice('speaker'));
function voiceButton(id, shown, off, on, offText) {
  const b = document.getElementById(id);
  b.classList.toggle('hidden', !shown);
  b.classList.toggle('off', !!off);
  b.title = off ? offText : on;
  b.setAttribute('aria-pressed', String(!!off));
}
window.banner.onState(({ drawAllowed, pen, unread, voice, micOff, spkOff }) => {
  voiceButton('mic', voice, micOff, 'Выключить мой микрофон: оператор не будет вас слышать', 'Мой микрофон выключен. Включить');
  voiceButton('speaker', voice, spkOff, 'Не слышать оператора', 'Вы не слышите оператора. Включить его голос');
  const p = document.getElementById('pen');
  p.classList.toggle('hidden', !drawAllowed);
  p.classList.toggle('on', !!pen);
  const u = document.getElementById('unread');
  u.textContent = unread > 9 ? '9+' : String(unread || 0);
  u.classList.toggle('hidden', !unread);
  document.getElementById('chat').classList.toggle('ping', !!unread);
});
document.getElementById('collapse').addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  const anim = swap(full, mini);
  await new Promise((r) => setTimeout(r, 90));
  await window.banner.collapse(true);
  await anim;
  busy = false;
});
document.getElementById('expand').addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  mini.classList.add('leave');
  await window.banner.collapse(false);
  await swap(mini, full);
  busy = false;
});
window.banner.onInfo(({ operatorId, sounds }) => {
  soundsOn = sounds !== false;
  document.getElementById('who').textContent = 'Подключён оператор ID ' + operatorId;
});
