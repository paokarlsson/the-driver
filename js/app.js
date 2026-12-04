// The Driver – shell: Start/Stop dial and the info dialog.
// Sensors, scoring and the voice come next.

const dial = document.getElementById('dial');
const startBtn = document.getElementById('start-btn');
const label = startBtn.querySelector('.label');
const statusEl = document.getElementById('status');
const sweep = document.querySelector('.sweep circle');
const infoBtn = document.getElementById('info-btn');
const infoDlg = document.getElementById('info');

// Bezel: 60 ticks like a watch, longer every fifth.
const NS = 'http://www.w3.org/2000/svg';
const ticks = document.getElementById('ticks');
for (let i = 0; i < 60; i++) {
  const major = i % 5 === 0;
  const a = (i / 60) * Math.PI * 2;
  const r1 = major ? 88 : 91, r2 = 96;
  const l = document.createElementNS(NS, 'line');
  l.setAttribute('x1', 100 + r1 * Math.sin(a));
  l.setAttribute('y1', 100 - r1 * Math.cos(a));
  l.setAttribute('x2', 100 + r2 * Math.sin(a));
  l.setAttribute('y2', 100 - r2 * Math.cos(a));
  if (major) l.classList.add('major');
  ticks.appendChild(l);
}

let startedAt = null;
let raf = null;

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function tick() {
  const ms = Date.now() - startedAt;
  statusEl.textContent = fmt(ms);
  // The sweep goes round once a minute, like a second hand.
  const p = ((ms / 1000) % 60) / 60 * 100;
  sweep.style.strokeDasharray = `${p} ${100 - p}`;
  raf = requestAnimationFrame(tick);
}

function start() {
  startedAt = Date.now();
  label.textContent = 'Stop';
  dial.classList.add('running');
  navigator.vibrate?.(30);
  tick();
}

function stop() {
  cancelAnimationFrame(raf);
  const took = fmt(Date.now() - startedAt);
  startedAt = null;
  label.textContent = 'Start';
  dial.classList.remove('running');
  sweep.style.strokeDasharray = '0 100';
  navigator.vibrate?.([20, 60, 20]);
  statusEl.innerHTML = `${took}<small>Noted.</small>`;
}

startBtn.addEventListener('click', () => (startedAt ? stop() : start()));
infoBtn.addEventListener('click', () => infoDlg.showModal());
infoDlg.addEventListener('click', (e) => { if (e.target === infoDlg) infoDlg.close(); });
