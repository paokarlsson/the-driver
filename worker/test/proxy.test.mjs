import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import { APPS } from '../src/apps.js';
import { claudeCost, claudeProblem, proxyRoute, spentToday, streamUsage } from '../src/proxy.js';
import { FakeR2, fakeLimiter } from './helpers.mjs';

const ORIGIN = 'https://paokarlsson.github.io';
const env = (extra = {}) => ({
  ALLOWED_ORIGINS: ORIGIN,
  ANTHROPIC_API_KEY: 'sk-test',
  ELEVENLABS_API_KEY: 'xi-test',
  GEMINI_API_KEY: 'g-test',
  VOICE_CACHE: new FakeR2(),
  ...extra,
});
const send = (path, { method = 'POST', body, origin = ORIGIN, headers = {} } = {}) => new Request(`https://w.example${path}`, {
  method,
  headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(origin ? { Origin: origin } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const ask = (extra = {}) => ({ model: 'claude-haiku-5-5', max_tokens: 1000, messages: [{ role: 'user', content: 'Hej' }], ...extra });

const sse = events => events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const STREAM = sse([
  { type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 1 } } },
  { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Ciao' } },
  { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 500 } },
  { type: 'message_stop' },
]);

/** Fake Anthropic, ElevenLabs and Google. Returns the call log. */
function upstreams({ claude = () => Response.json({ model: 'claude-haiku-5-5', content: [{ type: 'text', text: 'Hej' }], usage: { input_tokens: 1_000_000, output_tokens: 1_000_000 } }), ttsStatus = 200, imageStatus = 200 } = {}) {
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('api.anthropic.com/v1/messages')) return claude();
    if (u.includes('api.elevenlabs.io/v1/voices')) return Response.json({ voices: [{ voice_id: 'v1', name: 'Sia' }] });
    if (u.includes('api.elevenlabs.io/v1/text-to-speech/')) {
      if (ttsStatus !== 200) return Response.json({ detail: { status: 'quota_exceeded', message: 'no credits' } }, { status: ttsStatus });
      return new Response(new TextEncoder().encode(`MP3:${JSON.parse(init.body).text}`), { headers: { 'Content-Type': 'audio/mpeg' } });
    }
    if (u.includes('generativelanguage.googleapis.com')) {
      if (imageStatus !== 200) return Response.json({ error: { message: 'quota' } }, { status: imageStatus });
      return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }] } }] });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  calls.restore = () => { globalThis.fetch = real; };
  return calls;
}

test('routes: only the three services, with an app name', () => {
  assert.deepEqual(proxyRoute('/claude/svengelska/v1/messages'), { service: 'claude', app: 'svengelska', rest: '/v1/messages' });
  assert.equal(proxyRoute('/live'), null);
  assert.equal(proxyRoute('/claude/svengelska'), null);
  assert.equal(proxyRoute('/claude/../v1/messages'), null);
});

test('claude: the request goes on unchanged, with the key and the beta header added', async () => {
  const calls = upstreams();
  try {
    const e = env();
    const body = ask({ output_config: { effort: 'low' } });
    const res = await worker.fetch(send('/claude/svengelska/v1/messages?beta=true', {
      body, headers: { 'x-api-key': 'via-worker', 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' },
    }), e);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).content[0].text, 'Hej');
    assert.equal(res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages?beta=true');
    assert.equal(calls[0].headers['x-api-key'], 'sk-test', 'the phone\'s placeholder key is replaced');
    assert.equal(calls[0].headers['anthropic-version'], '2026-10-21');
    assert.equal(calls[0].headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
    assert.deepEqual(calls[0].body, body);
    // A million tokens each way on Haiku: 0.10 + 0.50 dollars.
    assert.ok(Math.abs((await spentToday(e, 'svengelska')) - 0.6) < 1e-9);
    assert.equal(await spentToday(e, 'italiano'), 0, 'each app has its own budget');
  } finally { calls.restore(); }
});

test('claude: a streamed answer reaches the phone whole and is booked from its usage events', async () => {
  const calls = upstreams({ claude: () => new Response(STREAM, { headers: { 'Content-Type': 'text/event-stream' } }) });
  try {
    const e = env();
    const res = await worker.fetch(send('/claude/italiano/v1/messages', { body: ask({ model: 'claude-opus-5-5', stream: true }) }), e);
    assert.equal(res.headers.get('content-type'), 'text/event-stream');
    assert.equal(await res.text(), STREAM);
    // Opus: (1000 + 2000 × 0.1) × $4 + 500 × $20, per million.
    assert.ok(Math.abs((await spentToday(e, 'italiano')) - (1200 * 4 + 500 * 20) / 1e6) < 1e-9);
  } finally { calls.restore(); }
});

test('claude: requests outside the app\'s ceilings never reach Anthropic', async () => {
  const calls = upstreams();
  try {
    const refused = async (app, body) => {
      const res = await worker.fetch(send(`/claude/${app}/v1/messages`, { body }), env());
      const said = await res.json();
      assert.equal(said.type, 'error', 'errors look like Anthropic\'s own');
      assert.equal(res.headers.get('X-Should-Retry'), 'false');
      return [res.status, said.error.message];
    };
    assert.deepEqual(await refused('svengelska', ask({ model: 'claude-fable-5-2' })), [400, 'model not allowed for this app: claude-fable-5-2']);
    assert.equal((await refused('svengelska', ask({ model: 'claude-sonnet-5-5' })))[0], 400, 'svengelska has no Sonnet');
    assert.equal((await refused('svengelska', ask({ max_tokens: 32000 })))[0], 400);
    assert.equal((await refused('italiano', ask({ max_tokens: 64000 })))[0], 400);
    assert.equal((await refused('italiano', ask({ max_tokens: undefined })))[0], 400);
    assert.deepEqual(await refused('italiano', ask({ tools: [{ type: 'web_search_20260318', name: 'web_search' }] })), [400, 'field not allowed here: tools']);
    assert.equal((await refused('italiano', ask({ speed: 'fast' })))[0], 400);
    assert.equal((await refused('italiano', ask({ fallbacks: [{ model: 'claude-fable-5-2' }] })))[0], 400);
    assert.equal((await refused('bromsfri', ask()))[0], 404, 'an app that is not listed');
    assert.equal(calls.length, 0);
    assert.equal(claudeProblem(ask({ fallbacks: 'default', system: 'x', thinking: { type: 'adaptive' } }), APPS.svengelska), null);
    assert.equal(claudeProblem(ask({ model: 'claude-opus-5-5', max_tokens: 32000, stream: true, fallbacks: [{ model: 'claude-sonnet-5-5' }] }), APPS.italiano), null);
  } finally { calls.restore(); }
});

test('claude: other paths, methods and origins are refused', async () => {
  const calls = upstreams();
  try {
    const e = env();
    assert.equal((await worker.fetch(send('/claude/italiano/v1/models/claude-opus-5-5', { method: 'GET' }), e)).status, 404);
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages/batches', { body: ask() }), e)).status, 404);
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages', { body: ask(), origin: 'https://evil.example' }), e)).status, 403);
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages', { body: ask(), origin: null }), e)).status, 403);
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages', { body: '{nope' }), e)).status, 400);
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages', { body: ask() }), env({ VOICE_CACHE: undefined }))).status, 500, 'no bucket, no budget, no service');
    assert.equal(calls.length, 0);
  } finally { calls.restore(); }
});

test('the preflight allows the headers the SDK asks to send', async () => {
  const pre = await worker.fetch(new Request('https://w.example/claude/italiano/v1/messages?beta=true', {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'anthropic-beta,anthropic-version,x-api-key,x-stainless-lang' },
  }), env());
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Headers'), 'anthropic-beta,anthropic-version,x-api-key,x-stainless-lang');
  const evil = await worker.fetch(new Request('https://w.example/claude/italiano/v1/messages', { method: 'OPTIONS', headers: { Origin: 'https://evil.example' } }), env());
  assert.equal(evil.status, 403);
});

test('the daily budget closes an app until tomorrow, and only that app', async () => {
  const calls = upstreams();
  try {
    const e = env();
    // Each fake answer costs $0.60 on Haiku; svengelska has $2 a day.
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await worker.fetch(send('/claude/svengelska/v1/messages', { body: ask() }), e)).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 429, 429]);
    assert.equal(calls.length, 4);
    const closed = await worker.fetch(send('/claude/svengelska/v1/messages', { body: ask() }), e);
    assert.equal((await closed.json()).error.type, 'budget_error', 'so the app can say what is wrong');
    assert.equal(closed.headers.get('X-Should-Retry'), 'false');
    // Speech draws on the same budget; the other app has its own.
    const speech = await worker.fetch(send('/tts/svengelska/v1/text-to-speech/v1', { body: { text: 'horse', model_id: 'eleven_multilingual_v2' } }), e);
    assert.equal(speech.status, 429);
    assert.equal((await speech.json()).detail.status, 'budget_error');
    assert.equal((await worker.fetch(send('/claude/italiano/v1/messages', { body: ask() }), e)).status, 200);
    const health = await (await worker.fetch(send('/health', { method: 'GET' }), e)).json();
    assert.deepEqual(health.apps.svengelska, { spentUsd: 2.4, dailyUsd: 2 });
    assert.equal(health.geminiKey, true);
  } finally { calls.restore(); }
});

test('the per-IP rate limit, and upstream errors, cost nothing', async () => {
  const calls = upstreams({ claude: () => Response.json({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }, { status: 529 }) });
  try {
    const e = env({ AI_LIMIT: fakeLimiter(1) });
    const first = await worker.fetch(send('/claude/italiano/v1/messages', { body: ask() }), e);
    assert.equal(first.status, 529, 'Anthropic\'s own error is passed on');
    assert.equal((await first.json()).error.type, 'overloaded_error');
    const second = await worker.fetch(send('/claude/italiano/v1/messages', { body: ask() }), e);
    assert.equal(second.status, 429);
    assert.equal((await second.json()).error.type, 'rate_limit_error');
    assert.equal(await spentToday(e, 'italiano'), 0);
  } finally { calls.restore(); }
});

test('speech: read once, then served from R2 to everybody', async () => {
  const calls = upstreams();
  try {
    const e = env({ TTS_LIMIT: fakeLimiter(1) });
    const say = text => send('/tts/svengelska/v1/text-to-speech/voiceA?output_format=mp3_44100_64', { body: { text, model_id: 'eleven_multilingual_v2' } });
    const r1 = await worker.fetch(say('although'), e);
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('Content-Type'), 'audio/mpeg');
    assert.equal(r1.headers.get('X-Source'), 'elevenlabs');
    assert.equal(new TextDecoder().decode(await r1.arrayBuffer()), 'MP3:although');
    assert.equal(calls[0].headers['xi-api-key'], 'xi-test');
    assert.equal(calls[0].url, 'https://api.elevenlabs.io/v1/text-to-speech/voiceA?output_format=mp3_44100_64');
    const spent = await spentToday(e, 'svengelska');
    assert.ok(Math.abs(spent - 8 * 0.0001) < 1e-9, 'eight characters');

    // The same word again: from the cache, free, and not held back by the rate limit.
    const r2 = await worker.fetch(say('although'), e);
    assert.equal(r2.headers.get('X-Source'), 'cache');
    assert.equal(new TextDecoder().decode(await r2.arrayBuffer()), 'MP3:although');
    assert.equal(calls.length, 1);
    assert.equal(await spentToday(e, 'svengelska'), spent);
    assert.ok([...e.VOICE_CACHE.store.keys()].some(k => k.startsWith('svengelska/voiceA/eleven_multilingual_v2/')));

    // A new word is a new reading, and that one the rate limit stops.
    assert.equal((await worker.fetch(say('though'), e)).status, 429);
    // Another voice, model, format or app is another clip.
    const other = await worker.fetch(send('/tts/italiano/v1/text-to-speech/voiceA?output_format=mp3_44100_64', { body: { text: 'although', model_id: 'eleven_multilingual_v2' } }), env());
    assert.equal(other.headers.get('X-Source'), 'elevenlabs');
  } finally { calls.restore(); }
});

test('speech: voices are listed, bad requests and upstream errors are passed back in ElevenLabs\' shape', async () => {
  const calls = upstreams({ ttsStatus: 401 });
  try {
    const e = env();
    const voices = await worker.fetch(send('/tts/italiano/v1/voices', { method: 'GET' }), e);
    assert.deepEqual(await voices.json(), { voices: [{ voice_id: 'v1', name: 'Sia' }] });
    assert.equal((await worker.fetch(send('/tts/italiano/v1/user/subscription', { method: 'GET' }), e)).status, 404, 'the account is not shown');

    const bad = async (path, body) => {
      const res = await worker.fetch(send(path, { body }), e);
      return [res.status, (await res.json()).detail.message];
    };
    assert.equal((await bad('/tts/italiano/v1/text-to-speech/v1', { text: '', model_id: 'eleven_v3' }))[0], 400);
    assert.equal((await bad('/tts/italiano/v1/text-to-speech/v1', { text: 'x'.repeat(5001), model_id: 'eleven_v3' }))[0], 400);
    assert.equal((await bad('/tts/italiano/v1/text-to-speech/v1?output_format=pcm_44100', { text: 'ciao', model_id: 'eleven_v3' }))[0], 400);
    assert.equal((await bad('/tts/italiano/v1/text-to-speech/..%2Fuser', { text: 'ciao', model_id: 'eleven_v3' }))[0], 404);
    const calledBefore = calls.length;
    assert.deepEqual(await bad('/tts/italiano/v1/text-to-speech/v1', { text: 'ciao', model_id: 'eleven_v3' }), [401, 'no credits']);
    assert.equal(calls.length, calledBefore + 1);
    assert.equal(await spentToday(e, 'italiano'), 0);
    assert.equal(e.VOICE_CACHE.store.size, 0, 'a failed reading is not cached');
  } finally { calls.restore(); }
});

test('images: only for apps and models that are listed, one flat charge each', async () => {
  const calls = upstreams();
  try {
    const e = env();
    const draw = (app, model) => send(`/gemini/${app}/v1beta/models/${model}:generateContent`, { body: { contents: [{ parts: [{ text: 'Una valigia blu' }] }] } });
    const res = await worker.fetch(draw('italiano', 'gemini-3.1-flash-image'), e);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).candidates[0].content.parts[0].inlineData.data, 'AAAA');
    assert.equal(calls[0].headers['x-goog-api-key'], 'g-test');
    assert.equal(calls[0].url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent');
    assert.equal(await spentToday(e, 'italiano'), 0.15);

    assert.equal((await worker.fetch(draw('svengelska', 'gemini-3.1-flash-image'), e)).status, 400, 'svengelska draws nothing');
    assert.equal((await worker.fetch(draw('italiano', 'veo-9'), e)).status, 400);
    assert.equal((await worker.fetch(send('/gemini/italiano/v1beta/models?pageSize=1', { method: 'GET' }), e)).status, 404);
    const noKey = await worker.fetch(draw('italiano', 'gemini-3.1-flash-image'), env({ GEMINI_API_KEY: undefined }));
    assert.equal(noKey.status, 500);
    assert.equal((await noKey.json()).error.message, 'GEMINI_API_KEY missing');
    assert.equal(calls.length, 1);
  } finally { calls.restore(); }
});

test('usage: read from a stream in any chunking, priced with the cache discounts', async () => {
  const chunked = size => new ReadableStream({
    start(c) {
      const bytes = new TextEncoder().encode(STREAM);
      for (let i = 0; i < bytes.length; i += size) c.enqueue(bytes.slice(i, i + size));
      c.close();
    },
  });
  for (const size of [1, 7, 4096]) {
    const u = await streamUsage(chunked(size));
    assert.deepEqual([u.model, u.input_tokens, u.cache_read_input_tokens, u.output_tokens], ['claude-opus-5-5', 1000, 2000, 500]);
  }
  assert.equal(claudeCost({ model: 'claude-haiku-5-5', input_tokens: 1e6, cache_creation_input_tokens: 1e6 }), 0.1 + 0.125);
  assert.equal(claudeCost({ input_tokens: 1e6 }, 'claude-sonnet-5-5'), 2, 'falls back on the model that was asked for');
  assert.equal(claudeCost({ model: 'claude-somebody-else', output_tokens: 1e6 }, 'nope'), 25, 'an unknown model is booked high');
  assert.equal(claudeCost(null, 'claude-opus-5-5'), 0);
});
