// The Driver – Start/Stop dial, sensors, the Countess's voice and the info dialog.
import { requestMotionPermission, watchGps, watchMotion, keepAwake } from './sensors.js';
import { RawRecorder, persistStorage } from './rawstore.js';
import { Trip } from './trip.js';
import { Voice } from './voice.js';
import { voiceUrl } from './config.js';
import { canListen, listenForName } from './name.js';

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
const KEY_NAME = 'thedriver.name';
const KEY_DRIVES = 'thedriver.drives';   // real drives (≥ 1 km): unlocks her backstory
const KEY_NAME_ASKED = 'thedriver.nameAsked';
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

// What she last said is shown under the timer for a while.
let said = null;  // {text, until}
const voice = new Voice({
  url: voiceUrl(),
  onLine: ({ text }) => { said = { text, until: Date.now() + Math.max(5000, text.length * 90) }; if (!run) setStatus(lastTook || '', text); },
});
let lastTook = null;
const EVENT_KINDS = ['hardBrake', 'hardAccel', 'hardCorner'];
const JAB_MIN_S = 240, JAB_MAX_S = 420;
const CALL_MIN_S = 600, CALL_MAX_S = 1200;   // her phone rings once, 10–20 driving minutes in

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
  if (said && Date.now() < said.until) sub = said.text;
  else if (run.error) sub = run.error;
  else if (noMotion) sub = run.motionDenied ? 'Motion sensors not allowed' : 'No motion sensors';
  else if (!run.gpsOk) sub = 'Finding GPS…';
  else sub = `${Math.round(n.kmh)} km/h`;
  setStatus(fmt(ms), sub);
  run.raf = requestAnimationFrame(tick);
}

function onEvent(e) {
  console.info('[the-driver]', e.type, e);
  if (!run) return;
  run.events.push(e);
  run.lastEventAt = Date.now();
  navigator.vibrate?.(15);
  dial.classList.remove('flash');
  void dial.offsetWidth;   // restart the animation
  dial.classList.add('flash');
  voice.react(e.type);
}

function onStyle(c) {
  console.info('[the-driver] style', c.change);
  if (!run) return;
  voice.live(c.change, { ...who(), trip: run.trip.summary() });
}

/** Once per drive, during a quiet stretch, her phone rings. */
function checkCall() {
  if (!run || run.called || !voice.enabled) return;
  const quiet = Date.now() - (run.lastEventAt || 0) > 45000;
  if (run.trip.stats.movingS < run.callAt || !quiet || voice.playing || run.trip.v < 3) return;
  run.called = true;
  console.info('[the-driver] phone call');
  voice.live('phoneCall', { ...who(), trip: run.trip.summary() }, { before: () => voice.ring() });
}

/** Now and then, when nothing has happened for a while, she has a remark. */
function scheduleJab() {
  const s = JAB_MIN_S + Math.random() * (JAB_MAX_S - JAB_MIN_S);
  run.jabTimer = setTimeout(() => {
    if (!run) return;
    const quiet = Date.now() - (run.lastEventAt || 0) > 60000;
    if (quiet && run.trip.v > 3) voice.live('jab', { ...who(), trip: run.trip.summary() });
    scheduleJab();
  }, s * 1000);
}

const tripsBefore = () => Number(load(KEY_DRIVES, 0)) || 0;
/** Sent with every live line. */
const who = () => ({ driverName: load(KEY_NAME, null) || undefined, tripsBefore: tripsBefore() });

/** First drive: she asks your name, then greets you (by the wrong one). */
async function greet() {
  const ask = voice.enabled && canListen() && !load(KEY_NAME, null) && !load(KEY_NAME_ASKED, false);
  if (ask) {
    save(KEY_NAME_ASKED, true);
    await voice.sayAndWait('askName');
    if (!run) return;
    const name = await listenForName();
    if (!run) return;
    if (name) { save(KEY_NAME, name); console.info('[the-driver] name heard:', name); }
    else await voice.sayAndWait('noName');
    if (!run) return;
  }
  voice.live('greeting', who(), { priority: true });
}

async function start() {
  // iPhone only allows audio and the motion prompt straight from a tap, so they go first.
  voice.unlock();
  const perm = await requestMotionPermission();
  const trip = new Trip({ saved: load(KEY_AXES, null), onEvent, onStyle });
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
  said = null;
  tick();

  voice.tripsBefore = tripsBefore();
  greet();
  [...EVENT_KINDS, 'calmer', 'wilder', 'jab'].forEach(k => voice.prefetch(k));
  scheduleJab();
  run.callAt = CALL_MIN_S + Math.random() * (CALL_MAX_S - CALL_MIN_S);
  run.callTimer = setInterval(checkCall, 10000);
}

async function stop() {
  const r = run;
  run = null;
  cancelAnimationFrame(r.raf);
  clearTimeout(r.jabTimer);
  clearInterval(r.callTimer);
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
  lastTook = took;
  setStatus(took, summary.distanceKm > 0 ? `${summary.distanceKm} km. Noted.` : 'Noted.');
  voice.reset();
  voice.prefetch('verdict');
  voice.live('verdict', { ...who(), trip: summary }, { priority: true });
  if (summary.distanceKm >= 1) save(KEY_DRIVES, tripsBefore() + 1);
  await r.raw.close();
}

startBtn.addEventListener('click', async () => {
  if (busy) return;
  busy = true;
  try { await (run ? stop() : start()); }
  catch (e) { console.error(e); setStatus('', e.message || 'Something went wrong'); }
  finally { busy = false; }
});
const forgetBtn = document.getElementById('forget-btn');
function showForget() { forgetBtn.hidden = !load(KEY_NAME, null) && !load(KEY_NAME_ASKED, false); }
forgetBtn.addEventListener('click', () => {
  localStorage.removeItem(KEY_NAME);
  localStorage.removeItem(KEY_NAME_ASKED);
  forgetBtn.textContent = 'Forgotten.';
  setTimeout(() => { forgetBtn.textContent = 'Forget my name'; showForget(); }, 1500);
});
infoBtn.addEventListener('click', () => { showForget(); infoDlg.showModal(); });
infoDlg.addEventListener('click', (e) => { if (e.target === infoDlg) infoDlg.close(); });

// For the curious colleague with devtools open.
window.theDriver = {
  trips: () => load(KEY_TRIPS, []),
  current: () => run?.trip.summary(),
  // For demos: make her phone ring now.
  call: () => { if (run) { run.callAt = 0; run.called = false; run.lastEventAt = 0; run.trip.meter.v = Math.max(run.trip.meter.v, 5); checkCall(); } },
};
