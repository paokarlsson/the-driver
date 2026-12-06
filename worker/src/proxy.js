// Pass-through routes for the sibling apps (svengelska, italiano). The app
// builds its request exactly as it would for the real API and sends it here
// instead. The Worker checks it against the app's ceilings (apps.js), adds the
// key, forwards it, and books what it cost against the app's daily budget.
//
//   POST /claude/<app>/v1/messages                              Anthropic
//   GET  /tts/<app>/v1/voices  and  /v1/models                  ElevenLabs
//   POST /tts/<app>/v1/text-to-speech/<voice>                   ElevenLabs, cached in R2
//   POST /gemini/<app>/v1beta/models/<model>:generateContent    Google
//
// Answers and errors keep each provider's own shape, so the apps' existing
// handling of them works unchanged. The prompts stay in the apps: unlike
// /live, where the Countess's prompt is written here, these routes forward
// whatever a browser on an allowed origin sends. The ceilings and the budget
// are what limit the damage.
import { APPS, CLAUDE_PRICES, UNKNOWN_CLAUDE_PRICE, TTS_USD_PER_1000_CHARS, IMAGE_USD, TTS_MAX_CHARS } from './apps.js';

const ROUTE = /^\/(claude|tts|gemini)\/([a-z0-9][a-z0-9-]{0,39})(\/.*)$/;

const UPSTREAM = {
  claude: ['ANTHROPIC_URL', 'https://api.anthropic.com'],
  tts: ['ELEVENLABS_URL', 'https://api.elevenlabs.io'],
  gemini: ['GEMINI_URL', 'https://generativelanguage.googleapis.com'],
};
const upstream = (env, service) => env[UPSTREAM[service][0]] || UPSTREAM[service][1];

// The fields a Claude request may carry. Anything else (tools, fast mode,
// containers…) could cost more than the token prices the budget is counted on.
const CLAUDE_FIELDS = new Set([
  'model', 'max_tokens', 'system', 'messages', 'output_config', 'thinking',
  'stream', 'fallbacks', 'cache_control', 'metadata', 'stop_sequences',
]);

/** {service, app, rest} when the path is a pass-through route, else null. */
export function proxyRoute(pathname) {
  const m = ROUTE.exec(pathname);
  return m && { service: m[1], app: m[2], rest: m[3] };
}

export async function proxy(route, request, url, env, ctx, cors) {
  const fail = (status, message, kind) => failure(route.service, status, message, cors, kind);
  const app = APPS[route.app];
  if (!app) return fail(404, 'unknown app');
  // Without the bucket there is nowhere to keep the budget, and no budget means no limit.
  if (!env.VOICE_CACHE) return fail(500, 'the budget store (R2) is not bound');
  const call = { route, request, url, env, ctx, cors, app, fail, ip: request.headers.get('CF-Connecting-IP') || 'local' };
  try {
    if (route.service === 'claude') return await claude(call);
    if (route.service === 'tts') return await tts(call);
    return await gemini(call);
  } catch (e) {
    return fail(e.status || 502, e.message || 'failed');
  }
}

// ---------- Claude ----------

async function claude({ route, request, url, env, ctx, cors, app, fail, ip }) {
  if (request.method !== 'POST' || route.rest !== '/v1/messages') return fail(404, 'not found');
  if (!env.ANTHROPIC_API_KEY) return fail(500, 'ANTHROPIC_API_KEY missing');
  const text = await readText(request, 1_000_000);
  if (text === null) return fail(413, 'request too large');
  const body = parse(text);
  if (!body) return fail(400, 'bad json');
  const problem = claudeProblem(body, app);
  if (problem) return fail(400, problem);
  const stop = await gate(env, route.app, app, env.AI_LIMIT, ip);
  if (stop) return fail(429, stop.message, stop.kind);

  const headers = {
    'x-api-key': env.ANTHROPIC_API_KEY,
    'anthropic-version': request.headers.get('anthropic-version') || '2023-06-01',
    'content-type': 'application/json',
  };
  const beta = request.headers.get('anthropic-beta');
  if (beta) headers['anthropic-beta'] = beta;
  const res = await fetch(`${upstream(env, 'claude')}/v1/messages${url.search}`, { method: 'POST', headers, body: text });

  const out = passHeaders(res, cors, ['content-type', 'request-id', 'retry-after']);
  if (!res.ok || !res.body) return new Response(res.body, { status: res.status, headers: out });

  const book = usage => charge(env, route.app, claudeCost(usage, body.model));
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    const [toClient, toMeter] = res.body.tee();
    await later(ctx, streamUsage(toMeter).then(book).catch(() => undefined));
    return new Response(toClient, { status: 200, headers: out });
  }
  const answer = await res.text();
  const data = parse(answer);
  await later(ctx, book({ model: data?.model, ...(data?.usage || {}) }));
  return new Response(answer, { status: 200, headers: out });
}

/** Why the request is refused, or null when it is within the app's ceilings. */
export function claudeProblem(body, app) {
  for (const key of Object.keys(body)) {
    if (!CLAUDE_FIELDS.has(key)) return `field not allowed here: ${key}`;
  }
  if (!app.models.includes(body.model)) return `model not allowed for this app: ${String(body.model).slice(0, 60)}`;
  if (!Number.isInteger(body.max_tokens) || body.max_tokens < 1 || body.max_tokens > app.maxTokens) {
    return `max_tokens must be between 1 and ${app.maxTokens}`;
  }
  const fb = body.fallbacks;
  if (fb != null && fb !== 'default') {
    if (!Array.isArray(fb) || !fb.every(f => app.models.includes(f?.model))) return 'fallbacks may only name models allowed for this app';
  }
  return null;
}

/** Reads a server-sent event stream to its end and returns the usage it reported. */
export async function streamUsage(stream) {
  const usage = {};
  const take = line => {
    if (!line.startsWith('data:')) return;
    const event = parse(line.slice(5));
    if (event?.type === 'message_start') merge({ ...event.message?.usage, model: event.message?.model });
    // The closing event carries the output tokens, and repeats the other totals.
    if (event?.type === 'message_delta') merge(event.usage);
  };
  const merge = more => {
    for (const [k, v] of Object.entries(more || {})) if (v != null) usage[k] = v;
  };
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split('\n');
    rest = lines.pop();
    lines.forEach(take);
  }
  take(rest);
  return usage;
}

/** Dollars for one answer. Cache writes cost a quarter more than input, cache reads a tenth. */
export function claudeCost(usage, askedModel) {
  const [inPrice, outPrice] = CLAUDE_PRICES[usage?.model] || CLAUDE_PRICES[askedModel] || UNKNOWN_CLAUDE_PRICE;
  const n = k => Number(usage?.[k]) || 0;
  const input = n('input_tokens') + 1.25 * n('cache_creation_input_tokens') + 0.1 * n('cache_read_input_tokens');
  return (input * inPrice + n('output_tokens') * outPrice) / 1e6;
}

// ---------- ElevenLabs ----------

async function tts({ route, request, url, env, ctx, cors, app, fail, ip }) {
  if (!env.ELEVENLABS_API_KEY) return fail(500, 'ELEVENLABS_API_KEY missing');
  const base = upstream(env, 'tts');
  const key = { 'xi-api-key': env.ELEVENLABS_API_KEY };

  // The account's voices and models, so the app can offer a choice. Free to ask for.
  if (request.method === 'GET' && (route.rest === '/v1/voices' || route.rest === '/v1/models')) {
    if (env.TTS_LIMIT && !(await env.TTS_LIMIT.limit({ key: ip })).success) return fail(429, 'slow down', 'rate');
    const res = await fetch(base + route.rest, { headers: key });
    const out = passHeaders(res, cors, ['content-type']);
    if (res.ok) out['Cache-Control'] = 'private, max-age=3600';
    return new Response(res.body, { status: res.status, headers: out });
  }

  const voice = /^\/v1\/text-to-speech\/([A-Za-z0-9]{1,64})$/.exec(route.rest)?.[1];
  if (request.method !== 'POST' || !voice) return fail(404, 'not found');
  const format = url.searchParams.get('output_format') || 'mp3_44100_128';
  if (!/^mp3_\d+_\d+$/.test(format)) return fail(400, 'only mp3 output formats are served here');
  const text = await readText(request, 65536);
  if (text === null) return fail(413, 'request too large');
  const body = parse(text);
  if (!body || typeof body.text !== 'string' || !body.text || typeof body.model_id !== 'string') return fail(400, 'text and model_id are required');
  if (body.text.length > TTS_MAX_CHARS) return fail(400, `text is longer than ${TTS_MAX_CHARS} characters`);
  if (!/^[a-z0-9_.-]{1,64}$/.test(body.model_id)) return fail(400, 'bad model_id');

  // The same words in the same voice are the same clip, whoever asks: read once, kept in R2.
  const cacheKey = `${route.app}/${voice}/${body.model_id}/${await sha256(`${format}\n${text}`)}.mp3`;
  const out = { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, max-age=31536000', ...cors };
  const hit = await env.VOICE_CACHE.get(cacheKey);
  if (hit) return new Response(await hit.arrayBuffer(), { status: 200, headers: { ...out, 'X-Source': 'cache' } });

  const stop = await gate(env, route.app, app, env.TTS_LIMIT, ip);
  if (stop) return fail(429, stop.message, stop.kind);
  const res = await fetch(`${base}/v1/text-to-speech/${voice}?output_format=${format}`, {
    method: 'POST',
    headers: { ...key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: text,
  });
  if (!res.ok) return new Response(res.body, { status: res.status, headers: passHeaders(res, cors, ['content-type']) });
  const audio = await res.arrayBuffer();
  if (audio.byteLength > 0) {
    await later(ctx, Promise.all([
      env.VOICE_CACHE.put(cacheKey, audio, { httpMetadata: { contentType: 'audio/mpeg' }, customMetadata: { text: body.text.slice(0, 500) } }),
      charge(env, route.app, (body.text.length / 1000) * TTS_USD_PER_1000_CHARS),
    ]));
  }
  return new Response(audio, { status: 200, headers: { ...out, 'X-Source': 'elevenlabs' } });
}

// ---------- Gemini (images) ----------

async function gemini({ route, request, env, ctx, cors, app, fail, ip }) {
  const model = /^\/v1beta\/models\/([a-z0-9.-]{1,64}):generateContent$/.exec(route.rest)?.[1];
  if (request.method !== 'POST' || !model) return fail(404, 'not found');
  if (!app.imageModels.includes(model)) return fail(400, `model not allowed for this app: ${model}`);
  if (!env.GEMINI_API_KEY) return fail(500, 'GEMINI_API_KEY missing');
  const text = await readText(request, 65536);
  if (text === null) return fail(413, 'request too large');
  if (!parse(text)) return fail(400, 'bad json');
  const stop = await gate(env, route.app, app, env.AI_LIMIT, ip);
  if (stop) return fail(429, stop.message, stop.kind);

  const res = await fetch(`${upstream(env, 'gemini')}/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': env.GEMINI_API_KEY, 'Content-Type': 'application/json' },
    body: text,
  });
  if (res.ok) await later(ctx, charge(env, route.app, IMAGE_USD));
  return new Response(res.body, { status: res.status, headers: passHeaders(res, cors, ['content-type']) });
}

// ---------- Budget ----------

const spendKey = app => `_meta/spend/${app}/${new Date().toISOString().slice(0, 10)}`;

/** Dollars booked for the app so far today (UTC). */
export async function spentToday(env, app) {
  const obj = await env.VOICE_CACHE.get(spendKey(app));
  return obj ? Number(await obj.text()) || 0 : 0;
}

/** Adds to today's spend. Approximate when several answers finish at once. */
async function charge(env, app, usd) {
  if (!(usd > 0)) return;
  await env.VOICE_CACHE.put(spendKey(app), ((await spentToday(env, app)) + usd).toFixed(6));
}

/** Why the request must wait, or null: the per-IP rate limit, then the app's daily budget. */
async function gate(env, name, app, limiter, ip) {
  if (limiter && !(await limiter.limit({ key: ip })).success) return { kind: 'rate', message: 'slow down' };
  if ((await spentToday(env, name)) >= app.dailyUsd) {
    return { kind: BUDGET, message: 'the daily budget for this app is used up; it opens again at midnight UTC' };
  }
  return null;
}

// ---------- Helpers ----------

// How a spent budget is named in an error, so an app can tell it from an
// ordinary «slow down» and say something better than «try again in a minute».
const BUDGET = 'budget_error';

/** An error in the shape the provider itself would use, so the app can show it. */
function failure(service, status, message, cors, kind) {
  const claudeTypes = { 400: 'invalid_request_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error' };
  const budget = kind === BUDGET;
  const body = service === 'claude' ? { type: 'error', error: { type: budget ? BUDGET : claudeTypes[status] || 'api_error', message } }
    : service === 'tts' ? { detail: { status: budget ? BUDGET : 'proxy', message } }
    : { error: { code: status, status: budget ? BUDGET : 'PROXY', message } };
  // Trying again at once would not help: these are the Worker's own answers.
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'X-Should-Retry': 'false', ...(cors || {}) } });
}

function passHeaders(res, cors, names) {
  const out = { 'Cache-Control': 'no-store', ...(cors || {}) };
  for (const name of names) {
    const value = res.headers.get(name);
    if (value) out[name] = value;
  }
  return out;
}

async function readText(request, max) {
  if (Number(request.headers.get('Content-Length') || 0) > max) return null;
  const text = await request.text();
  return text.length > max ? null : text;
}

function parse(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
}

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

/** Work that may finish after the answer has been sent. In tests, with no ctx, it is awaited. */
async function later(ctx, promise) {
  if (ctx?.waitUntil) ctx.waitUntil(promise);
  else await promise;
}
