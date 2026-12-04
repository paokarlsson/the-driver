import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildExport, toJson, coverage, exportFileName, logLabel, logStartedAt } from '../js/export.js';

const GPS = ['t', 'lat', 'lon', 'alt', 'acc', 'altAcc', 'speed', 'heading'];
const MOTION = ['t', 'ax', 'ay', 'az', 'gx', 'gy', 'gz', 'alpha', 'beta', 'gamma'];
const raw = (over = {}) => ({
  t0: 1796385600,
  log: [],
  gps: { fields: GPS, rows: [[0, 59.3, 18, 20, 5, null, 10, 90], [1, 59.3001, 18, 20, 5, null, 10, 90]] },
  motion: { fields: MOTION, rows: [[0, 0, 0, 0, 0, 0, 9.81, 0, 0, 0], [0.02, 0, 0, 0, 0, 0, 9.81, 0, 0, 0]] },
  ...over,
});

test('coverage finds the longest stretch without data', () => {
  const rows = [[0], [1], [2], [300], [301], [302]];
  assert.deepEqual(coverage(rows), { samples: 6, firstS: 0, lastS: 302, perSecond: 0, longestGapS: 298, longestGapAtS: 2 });
  assert.deepEqual(coverage([]), { samples: 0 });
  assert.equal(coverage([[0], [0.5], [1]]).perSecond, 2);
});

test('the export holds the overview, the trip, the journal and the raw tables', () => {
  const log = [
    { t: 0, k: 'start' },
    { t: 4.2, k: 'voice', what: 'say', kind: 'greeting', source: 'live', text: '[brightly] There you are!' },
    { t: 9.1, k: 'voice', what: 'said', kind: 'greeting', end: 'ended', s: 4.8 },
    { t: 300, k: 'voice', what: 'live failed', kind: 'jab', error: 'timeout' },
    { t: 300.5, k: 'voice', what: 'say', kind: 'jab', source: 'bank', text: 'Lovely.' },
    { t: 395, k: 'voice', what: 'said', kind: 'jab', end: 'gave up', s: 1.2 },
    { t: 500, k: 'voice', what: 'skipped', kind: 'hardBrake', why: 'talking' },
  ];
  const trip = { id: 'trip-2026-12-04T12:00:00.000Z', duration: '15:02', distanceKm: 6.2, events: [] };
  const doc = buildExport({
    id: trip.id, trip, raw: raw({ log }), env: { version: 'abc12345', userAgent: 'test' },
    now: new Date('2026-12-04T13:00:00Z'),
  });
  assert.equal(doc.startedAt, '2026-12-04T12:00:00.000Z');
  assert.equal(doc.exportedAt, '2026-12-04T13:00:00.000Z');
  assert.equal(doc.version, 'abc12345');
  assert.equal(doc.trip, trip);
  assert.equal(doc.rawT0, 1796385600);
  assert.equal(doc.overview.gps.samples, 2);
  assert.equal(doc.overview.motion.samples, 2);
  assert.deepEqual(doc.overview.voice.spoken.map(l => l.kind), ['greeting', 'jab']);
  assert.equal(doc.overview.voice.skipped, 1);
  assert.equal(doc.overview.voice.liveFailed, 1);
  assert.equal(doc.overview.voice.cutOff, 1);

  const text = toJson(doc);
  assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(doc)));
  // One sample per line, so the file can be read by eye and searched
  assert.ok(text.includes('\n[1,59.3001,18,20,5,null,10,90]\n'));
  assert.ok(text.includes('\n{"t":0,"k":"start"},\n'));
});

test('a drive recorded before the journal existed exports with an empty one', () => {
  const doc = buildExport({ id: 'trip-2026-11-30T07:15:00.000Z', raw: raw({ t0: undefined }) });
  assert.equal(doc.overview.voice, null);
  assert.equal(doc.trip, null);
  assert.equal(doc.rawT0, null);
  assert.deepEqual(JSON.parse(toJson(doc)).log, []);
  const empty = buildExport({ id: 'x', raw: raw({ gps: { fields: GPS, rows: [] }, motion: { fields: MOTION, rows: [] } }) });
  assert.deepEqual(JSON.parse(toJson(empty)).gps.rows, []);
  assert.equal(empty.startedAt, null);
});

test('file name and label come from the start time in the id', () => {
  const id = 'trip-2026-12-04T12:05:09.000Z';
  const d = logStartedAt(id);
  const two = n => String(n).padStart(2, '0');
  assert.equal(exportFileName(id), `the-driver-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}.json`);
  assert.equal(exportFileName('nonsense'), 'the-driver-log.json');
  assert.match(logLabel(id, { duration: '15:02', distanceKm: 6.2 }, 'en-GB'), / · 15:02 · 6\.2 km$/);
  assert.match(logLabel(id, null, 'en-GB'), / · not stopped$/);
});
