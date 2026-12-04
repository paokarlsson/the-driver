// The Driver – Start/Stop dial, sensors and the info dialog.
// The Countess's voice comes next; for now driving events go to the console
// and into the trip summary.
import { requestMotionPermission, watchGps, watchMotion, keepAwake } from './sensors.js';
import { RawRecorder, persistStorage } from './rawstore.js';
import { Trip } from './trip.js';

const dial = document.getElementById('dial');
const startBtn = document.getElementById('start-btn');
const label = startBtn.querySelector('.label');
const statusEl = document.getElementById('status');
const sweep = document.querySelector('.sweep circle');
const gdot = document.getElementById('gdot');
const infoBtn = document.getElementById('info-btn');
const infoDlg = document.getElementById('info');

const KEY_AXES = 'thedriver.axes';
const KEY_TRIPS = 'thedriver.trips';
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* full or blocked */ } };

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

let run = null;   // {startedAt, trip, raw, stops: [], raf, gpsOk, error}
let busy = false;

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function setStatus(main, sub = '') {
  statusEl.innerHTML = '';
  statusEl.append(main);
  if (sub) { const s = document.createElement('small'); s.textContent = sub; statusEl.append(s); }
}

// G-force dot inside the dial: 0.5 g reaches the edge of the button.
const G_EDGE = 0.5;
function drawDot(lonG, side) {
  const r = startBtn.clientWidth / 2 * 0.82;
  let x = (side / G_EDGE) * r, y = (lonG / G_EDGE) * r;
  const d = Math.hypot(x, y);
  if (d > r) { x *= r / d; y *= r / d; }
  gdot.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
}

function tick() {
  const ms = Date.now() - run.startedAt;
  const p = ((ms / 1000) % 60) / 60 * 100;
  sweep.style.strokeDasharray = `${p} ${100 - p}`;
  const n = run.trip.now();
  drawDot(n.lonG, n.side);
  let sub;
  // Some browsers answer the permission question oddly, so judge by whether data arrives.
  const noMotion = ms > 3000 && run.trip.motionCount === 0;
  if (run.error) sub = run.error;
  else if (noMotion) sub = run.motionDenied ? 'Motion sensors not allowed' : 'No motion sensors';
  else if (!run.gpsOk) sub = 'Finding GPS…';
  else sub = `${Math.round(n.kmh)} km/h`;
  setStatus(fmt(ms), sub);
  run.raf = requestAnimationFrame(tick);
}

function onEvent(e) {
  console.info('[the-driver]', e.type, e);
  run?.events.push(e);
  navigator.vibrate?.(15);
  dial.classList.remove('flash');
  void dial.offsetWidth;   // restart the animation
  dial.classList.add('flash');
}

async function start() {
  // iPhone only allows the motion prompt straight from a tap, so it goes first.
  const perm = await requestMotionPermission();
  const trip = new Trip({ saved: load(KEY_AXES, null), onEvent });
  const logId = `trip-${new Date().toISOString()}`;
  run = { startedAt: Date.now(), trip, raw: new RawRecorder(logId), logId, events: [], stops: [], gpsOk: false, error: null };
  run.motionDenied = perm.motion !== 'granted';

  run.stops.push(watchGps(
    obs => { run.gpsOk = true; if (run.error === 'No GPS fix right now') run.error = null; run.raw.addGps(obs); trip.addGps(obs); },
    err => { run.error = err.message === 'Platsbehörighet nekades' ? 'Location not allowed' : 'No GPS fix right now'; },
  ));
  run.stops.push(watchMotion(m => { run.raw.addMotion(m); trip.addMotion(m); }));
  run.stops.push(keepAwake());
  persistStorage();

  label.textContent = 'Stop';
  dial.classList.add('running');
  navigator.vibrate?.(30);
  tick();
}

async function stop() {
  const r = run;
  run = null;
  cancelAnimationFrame(r.raf);
  r.stops.forEach(f => f());
  const took = fmt(Date.now() - r.startedAt);
  const summary = r.trip.summary();
  const axes = r.trip.axes();
  if (axes.fwd || axes.axis) save(KEY_AXES, { ...load(KEY_AXES, {}), ...Object.fromEntries(Object.entries(axes).filter(([, v]) => v != null)) });
  const trips = load(KEY_TRIPS, []);
  trips.unshift({ id: r.logId, date: new Date(r.startedAt).toISOString(), duration: took, ...summary, events: r.events });
  save(KEY_TRIPS, trips.slice(0, 30));
  console.info('[the-driver] summary', summary);

  label.textContent = 'Start';
  dial.classList.remove('running');
  sweep.style.strokeDasharray = '0 100';
  gdot.style.transform = '';
  navigator.vibrate?.([20, 60, 20]);
  setStatus(took, summary.distanceKm > 0 ? `${summary.distanceKm} km. Noted.` : 'Noted.');
  await r.raw.close();
}

startBtn.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  try { await (run ? stop() : start()); }
  catch (e) { console.error(e); setStatus('', e.message || 'Something went wrong'); }
  finally { busy = false; }
});
infoBtn.addEventListener('click', () => infoDlg.showModal());
infoDlg.addEventListener('click', (e) => { if (e.target === infoDlg) infoDlg.close(); });

// For the curious colleague with devtools open.
window.theDriver = { trips: () => load(KEY_TRIPS, []), current: () => run?.trip.summary() };
