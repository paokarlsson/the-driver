// The Driver – Start/Stop dial, sensors, the Countess's voice and the info dialog.
import { requestMotionPermission, watchGps, watchMotion, keepAwake } from './sensors.js';
import { RawRecorder, persistStorage, readRaw, listRaw } from './rawstore.js';
import { Trip } from './trip.js';
import { Voice } from './voice.js';
import { voiceUrl } from './config.js';
import { cleanTypedName } from './name.js';
import { LimitMap } from './limits.js';
import { buildExport, toJson, exportFileName, logLabel } from './export.js';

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
const KEY_MEMORY = 'thedriver.memory';   // some of what she said on earlier drives, for her foggy memory
const KEY_NAME_ASKED = 'thedriver.nameAsked';
const KEY_NAME_NEW = 'thedriver.nameNew';     // name just written down: she reads it out (wrongly) at the next greeting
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

// The drive's journal: what the app decided and what she said, with the time
// in seconds since Start. It is saved with the raw recording and exported
// under the i. It stays open after Stop so that the verdict is in it too.
const VERSION = new URL(import.meta.url).searchParams.get('v') || 'dev';
let journalOf = null;   // {raw, t0, entries} of the drive in progress or just finished
function journal(k, data = {}) {
  if (!journalOf) return;
  const e = { t: Math.round((Date.now() - journalOf.t0) / 100) / 10, k, ...data };
  journalOf.entries.push(e);
  journalOf.raw.addLog(e);
}

// What she last said is shown under the timer for a while.
let said = null;  // {text, until}
const voice = new Voice({
  url: voiceUrl(),
  onLine: ({ text, kind }) => { said = { text, until: Date.now() + Math.max(5000, text.length * 90) }; if (!run) setStatus(text); remember(text, kind); },
  onLog: e => journal('voice', e),
});
const EVENT_KINDS = ['hardBrake', 'hardAccel', 'hardCorner', 'speeding'];
const JAB_MIN_S = 240, JAB_MAX_S = 420;
const JAB_RETRY_S = 20;                      // standing still when a remark was due: try again soon
const BEAT_S = 30;                           // how often the journal notes that the app is alive
const CALL_MIN_S = 600, CALL_MAX_S = 1200;   // her phone rings once, 10–20 driving minutes in

function fmt(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

function setStatus(text = '') {
  statusEl.textContent = text;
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
  let text = '';
  // Some browsers answer the permission question oddly, so judge by whether data arrives.
  const noMotion = ms > 3000 && run.trip.motionCount === 0;
  if (said && Date.now() < said.until) text = said.text;
  else if (run.error) text = run.error;
  else if (noMotion) text = run.motionDenied ? 'Motion sensors not allowed' : 'No motion sensors';
  else if (!run.gpsOk) text = 'Finding GPS…';
  else if (run.screenMayLock) text = 'Keep the screen on. She dozes off when it locks.';
  if (statusEl.textContent !== text) setStatus(text);
  run.raf = requestAnimationFrame(tick);
}

function onEvent(e) {
  console.info('[the-driver]', e.type, e);
  if (!run) return;
  run.events.push(e);
  journal('event', { type: e.type, g: e.g, kmh: e.kmh, limit: e.limit, over: e.over });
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
  journal('style', { change: c.change });
  voice.live(c.change, { ...who(), trip: run.trip.summary() });
}

/** Once per drive, during a quiet stretch, her phone rings. */
function checkCall() {
  if (!run || run.called || !voice.enabled) return;
  const quiet = Date.now() - (run.lastEventAt || 0) > 45000;
  if (run.trip.stats.movingS < run.callAt || !quiet || voice.playing || run.trip.v < 3) return;
  run.called = true;
  console.info('[the-driver] phone call');
  journal('call');
  voice.live('phoneCall', { ...who(), trip: run.trip.summary() }, { before: () => voice.ring() });
}

/**
 * Now and then, when nothing has happened for a while, she has a remark.
 * If the car is standing still just then, she tries again shortly instead of
 * waiting another few minutes.
 */
function scheduleJab(s = JAB_MIN_S + Math.random() * (JAB_MAX_S - JAB_MIN_S)) {
  run.jabTimer = setTimeout(() => {
    if (!run) return;
    const quiet = Date.now() - (run.lastEventAt || 0) > 60000;
    const still = run.trip.v <= 3;
    const skipped = !quiet ? 'recent event' : still ? 'standing still' : voice.playing ? 'talking' : undefined;
    if (!skipped || skipped !== run.jabSkipped) journal('jab', { skipped });   // a long wait at a standstill is noted once
    run.jabSkipped = skipped;
    if (!skipped) voice.live('jab', { ...who(), trip: run.trip.summary() });
    scheduleJab(quiet && still ? JAB_RETRY_S : undefined);
  }, s * 1000);
}

/** Every half minute the journal notes how things stand. Missing beats mean the phone had put the app to sleep. */
function beat() {
  if (!run) return;
  const st = run.trip.stats;
  journal('beat', {
    kmh: Math.round(run.trip.v * 3.6), movingS: Math.round(st.movingS), km: Math.round(st.distanceM / 100) / 10,
    gps: run.trip.gpsCount, motion: run.trip.motionCount, limit: run.limit ?? null,
    style: run.trip.style, talking: voice.playing, page: document.visibilityState,
  });
}

const tripsBefore = () => Number(load(KEY_DRIVES, 0)) || 0;
/** Sent with every live line. */
const who = () => ({ driverName: load(KEY_NAME, null) || undefined, tripsBefore: tripsBefore(), earlierDriveLine: fromAnEarlierDrive() });

/** Keeps her last 40 spoken lines, marked with the drive they were said on. */
function remember(text, kind) {
  if (voice.tripSeed === undefined || kind === 'askName' || kind === 'noName') return;
  save(KEY_MEMORY, [...load(KEY_MEMORY, []), { trip: voice.tripSeed, kind, text }].slice(-40));
}

/** Something she said on an earlier drive (often the last verdict), or nothing. */
function fromAnEarlierDrive() {
  const past = load(KEY_MEMORY, []).filter(m => m && m.trip !== voice.tripSeed && typeof m.text === 'string');
  if (!past.length || Math.random() < 0.5) return undefined;
  const verdicts = past.filter(m => m.kind === 'verdict');
  const pool = verdicts.length && Math.random() < 0.5 ? verdicts.slice(-1) : past;
  return pool[Math.floor(Math.random() * pool.length)].text;
}

/** Greets the driver; if they would not give a name, she remarks on it first. */
async function greet() {
  if (run?.skippedName) { await voice.sayAndWait('noName'); if (!run) return; }
  const nameNew = load(KEY_NAME_NEW, false) || undefined;
  localStorage.removeItem(KEY_NAME_NEW);
  voice.live('greeting', { ...who(), nameNew }, { priority: true });
}

async function start() {
  // iPhone only allows audio and the motion prompt straight from a tap, so they go first.
  voice.unlock();
  const perm = await requestMotionPermission();
  const trip = new Trip({ saved: load(KEY_AXES, null), onEvent, onStyle });
  const limits = new LimitMap({ url: voiceUrl() });
  const logId = `trip-${new Date().toISOString()}`;
  run = { skippedName: skipNext, startedAt: Date.now(), trip, raw: new RawRecorder(logId), logId, events: [], stops: [], gpsOk: false, error: null };
  run.motionDenied = perm.motion !== 'granted';
  journalOf = { raw: run.raw, t0: run.startedAt, entries: [] };
  journal('start', {
    at: new Date(run.startedAt).toISOString(), version: VERSION, voice: voice.enabled,
    motionPermission: perm.motion, permissionError: perm.error, page: document.visibilityState,
    homeScreenApp: isHomeScreenApp(), drivesBefore: tripsBefore(), axesFromEarlier: !!load(KEY_AXES, null),
  });

  run.stops.push(watchGps(
    obs => {
      if (!run.gpsOk) journal('gps', { what: 'first fix', accuracy: obs.accuracy, speed: obs.speed });
      run.gpsOk = true;
      if (run.error === 'No GPS fix right now') run.error = null;
      run.raw.addGps(obs);
      run.limit = limits.update(obs);
      trip.setLimit(run.limit);
      trip.addGps(obs);
    },
    err => {
      const text = err.message === 'Platsbehörighet nekades' ? 'Location not allowed' : 'No GPS fix right now';
      if (run.error !== text) journal('gps', { what: 'error', error: text });
      run.error = text;
    },
  ));
  run.stops.push(watchMotion(m => {
    if (!trip.motionCount) journal('motion', { what: 'first sample', gyro: !!m.rot });
    run.raw.addMotion(m);
    trip.addMotion(m);
  }));
  run.stops.push(keepAwake(state => {
    journal('screenLock', { state });
    run.screenMayLock = state !== 'on' && state !== 'released';   // a released lock is taken again when the page is back
  }));
  const onPage = () => journal('page', { state: document.visibilityState });
  document.addEventListener('visibilitychange', onPage);
  run.stops.push(() => document.removeEventListener('visibilitychange', onPage));
  persistStorage();

  label.textContent = 'Stop';
  dial.classList.add('running');
  navigator.vibrate?.(30);
  said = null;
  tick();

  skipNext = false;
  voice.tripsBefore = tripsBefore();
  voice.tripSeed = Math.floor(Math.random() * 1e6);
  greet();
  [...EVENT_KINDS, 'calmer', 'wilder', 'jab'].forEach(k => voice.prefetch(k));
  scheduleJab();
  run.callAt = CALL_MIN_S + Math.random() * (CALL_MAX_S - CALL_MIN_S);
  run.callTimer = setInterval(checkCall, 10000);
  run.beatTimer = setInterval(beat, BEAT_S * 1000);
}

async function stop() {
  const r = run;
  run = null;
  cancelAnimationFrame(r.raf);
  clearTimeout(r.jabTimer);
  clearInterval(r.callTimer);
  clearInterval(r.beatTimer);
  r.stops.forEach(f => f());
  const took = fmt(Date.now() - r.startedAt);
  const summary = r.trip.summary();
  const axes = r.trip.axes();
  if (axes.fwd || axes.axis) save(KEY_AXES, { ...load(KEY_AXES, {}), ...Object.fromEntries(Object.entries(axes).filter(([, v]) => v != null)) });
  const trips = load(KEY_TRIPS, []);
  trips.unshift({ id: r.logId, date: new Date(r.startedAt).toISOString(), duration: took, ...summary, events: r.events });
  save(KEY_TRIPS, trips.slice(0, 30));
  console.info('[the-driver] summary', summary);
  journal('stop', { duration: took, summary });

  label.textContent = 'Start';
  dial.classList.remove('running');
  sweep.style.strokeDasharray = '0 100';
  gdot.style.transform = '';
  navigator.vibrate?.([20, 60, 20]);
  setStatus(summary.distanceKm > 0 ? `${summary.distanceKm} km. Noted.` : 'Noted.');
  voice.reset();
  voice.prefetch('verdict');
  voice.live('verdict', { ...who(), trip: summary }, { priority: true });
  if (summary.distanceKm >= 1) save(KEY_DRIVES, tripsBefore() + 1);
  await r.raw.close();
}

async function toggle(fn) {
  if (busy) return;
  busy = true;
  try { await fn(); }
  catch (e) { console.error(e); setStatus(e.message || 'Something went wrong'); }
  finally { busy = false; }
}

// Before the very first drive she wants to know who is driving. The name is
// typed (no microphone), and the drive starts from the dialog's buttons so
// the phone still counts it as a tap (needed for audio and motion on iPhone).
const nameDlg = document.getElementById('name-dlg');
const nameInput = document.getElementById('name-input');
const nameHint = document.getElementById('name-hint');
const needsName = () => voice.enabled && !load(KEY_NAME, null) && !load(KEY_NAME_ASKED, false);
let skipNext = false;

startBtn.addEventListener('click', () => {
  if (!run && needsName()) {
    voice.unlock();
    voice.sayAndWait('askName');
    nameHint.textContent = '';
    nameInput.value = '';
    nameDlg.showModal();
    return;
  }
  toggle(run ? stop : start);
});

document.getElementById('name-ok').addEventListener('click', e => {
  e.preventDefault();
  const name = cleanTypedName(nameInput.value);
  if (!name) { nameHint.textContent = 'A first name, darling. Letters will do.'; nameInput.focus(); return; }
  save(KEY_NAME, name);
  save(KEY_NAME_ASKED, true);
  save(KEY_NAME_NEW, true);
  nameDlg.close();
  toggle(start);
});
document.getElementById('name-skip').addEventListener('click', e => {
  e.preventDefault();
  save(KEY_NAME_ASKED, true);
  nameDlg.close();
  skipNext = true;
  toggle(start);
});
nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('name-ok').click(); } });
// The name can be changed (or cleared) under the i. A new name is read out at the next greeting.
const infoName = document.getElementById('info-name');
const infoNameHint = document.getElementById('info-name-hint');
infoName.addEventListener('change', () => {
  const typed = infoName.value.trim();
  const old = load(KEY_NAME, null);
  if (!typed) {
    localStorage.removeItem(KEY_NAME);
    localStorage.removeItem(KEY_NAME_NEW);
    save(KEY_NAME_ASKED, true);
    infoNameHint.textContent = old ? 'Darling it is, then.' : '';
    return;
  }
  const name = cleanTypedName(typed);
  if (!name) { infoNameHint.textContent = 'A first name, darling. Letters will do.'; return; }
  infoName.value = name;
  if (name === old) return;
  save(KEY_NAME, name);
  save(KEY_NAME_ASKED, true);
  save(KEY_NAME_NEW, true);
  infoNameHint.textContent = 'Noted.';
});
infoName.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); infoName.blur(); } });
// Start over: she forgets the driver, the drives and everything she said.
// The phone's mount calibration and the raw recordings stay.
const resetBtn = document.getElementById('reset-btn');
let resetArmed = null;
function disarmReset() { clearTimeout(resetArmed); resetArmed = null; resetBtn.textContent = 'Start over'; }
resetBtn.addEventListener('click', () => {
  if (run) return;
  if (!resetArmed) {
    resetBtn.textContent = 'She will forget everything. Tap again.';
    resetArmed = setTimeout(disarmReset, 4000);
    return;
  }
  disarmReset();
  [KEY_TRIPS, KEY_NAME, KEY_NAME_ASKED, KEY_NAME_NEW, KEY_DRIVES, KEY_MEMORY].forEach(k => localStorage.removeItem(k));
  voice.recent = [];
  voice.usedIds = [];
  infoName.value = '';
  infoNameHint.textContent = '';
  resetBtn.textContent = 'Forgotten. Who are you again?';
  setTimeout(() => { if (!resetArmed) resetBtn.textContent = 'Start over'; }, 2500);
});

// Export log: one JSON file per drive with the journal and the raw recordings,
// handed to the phone's share sheet (or saved as a download where files
// cannot be shared).
const logRow = document.getElementById('log-row');
const logPick = document.getElementById('log-pick');
const exportBtn = document.getElementById('export-btn');
let exportBusy = false;
let exportReady = null;   // a prepared file waiting for one more tap
const isHomeScreenApp = () => !!(navigator.standalone || window.matchMedia?.('(display-mode: standalone)').matches);

function resetExport(text = 'Export log') {
  exportReady = null;
  exportBtn.textContent = text;
}

/** Lists the recorded drives, newest first. Drives that were never stopped are listed too. */
async function fillLogs() {
  logRow.hidden = true;
  if (run) return;
  const ids = (await listRaw()).slice(0, 15);
  const trips = load(KEY_TRIPS, []);
  logPick.replaceChildren(...ids.map(id => new Option(logLabel(id, trips.find(t => t.id === id)), id)));
  logRow.hidden = !ids.length;
}

async function prepareExport(id) {
  const raw = await readRaw(id);
  const doc = buildExport({
    id, raw,
    trip: load(KEY_TRIPS, []).find(t => t.id === id) || null,
    env: { version: VERSION, userAgent: navigator.userAgent, homeScreenApp: isHomeScreenApp(), voice: voice.enabled },
  });
  return new File([toJson(doc)], exportFileName(id), { type: 'application/json' });
}

function download(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

/** Share sheet where the phone can share files, otherwise a download. */
async function deliver(file, secondTap) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      resetExport('Exported');
      return;
    } catch (e) {
      if (e.name === 'AbortError') { resetExport(); return; }   // the share sheet was closed
      // Reading a long drive can take longer than the phone accepts between tap and share
      if (e.name === 'NotAllowedError' && !secondTap) {
        exportReady = file;
        exportBtn.textContent = `Ready (${(file.size / 1e6).toFixed(1)} MB). Tap to share.`;
        return;
      }
    }
  }
  download(file);
  resetExport('Saved to downloads');
}

exportBtn.addEventListener('click', async () => {
  if (exportBusy || !logPick.value) return;
  exportBusy = true;
  try {
    if (exportReady) { await deliver(exportReady, true); return; }
    exportBtn.textContent = 'Preparing…';
    await deliver(await prepareExport(logPick.value), false);
  } catch (e) {
    console.error(e);
    resetExport('Could not export');
  } finally { exportBusy = false; }
});
logPick.addEventListener('change', () => resetExport());

infoBtn.addEventListener('click', () => {
  infoName.value = load(KEY_NAME, '') || '';
  infoNameHint.textContent = '';
  disarmReset();
  resetBtn.hidden = !!run;
  resetExport();
  fillLogs().catch(() => { logRow.hidden = true; });
  infoDlg.showModal();
});
infoDlg.addEventListener('click', (e) => { if (e.target === infoDlg) infoDlg.close(); });

// For the curious colleague with devtools open.
window.theDriver = {
  trips: () => load(KEY_TRIPS, []),
  current: () => run && { ...run.trip.summary(), limitNow: run.limit },
  // The journal of the drive in progress, or of the last one.
  log: () => journalOf?.entries.slice() ?? [],
  // For demos: make her phone ring now.
  call: () => { if (run) { run.callAt = 0; run.called = false; run.lastEventAt = 0; run.trip.meter.v = Math.max(run.trip.meter.v, 5); checkCall(); } },
};
