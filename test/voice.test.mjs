import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Voice } from '../js/voice.js';

/** Stands in for the phone's audio element: plays nothing, ends only when told to. */
class FakeAudio {
  static made = [];
  static playResult = () => Promise.resolve();
  constructor() { this.currentTime = 0; this.ended = false; this.duration = NaN; this.srcs = []; FakeAudio.made.push(this); }
  setAttribute() {}
  set src(v) { this.srcs.push(v); }
  get src() { return this.srcs[this.srcs.length - 1]; }
  play() { return FakeAudio.playResult(); }
  pause() {}
  end() { this.ended = true; this.onended?.(); }
}

/** A Worker that answers every request with a clip; paths listed in failing answer with that status. */
function fakeWorker(failing = {}) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    calls.push({ path, kind: body.kind });
    if (failing[path]) return new Response('{"error":"no"}', { status: failing[path] });
    const live = path === '/live';
    return new Response('mp3', {
      status: 200,
      headers: { 'X-Line': encodeURIComponent(`[warmly] ${body.kind} ${calls.length}`), 'X-Source': live ? 'live' : 'bank', ...(live ? {} : { 'X-Line-Id': `${body.kind}-${calls.length}` }) },
    });
  };
  return calls;
}

function setup(t, failing) {
  FakeAudio.made = [];
  FakeAudio.playResult = () => Promise.resolve();
  globalThis.Audio = FakeAudio;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = fakeWorker(failing);
  const log = [];
  const lines = [];
  const voice = new Voice({ url: 'https://voice.example', onLine: l => lines.push(l), onLog: e => log.push(e) });
  return { voice, log, lines, calls, audio: () => FakeAudio.made[0] };
}
const settle = () => new Promise(r => setImmediate(r));
const whats = log => log.map(e => (e.end ? `${e.what}:${e.end}` : e.why ? `${e.what}:${e.why}` : e.what));

test('a line plays, ends, and the journal says so', async t => {
  const { voice, log, lines, audio } = setup(t);
  await voice.live('greeting', {}, { priority: true });
  assert.equal(voice.playing, true);
  assert.equal(lines[0].text, 'greeting 1');   // delivery tags are not shown
  audio().end();
  assert.equal(voice.playing, false);
  assert.deepEqual(whats(log), ['live', 'say', 'said:ended']);
  assert.equal(log[1].source, 'live');
});

test('a clip that never ends is given up on, so she can speak again', async t => {
  const { voice, log, audio } = setup(t);
  await voice.live('greeting', {}, { priority: true });
  const a = audio();
  a.duration = 5;
  a.onloadedmetadata();
  // The phone paused the clip (a call, another app's sound) and never says it ended
  a.onpause();
  t.mock.timers.tick(7999);
  assert.equal(voice.playing, true);
  await voice.react('hardBrake');
  t.mock.timers.tick(1);
  assert.equal(voice.playing, false);
  assert.deepEqual(whats(log), ['live', 'say', 'paused', 'skipped:talking', 'said:gave up']);

  await voice.react('hardBrake');
  assert.equal(voice.playing, true);
  assert.equal(log.at(-1).what, 'say');
  assert.equal(log.at(-1).kind, 'hardBrake');
  await settle();   // let the refill of the ready-made line finish inside this test
});

test('a clip without a known length is given up on after a minute and a half', async t => {
  const { voice, audio } = setup(t);
  await voice.live('jab');
  t.mock.timers.tick(89999);
  assert.equal(voice.playing, true);
  t.mock.timers.tick(1);
  assert.equal(voice.playing, false);
  assert.equal(audio().onended, null);
});

test('a clip that is still playing past its stated length is left to finish', async t => {
  const { voice, log, audio } = setup(t);
  await voice.live('phoneCall');
  const a = audio();
  a.paused = false;
  a.duration = 5;
  a.onloadedmetadata();
  a.currentTime = 7.9;
  t.mock.timers.tick(8000);
  assert.equal(voice.playing, true);
  a.currentTime = 10.8;
  t.mock.timers.tick(3000);
  assert.equal(voice.playing, true);
  a.end();
  assert.deepEqual(whats(log), ['live', 'say', 'said:ended']);
  assert.equal(voice.playing, false);
});

test('a late failure from an interrupted clip does not cut off the next one', async t => {
  const { voice, log, audio } = setup(t);
  let failFirst;
  FakeAudio.playResult = () => new Promise((_, reject) => { failFirst = reject; });
  await voice.react('hardBrake');
  await settle();
  FakeAudio.playResult = () => Promise.resolve();
  await voice.live('verdict', {}, { priority: true });   // interrupts the first clip
  failFirst(Object.assign(new Error('interrupted by a new load'), { name: 'AbortError' }));
  await settle();
  assert.equal(voice.playing, true);
  assert.equal(typeof audio().onended, 'function');
  audio().end();
  assert.equal(voice.playing, false);
  assert.deepEqual(whats(log).filter(w => w.startsWith('sa')), ['say', 'said:interrupted', 'say', 'said:ended']);
});

test('interrupting tells whoever is waiting for the clip', async t => {
  const { voice } = setup(t);
  let heard = false;
  const waiting = voice.sayAndWait('askName').then(() => { heard = true; });
  await settle();
  assert.equal(voice.playing, true);
  voice.interrupt();
  await waiting;
  assert.equal(heard, true);
  assert.equal(voice.playing, false);
});

test('when the phone refuses to play, the journal has the reason', async t => {
  const { voice, log } = setup(t);
  FakeAudio.playResult = () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
  await voice.live('jab');
  await settle();
  assert.equal(voice.playing, false);
  assert.equal(log.at(-1).end, 'not played: NotAllowedError');
});

test('a failed live line falls back to a ready-made one, and both are journaled', async t => {
  const { voice, log, calls, audio } = setup(t, { '/live': 502 });
  await voice.live('jab');
  assert.deepEqual(calls.map(c => c.path), ['/live', '/bank']);
  assert.deepEqual(whats(log), ['live failed', 'say']);
  assert.equal(log[0].error, 'voice 502');
  assert.equal(log[1].source, 'bank');
  audio().end();
  assert.equal(voice.playing, false);
});

test('with the Worker down nothing plays, and the journal shows why', async t => {
  const { voice, log } = setup(t, { '/live': 502, '/bank': 429 });
  await voice.live('jab');
  await voice.react('hardBrake');
  await settle();
  assert.equal(voice.playing, false);
  assert.deepEqual(whats(log), ['live failed', 'prefetch failed', 'skipped:no clip', 'prefetch failed', 'skipped:no clip', 'prefetch failed']);
  assert.equal(log[1].error, 'voice 429');
});

test('a line written for a drive that has ended is dropped', async t => {
  const { voice, log } = setup(t);
  const pending = voice.live('jab');
  voice.reset();
  await pending;
  assert.equal(voice.playing, false);
  assert.deepEqual(whats(log), ['live', 'skipped:drive ended']);
});
