// One drive: feeds GPS and motion into the LateralMeter, keeps per-second
// samples and trip statistics, and emits driving events (hard braking,
// hard acceleration, hard cornering) for the Countess to react to.
// Pure logic without DOM, so it runs in tests.
import { LateralMeter } from './lateral.js';
import { haversine } from './geo.js';

export const THRESH = {
  minSpeed: 3,        // m/s (~11 km/h); below this nothing is judged
  brakeG: 0.30,       // longitudinal g counted as hard braking
  accelG: 0.25,       // longitudinal g counted as hard acceleration
  cornerG: 0.35,      // lateral g counted as hard cornering
  holdS: 0.5,         // how long the force must last
  cooldownS: 6,       // minimum time between two events of the same kind
  maxGpsAcc: 30,      // m; worse positions are not used for distance
  wildWindowS: 180,   // ≥ wildEvents events within this window = rough driving
  wildEvents: 2,
  calmS: 240,         // this long moving without events = calm driving
  overKmh: 6,         // speeding: at least this far over the limit …
  overPct: 0.10,      // … or this share of it, whichever is larger
  overHoldS: 5,       // … for this long
  overCooldownS: 60,
};

/** How far over the limit counts as speeding (km/h). */
export const speedingMargin = limit => Math.max(THRESH.overKmh, limit * THRESH.overPct);

/** Gyro axis from GPS course change over one GPS interval (same method as ecodriving). */
function learnGyro(meter, prev, cur) {
  const dt = prev ? cur.t - prev.t : Infinity;
  let turn = null;
  if (prev && dt > 0 && dt < 2.5 && (cur.speed ?? 0) > 3 && (prev.speed ?? 0) > 3
    && cur.heading != null && prev.heading != null) {
    turn = (((cur.heading - prev.heading + 540) % 360) - 180) * Math.PI / 180;
  }
  if (turn == null) { meter.resetInterval(); meter.setStraight((cur.speed ?? 0) < 0.5); return; }
  meter.learnInterval(turn);
  meter.setStraight(Math.abs(turn / dt) < 0.5 * Math.PI / 180);
}

/** Forward axis from GPS speed change; returns true the first time it is learnt. */
function learnLon(meter, prev, cur) {
  const dt = prev ? cur.t - prev.t : Infinity;
  const ok = prev && dt > 0.3 && dt < 2.5 && cur.speed != null && prev.speed != null
    && (cur.accuracy == null || cur.accuracy < THRESH.maxGpsAcc);
  const dvdt = ok ? (cur.speed - prev.speed) / dt : null;
  return meter.learnLon(dvdt, ok && Math.max(cur.speed, prev.speed) > 2);
}

export class Trip {
  /**
   * saved = {fwd, fwdR2, axis, axisR2} from an earlier drive (the phone is
   * usually mounted the same way). onEvent(e) gets {type, t, g, kmh}.
   */
  constructor({ saved = null, onEvent = () => {}, onStyle = () => {} } = {}) {
    this.meter = new LateralMeter();
    if (saved?.fwd?.length === 3) { this.meter.fwd = saved.fwd; this.meter.fwdR2 = saved.fwdR2; }
    if (saved?.axis?.length === 3) { this.meter.axis = saved.axis; this.meter.axisR2 = saved.axisR2; }
    this.onEvent = onEvent;
    this.onStyle = onStyle;
    this.eventTimes = [];       // trip time of each event (s)
    this.style = null;          // null | 'calm' | 'wild'
    this.calmSince = 0;         // moving seconds without events
    this.styleChanges = [];     // 'calmer' | 'wilder'
    this.t0 = null;
    this.tLast = null;
    this.prevGps = null;
    this.lastFix = null;
    this.samples = [];          // one per GPS fix: {t, kmh, lonG, side, acc}
    this.hold = { hardBrake: 0, hardAccel: 0, hardCorner: 0 };
    this.lastEvent = { hardBrake: -Infinity, hardAccel: -Infinity, hardCorner: -Infinity, speeding: -Infinity };
    this.counts = { hardBrake: 0, hardAccel: 0, hardCorner: 0, speeding: 0 };
    this.limit = null;          // speed limit where the car is (km/h), null = unknown
    this.overHold = 0;
    this.stats = {
      distanceM: 0, movingS: 0, stoppedS: 0,
      maxKmh: 0, maxBrakeG: 0, maxAccelG: 0, maxSideG: 0,
      jerkSum: 0, jerkN: 0,
      limitKnownS: 0, overS: 0, maxOverKmh: 0,
    };
    this.gpsCount = 0;
    this.motionCount = 0;
  }

  get v() { return this.meter.v; }

  /** Speed limit for the next GPS fix (km/h, or null when unknown). */
  setLimit(limit) { this.limit = Number.isFinite(limit) && limit > 0 ? limit : null; }

  /** Speeding is judged once per GPS fix: over the limit by a margin, for a while. */
  judgeSpeed(t, dt, kmh, good) {
    if (this.limit == null || !good || dt <= 0 || dt > 5) { this.overHold = 0; return; }
    const st = this.stats;
    st.limitKnownS += dt;
    const over = kmh - this.limit;
    if (over > st.maxOverKmh) st.maxOverKmh = over;
    if (over >= speedingMargin(this.limit)) {
      st.overS += dt;
      this.overHold += dt;
      if (this.overHold >= THRESH.overHoldS && t - this.lastEvent.speeding >= THRESH.overCooldownS) {
        this.lastEvent.speeding = t;
        this.counts.speeding++;
        this.eventTimes.push(t);
        this.calmSince = 0;
        this.onEvent({ type: 'speeding', t, kmh: Math.round(kmh), limit: this.limit, over: Math.round(over) });
      }
    } else this.overHold = 0;
  }

  addGps(o) {
    this.gpsCount++;
    if (this.t0 == null) this.t0 = o.t;
    const prev = this.prevGps;
    const good = o.accuracy == null || o.accuracy < THRESH.maxGpsAcc;
    if (o.speed != null) this.meter.setSpeed(o.speed);
    learnGyro(this.meter, prev, o);
    this.fwdLearnt = learnLon(this.meter, prev, o) || this.fwdLearnt;

    if (prev) {
      const dt = o.t - prev.t;
      if (dt > 0 && dt < 10) {
        const v = o.speed ?? 0;
        if (v >= 1) this.stats.movingS += dt; else this.stats.stoppedS += dt;
        if (good && this.lastFix) {
          const d = haversine(this.lastFix.lat, this.lastFix.lon, o.lat, o.lon);
          // Ignore GPS jitter while standing still and jumps
          if (v >= 1 && d < 80 * dt) this.stats.distanceM += d;
        }
      }
    }
    if (good) this.lastFix = o;
    const kmh = (o.speed ?? 0) * 3.6;
    if (good && kmh > this.stats.maxKmh) this.stats.maxKmh = kmh;

    const c = this.meter.current();
    const s = { t: o.t - this.t0, kmh, lonG: c.lonSrc ? c.lonG : null, side: c.side, acc: o.accuracy, limit: this.limit };
    if (prev) this.judgeSpeed(s.t, o.t - prev.t, kmh, good);
    const last = this.samples[this.samples.length - 1];
    if (last && s.lonG != null && last.lonG != null && kmh > THRESH.minSpeed * 3.6) {
      const dt = s.t - last.t;
      if (dt > 0.3 && dt < 2.5) { this.stats.jerkSum += Math.abs(s.lonG - last.lonG) / dt; this.stats.jerkN++; }
    }
    this.samples.push(s);
    this.prevGps = o;
    if (prev) this.checkStyle(s.t, Math.min(Math.max(0, o.t - prev.t), 10), (o.speed ?? 0) >= THRESH.minSpeed);
  }

  /** Rough or calm over the last few minutes; tells when the style changes. */
  checkStyle(t, dt, moving) {
    const recent = this.eventTimes.filter(x => t - x <= THRESH.wildWindowS).length;
    if (moving) this.calmSince += dt;
    let next = this.style;
    if (recent >= THRESH.wildEvents) next = 'wild';
    else if (this.calmSince >= THRESH.calmS) next = 'calm';
    if (next !== this.style) {
      const was = this.style;
      this.style = next;
      if (was) {
        const change = next === 'calm' ? 'calmer' : 'wilder';
        this.styleChanges.push(change);
        this.onStyle({ change, t });
      }
    }
  }

  addMotion(m) {
    this.motionCount++;
    const dt = this.tLast == null ? 0 : Math.min(0.5, Math.max(0, m.t - this.tLast));
    this.tLast = m.t;
    this.meter.addMotion(m);
    this.judge(m.t, dt);
  }

  /** Current forces for the display: {lonG, side, kmh}. */
  now() {
    const c = this.meter.current();
    return { lonG: c.lonSrc ? c.lonG : 0, side: c.side, kmh: this.meter.v * 3.6 };
  }

  judge(t, dt) {
    if (this.meter.v < THRESH.minSpeed) { this.hold.hardBrake = this.hold.hardAccel = this.hold.hardCorner = 0; return; }
    const c = this.meter.current();
    const lon = c.lonSrc ? c.lonG : 0;
    const side = Math.abs(c.side);
    const st = this.stats;
    if (-lon > st.maxBrakeG) st.maxBrakeG = -lon;
    if (lon > st.maxAccelG) st.maxAccelG = lon;
    if (side > st.maxSideG) st.maxSideG = side;
    const kmh = this.meter.v * 3.6;
    this.step('hardBrake', -lon >= THRESH.brakeG, -lon, t, dt, kmh);
    this.step('hardAccel', lon >= THRESH.accelG, lon, t, dt, kmh);
    this.step('hardCorner', side >= THRESH.cornerG, side, t, dt, kmh);
  }

  step(type, over, g, t, dt, kmh) {
    this.hold[type] = over ? this.hold[type] + dt : 0;
    if (this.hold[type] >= THRESH.holdS && t - this.lastEvent[type] >= THRESH.cooldownS) {
      this.lastEvent[type] = t;
      this.counts[type]++;
      this.eventTimes.push(this.t0 == null ? 0 : t - this.t0);
      this.calmSince = 0;
      this.onEvent({ type, t: this.t0 == null ? 0 : t - this.t0, g: Math.round(g * 100) / 100, kmh: Math.round(kmh) });
    }
  }

  /** Axes worth keeping for the next drive. */
  axes() {
    const m = this.meter;
    return { fwd: m.fwd, fwdR2: m.fwdR2, axis: m.axis, axisR2: m.axisR2 };
  }

  summary() {
    const st = this.stats;
    const hours = st.movingS / 3600;
    const r2 = x => Math.round(x * 100) / 100;
    return {
      distanceKm: Math.round(st.distanceM / 100) / 10,
      movingMin: Math.round(st.movingS / 6) / 10,
      stoppedMin: Math.round(st.stoppedS / 6) / 10,
      avgKmh: hours > 0 ? Math.round(st.distanceM / 1000 / hours) : 0,
      maxKmh: Math.round(st.maxKmh),
      maxBrakeG: r2(st.maxBrakeG),
      maxAccelG: r2(st.maxAccelG),
      maxSideG: r2(st.maxSideG),
      jerk: st.jerkN ? r2(st.jerkSum / st.jerkN) : null,
      limitKnownMin: Math.round(st.limitKnownS / 6) / 10,
      overLimitPct: st.limitKnownS > 30 ? Math.round(100 * st.overS / st.limitKnownS) : null,
      maxOverKmh: Math.round(Math.max(0, st.maxOverKmh)),
      counts: { ...this.counts },
      styleChanges: this.styleChanges.slice(),
      sensors: { gps: this.gpsCount, motion: this.motionCount, fwdAxis: !!this.meter.fwd, gyroAxis: !!this.meter.axis },
    };
  }
}
