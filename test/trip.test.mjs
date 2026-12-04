import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Trip } from '../js/trip.js';

const G = 9.81;

/**
 * Simulated drive. Phone lies flat, y forward, x right, z up.
 * plan: [{dur (s), a (m/s², along the car), yaw (rad/s, left positive)}]
 */
function drive(plan, opts = {}) {
  const events = [];
  const styles = [];
  const trip = new Trip({ onEvent: e => events.push(e), onStyle: c => styles.push(c.change), ...opts });
  let t = 1000, v = 0, hdg = 0, lat = 59.3, lon = 18.0, nextGps = t;
  const hz = 50, dt = 1 / hz;
  for (const seg of plan) {
    for (let i = 0; i < seg.dur * hz; i++) {
      v = Math.max(0, v + seg.a * dt);
      const a = v > 0 || seg.a > 0 ? seg.a : 0;
      const yaw = v > 0.5 ? seg.yaw : 0;
      hdg = (hdg - yaw * dt * 180 / Math.PI + 360) % 360;
      const rad = hdg * Math.PI / 180;
      lat += (v * dt * Math.cos(rad)) / 111320;
      lon += (v * dt * Math.sin(rad)) / (111320 * Math.cos(lat * Math.PI / 180));
      const latA = v * yaw;            // centripetal, towards the left (−x)
      const ax = -latA, ay = a, az = 0;
      trip.addMotion({ t, ax, ay, az, gx: ax, gy: ay, gz: G, rot: { alpha: yaw * 180 / Math.PI, beta: 0, gamma: 0 } });
      if (t >= nextGps) {
        trip.addGps({ t, lat, lon, alt: 20, accuracy: 5, speed: v, heading: v > 1 ? hdg : null });
        nextGps += 1;
      }
      t += dt;
    }
  }
  return { trip, events, styles };
}

const cruiseWithBends = n => Array.from({ length: n }, (_, i) => ({ dur: 4, a: 0, yaw: i % 2 ? 0.05 : -0.05 }));

test('gentle driving gives no events', () => {
  const { trip, events } = drive([
    { dur: 15, a: 1.2, yaw: 0 },          // 0 → 18 m/s, 0.12 g
    ...cruiseWithBends(10),
    { dur: 15, a: -1.0, yaw: 0 },         // 0.1 g braking
  ]);
  assert.deepEqual(events, []);
  const s = trip.summary();
  assert.ok(s.distanceKm > 0.8 && s.distanceKm < 1.1, `distance ${s.distanceKm}`);
  assert.ok(s.maxKmh > 60 && s.maxKmh < 70, `max ${s.maxKmh}`);
});

test('hard braking is caught once', () => {
  const { events } = drive([
    { dur: 12, a: 1.5, yaw: 0 },
    ...cruiseWithBends(4),
    { dur: 3, a: -4.5, yaw: 0 },          // ~0.46 g
    { dur: 5, a: 0, yaw: 0 },
  ]);
  const brakes = events.filter(e => e.type === 'hardBrake');
  assert.equal(brakes.length, 1);
  assert.ok(brakes[0].g >= 0.3);
  assert.equal(events.filter(e => e.type === 'hardAccel').length, 0);
});

test('hard acceleration and hard cornering are caught', () => {
  const { events, trip } = drive([
    { dur: 6, a: 3.5, yaw: 0 },           // ~0.36 g launch
    { dur: 4, a: 0, yaw: 0 },
    { dur: 3, a: 0, yaw: 0.2 },           // 21 m/s × 0.2 rad/s ≈ 0.43 g
    { dur: 4, a: 0, yaw: 0 },
  ]);
  assert.ok(events.some(e => e.type === 'hardAccel'), JSON.stringify(events));
  assert.ok(events.some(e => e.type === 'hardCorner'), JSON.stringify(events));
  assert.ok(trip.summary().maxSideG > 0.35);
});

test('nothing is judged while standing still', () => {
  const { events, trip } = drive([{ dur: 20, a: 0, yaw: 0 }]);
  assert.deepEqual(events, []);
  assert.equal(trip.summary().distanceKm, 0);
});

const hardBrake = () => [{ dur: 2.5, a: -4.5, yaw: 0 }, { dur: 3, a: 4, yaw: 0 }, { dur: 8, a: 0, yaw: 0 }];

test('style changes: calm, then wild, then calm again', () => {
  const { styles, trip } = drive([
    { dur: 8, a: 2, yaw: 0 },
    ...cruiseWithBends(65),               // ~260 s calm
    ...hardBrake(), ...hardBrake(),       // two hard brakes in a minute
    ...cruiseWithBends(65),               // calm again
  ]);
  assert.deepEqual(styles, ['wilder', 'calmer']);
  assert.deepEqual(trip.summary().styleChanges, ['wilder', 'calmer']);
});

test('one hard brake on a calm drive is not a style change', () => {
  const { styles } = drive([{ dur: 8, a: 2, yaw: 0 }, ...cruiseWithBends(65), ...hardBrake(), ...cruiseWithBends(10)]);
  assert.deepEqual(styles, []);
});

test('speeding: held over the limit by a margin gives one event, a brief overshoot none', () => {
  // 50 km/h road; cruise at ~58 (8 over) for 20 s, later a 3 s blip to 60
  const events = [];
  const trip = new Trip({ onEvent: e => events.push(e) });
  trip.setLimit(50);
  let t = 0, lat = 59.3;
  const fix = kmh => { trip.addGps({ t, lat, lon: 18, accuracy: 5, speed: kmh / 3.6, heading: 0 }); lat += kmh / 3.6 / 111320; t += 1; };
  for (let i = 0; i < 10; i++) fix(48);
  for (let i = 0; i < 20; i++) fix(58);
  assert.equal(events.filter(e => e.type === 'speeding').length, 1);
  const e = events[0];
  assert.equal(e.limit, 50);
  assert.equal(e.over, 8);
  for (let i = 0; i < 70; i++) fix(48);
  for (let i = 0; i < 3; i++) fix(60);
  for (let i = 0; i < 10; i++) fix(48);
  assert.equal(events.length, 1, 'a 3 s blip is not speeding');
  const s = trip.summary();
  assert.equal(s.counts.speeding, 1);
  assert.ok(s.overLimitPct > 10 && s.overLimitPct < 30, `pct ${s.overLimitPct}`);
  assert.equal(s.maxOverKmh, 10);
});

test('speeding: 5 over on a 30 road counts, 8 over on a 110 road does not', () => {
  const run = (limit, kmh) => {
    const ev = [];
    const trip = new Trip({ onEvent: e => ev.push(e) });
    trip.setLimit(limit);
    for (let t = 0; t < 15; t++) trip.addGps({ t, lat: 59.3 + t * 1e-4, lon: 18, accuracy: 5, speed: kmh / 3.6, heading: 0 });
    return ev.length;
  };
  assert.equal(run(30, 36), 1);
  assert.equal(run(110, 118), 0);
  assert.equal(run(110, 122), 1);
  assert.equal(run(null, 150), 0, 'unknown limit: no judgement');
});
