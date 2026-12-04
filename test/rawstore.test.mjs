import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RawRecorder, readRaw, listRaw } from '../js/rawstore.js';

/** Keeps the records in memory, like the phone's database. */
function memorySink() {
  const recs = [];
  return {
    recs,
    async put(rec) { recs.push(structuredClone(rec)); },
    async getAll(logId) { return recs.filter(r => r.logId === logId); },
    async list() { return [...new Set(recs.map(r => r.logId))]; },
  };
}

const gps = t => ({ t, lat: 59.3, lon: 18.0, alt: 20, accuracy: 5, speed: 10, heading: 90 });

test('the journal is saved with the recording and read back in order', async () => {
  const sink = memorySink();
  const rec = new RawRecorder('trip-2026-12-04T12:00:00.000Z', { sink, flushMs: 0 });
  rec.addLog({ t: 0, k: 'start' });
  rec.addGps(gps(1000));
  rec.addLog({ t: 1.5, k: 'voice', what: 'say', text: 'Lovely.' });
  rec.flush();
  rec.addGps(gps(1001));
  rec.addLog({ t: 30, k: 'beat' });
  await rec.close();

  const raw = await readRaw('trip-2026-12-04T12:00:00.000Z', { sink });
  assert.deepEqual(raw.log.map(e => e.k), ['start', 'voice', 'beat']);
  assert.equal(raw.gps.rows.length, 2);
  assert.equal(raw.gps.rows[1][0], 1);   // seconds since the first sample
  assert.equal(raw.t0, 1000);            // … which was at this time
});

test('what happens after Stop still reaches the journal', async () => {
  const sink = memorySink();
  const rec = new RawRecorder('trip-a', { sink, flushMs: 0 });
  rec.addLog({ t: 0, k: 'start' });
  await rec.close();
  rec.addLog({ t: 5, k: 'voice', what: 'say', kind: 'verdict' });
  await rec.pending;
  const raw = await readRaw('trip-a', { sink });
  assert.deepEqual(raw.log.map(e => e.k), ['start', 'voice']);
});

test('older recordings without a journal read as an empty one', async () => {
  const sink = memorySink();
  await sink.put({ logId: 'trip-old', seq: 0, kind: 'gps', data: Float64Array.from([0, 59.3, 18, 20, 5, NaN, 10, 90]) });
  const raw = await readRaw('trip-old', { sink });
  assert.deepEqual(raw.log, []);
  assert.equal(raw.t0, null);
  assert.equal(raw.gps.rows.length, 1);
  assert.equal(raw.gps.rows[0][5], null);
});

test('recordings are listed newest first', async () => {
  const sink = memorySink();
  for (const id of ['trip-2026-12-01T08:00:00.000Z', 'trip-2026-12-04T12:00:00.000Z', 'trip-2026-12-02T17:30:00.000Z']) {
    const rec = new RawRecorder(id, { sink, flushMs: 0 });
    rec.addGps(gps(1000));
    await rec.close();
  }
  assert.deepEqual(await listRaw({ sink }), [
    'trip-2026-12-04T12:00:00.000Z', 'trip-2026-12-02T17:30:00.000Z', 'trip-2026-12-01T08:00:00.000Z',
  ]);
  assert.deepEqual(await listRaw({ sink: { list: async () => { throw new Error('no database'); } } }), []);
});
