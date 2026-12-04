// The Driver – first shell: Start/Stop and the info dialog.
// Sensors, scoring and the Countess's voice come next.

const startBtn = document.getElementById('start-btn');
const statusEl = document.getElementById('status');
const infoBtn = document.getElementById('info-btn');
const infoDlg = document.getElementById('info');

let startedAt = null;
let timer = null;

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function start() {
  startedAt = Date.now();
  startBtn.textContent = 'Stop';
  startBtn.classList.add('running');
  statusEl.textContent = '0:00';
  timer = setInterval(() => { statusEl.textContent = fmt(Date.now() - startedAt); }, 1000);
}

function stop() {
  clearInterval(timer);
  const took = fmt(Date.now() - startedAt);
  startedAt = null;
  startBtn.textContent = 'Start';
  startBtn.classList.remove('running');
  statusEl.textContent = `${took}. She was not impressed.`;
}

startBtn.addEventListener('click', () => (startedAt ? stop() : start()));
infoBtn.addEventListener('click', () => infoDlg.showModal());
infoDlg.addEventListener('click', (e) => { if (e.target === infoDlg) infoDlg.close(); });
