// Telefonens sensorer: GPS, rörelse (accelerometer/gyro), kompass och skärmlås.

export const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function needsMotionPermission() {
  return typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function';
}

/** Måste anropas från en knapptryckning på iOS. */
export async function requestMotionPermission() {
  const res = { motion: 'granted', orientation: 'granted' };
  try {
    if (needsMotionPermission()) res.motion = await DeviceMotionEvent.requestPermission();
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      res.orientation = await DeviceOrientationEvent.requestPermission();
    }
  } catch (e) {
    res.motion = res.motion === 'granted' ? 'granted' : 'denied';
    res.error = e.message;
  }
  return res;
}

export function requestLocationOnce({ highAccuracy = true, timeout = 20000, maximumAge = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('Platstjänster saknas i webbläsaren'));
    navigator.geolocation.getCurrentPosition(
      p => resolve(toObs(p)),
      e => reject(new Error(e.code === 1 ? 'Platsbehörighet nekades' : 'Kunde inte hämta position')),
      { enableHighAccuracy: highAccuracy, timeout, maximumAge },
    );
  });
}

/** Sant om platsbehörighet redan är given (då kan positionen hämtas utan fråga). */
export async function locationGranted() {
  try { return (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted'; }
  catch { return false; }
}

let lastPos = null;
let pending = null;
/**
 * Startposition för en rutt. Rutten behöver bara ungefär var bilen står
 * (kartmatchningen sköter resten), så en färsk eller grov position används
 * före en långsam GPS-låsning.
 */
export function startPosition({ maxAgeMs = 120000 } = {}) {
  if (lastPos && Date.now() - lastPos.at < maxAgeMs) return Promise.resolve(lastPos.obs);
  if (pending) return pending;
  pending = requestLocationOnce({ highAccuracy: false, timeout: 6000, maximumAge: maxAgeMs })
    .catch(e => {
      if (e.message === 'Platsbehörighet nekades') throw e;
      return requestLocationOnce({ highAccuracy: true, timeout: 20000, maximumAge: maxAgeMs });
    })
    .then(obs => { lastPos = { obs, at: Date.now() }; return obs; })
    .finally(() => { pending = null; });
  return pending;
}

function toObs(p) {
  const c = p.coords;
  return {
    t: p.timestamp / 1000,
    lat: c.latitude, lon: c.longitude,
    alt: c.altitude, accuracy: c.accuracy,
    altAccuracy: c.altitudeAccuracy != null && Number.isFinite(c.altitudeAccuracy) ? c.altitudeAccuracy : null,
    speed: c.speed != null && Number.isFinite(c.speed) ? c.speed : null,
    heading: c.heading != null && Number.isFinite(c.heading) ? c.heading : null,
  };
}

export function watchGps(onObs, onError = () => {}) {
  if (!('geolocation' in navigator)) { onError(new Error('Platstjänster saknas')); return () => {}; }
  const id = navigator.geolocation.watchPosition(
    p => onObs(toObs(p)),
    e => {
      // Timeout (kod 3) betyder bara att ingen ny position kom i tid, t.ex. i
      // en tunnel. Bevakningen fortsätter, så det visas inte som ett fel.
      if (e.code === 3) return;
      onError(new Error(e.code === 1 ? 'Platsbehörighet nekades' : 'Ingen GPS-position just nu'));
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
  );
  return () => navigator.geolocation.clearWatch(id);
}

/**
 * Rörelsesensorerna: linjär acceleration utan tyngdkraft (ax, ay, az, m/s²),
 * acceleration med tyngdkraft (gx, gy, gz) och gyrots rotationshastighet
 * (rot, grader/s). Fält som telefonen saknar är null.
 */
export function watchMotion(onMotion) {
  const h = e => {
    const a = e.acceleration;
    const ag = e.accelerationIncludingGravity;
    const r = e.rotationRate;
    const hasA = a && a.x != null, hasG = ag && ag.x != null, hasR = r && r.alpha != null;
    if (!hasA && !hasG) return;
    onMotion({
      t: Date.now() / 1000,
      ax: hasA ? a.x : null, ay: hasA ? a.y : null, az: hasA ? a.z : null,
      gx: hasG ? ag.x : null, gy: hasG ? ag.y : null, gz: hasG ? ag.z : null,
      rot: hasR ? { alpha: r.alpha, beta: r.beta, gamma: r.gamma } : null,
    });
  };
  window.addEventListener('devicemotion', h);
  return () => window.removeEventListener('devicemotion', h);
}

/** Kompasskurs i grader (0 = norr). */
export function watchCompass(onHeading) {
  const iosH = e => { if (e.webkitCompassHeading != null) onHeading(e.webkitCompassHeading); };
  const absH = e => { if (e.absolute && e.alpha != null) onHeading((360 - e.alpha) % 360); };
  if (isIOS) window.addEventListener('deviceorientation', iosH);
  else window.addEventListener('deviceorientationabsolute', absH);
  return () => {
    window.removeEventListener('deviceorientation', iosH);
    window.removeEventListener('deviceorientationabsolute', absH);
  };
}

/**
 * Håller skärmen vaken. Skaffar nytt lås när sidan blir synlig igen.
 * onState får 'on', 'released', 'unsupported' eller 'failed: <fel>'.
 */
export function keepAwake(onState = () => {}) {
  let lock = null, active = true;
  const acquire = async () => {
    if (!('wakeLock' in navigator)) { onState('unsupported'); return; }
    if (!active || document.visibilityState !== 'visible') return;
    try {
      lock = await navigator.wakeLock.request('screen');
      onState('on');
      lock.addEventListener?.('release', () => { if (active) onState('released'); });
    } catch (e) { onState(`failed: ${e?.name || e}`); }
  };
  const onVis = () => { if (document.visibilityState === 'visible') acquire(); };
  document.addEventListener('visibilitychange', onVis);
  acquire();
  return () => {
    active = false;
    document.removeEventListener('visibilitychange', onVis);
    try { lock && lock.release(); } catch { /* redan släppt */ }
  };
}
