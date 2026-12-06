# The Driver

*as judged by the Countess*

A slim web app that captures your driving style with nothing but your phone's GPS and motion sensors, while a Swedish countess with an English boarding-school accent comments on it from the back seat. No OBD dongle, no install, nothing to sign up for. She is trying very hard to be nice. It is not going well.

- **App:** static files on GitHub Pages (`index.html`, `css/`, `js/`).
- **Worker:** a small Cloudflare Worker (`worker/`). It does two jobs:
  - **Voice:** it holds the Claude and ElevenLabs keys, writes her lines with Claude, speaks them with ElevenLabs (Eleven v4) and caches the audio in R2.
  - **Speed limits:** it fetches speed limits from OpenStreetMap (Overpass) and caches them in R2 per map tile.
  - **Keys for the sibling apps:** [svengelska](https://github.com/paokarlsson/svengelska) and [italiano](https://github.com/paokarlsson/italiano) send their Claude, ElevenLabs and Gemini requests through it, so nobody has to paste a key into those apps. See [Lending the keys to svengelska and italiano](#lending-the-keys-to-svengelska-and-italiano).

The app works without the Worker too: leave `js/config.js` empty and it just records your drive in silence, without speed limits.

---

## Contents

1. [How it works](#how-it-works)
2. [Voice setup (Cloudflare, step by step)](#voice-setup-cloudflare-step-by-step)
3. [Trying the prompt](#trying-the-prompt)
4. [Costs and limits](#costs-and-limits)
5. [Exporting a drive's log](#exporting-a-drives-log)
6. [Troubleshooting](#troubleshooting)
7. [Development](#development)

---

## How it works

```
 Phone (GitHub Pages)                    Cloudflare Worker                    APIs
 ────────────────────                    ─────────────────                    ────
 GPS + gyro + accelerometer
   → js/trip.js: g-forces, events,
     style changes, trip summary
 GPS fix: which ~1 km tile? ─ GET /limits?tile=I_J ─► R2 cache? ──────────► Overpass (OpenStreetMap)
   ◄── roads + limits; matched to the road you are on, on the phone
 Driving event ──── POST /bank ───────►  pick a ready-made line ─► R2 cache? ─► ElevenLabs (once)
 Greeting, style change, idle jab,
 verdict ────────── POST /live ───────►  Claude writes a line ───────────────► Claude API
                                         ElevenLabs speaks it ───────────────► ElevenLabs
            ◄─────── audio/mpeg + X-Line header (the text) ──────
```

### What she reacts to

| When | Line from | Why |
|---|---|---|
| First tap on Start | ready-made (`askName`) | She asks your name and you type it in (no microphone). From then on she calls you something *almost* right. You may refuse, which she remarks on. |
| Start | Claude (`greeting`) | Personal, knows your (wrong) name and how many drives you have done. |
| Hard braking ≥ 0.30 g, hard launch ≥ 0.25 g, hard corner ≥ 0.35 g | ready-made | Must play instantly, so these are prefetched at start. |
| Speeding: over the limit by 6 km/h or 10 % (whichever is more) for 5 s | ready-made | At most once a minute. The limit comes from OpenStreetMap; where the road has none, nothing is judged. |
| Style changes (calm ↔ rough over a few minutes) | Claude (`calmer` / `wilder`) | "Oh, suddenly we are careful? Did you spot a policeman?" |
| Every 4–7 minutes of quiet driving | Claude (`jab`) | Idle remarks. If the car is standing still when one is due, she tries again every 20 s until it moves. |
| Once per drive, 10–20 minutes in | Claude (`phoneCall`) | An old phone rings in the back seat. She takes the call (Gullan, Pippa, the Admiral…) and talks without a filter, including about "the new chauffeur", as if you could not hear. Try it at once with `theDriver.call()` in the console. |
| Stop | Claude (`verdict`) | Names your driving profile and dismisses you. |

If Claude or the network fails, she falls back to a ready-made line of the same kind.

She can only watch and speak while the app is open on the screen. With the phone locked or another app in front, the browser puts the page to sleep: no GPS, no sensors, no voice. The app keeps the screen awake while you drive; where the phone refuses that, it says so under the dial.

### Who she is

Everything about her lives in `worker/src/countess.js`.

- **`SYSTEM_PROMPT`, her manner:**
  - Haughty, never satisfied, prim on the surface with a saucy streak (British-comedy innuendo, never explicit).
  - In about one line in three she gives something away about herself between the lines.
  - She never asks the driver anything, never gives driving advice and never encourages faster or rougher driving.
- **`WORLD`, her world:** always known to her, and used at most once per line.
  - **Rivals:** Baroness "Gullan" Bonde-Pomp and Mrs Ahlström-Hägg of Djursholm.
  - **Men and acquaintances:** the late Count Fredrik, the Admiral who keeps inviting her to bridge, her neighbour Fru Lundqvist.
  - **Places:** Östermalm versus Södermalm, Båstad in July, the Opera Bar.
  - **Opinions:** absurdly aristocratic, for example that everything was better before 1975, oat milk and electric scooters are the end, and the King cycles.
  - **Limits:** she never takes sides on real political parties or politicians, and never mocks real groups of people. The joke is always on her own snobbery.
- **`BACKSTORY`, her secrets:** they unlock chapter by chapter over your drives. Only drives of at least 1 km count, and Claude only ever sees the chapters you have reached.
  - **Drive 1:** a grand countess.
  - **Drive 2:** the bank has taken everything but the pearls.
  - **Drive 3:** three husbands, one with suspiciously failing brakes.
  - **Later:** a ski instructor in 1971, one elderly dachshund called Prins Bertil, a title bought from a catalogue, her memoirs.
  - **Drive 20:** you are in her will. You get the hat.

**Ready-made lines** are in `worker/src/lines.js`. Edit freely; a line starting with `{n}` is held back until n drives.

### Speed limits

- **Map tiles:** the phone asks the Worker for the map tile it is in, about 1 × 1 km (`GET /limits?tile=5933_903`). Near a tile edge it also asks for the neighbouring tile.
- **Fetching and caching:** the Worker fetches all drivable roads in the tile from Overpass, with their `maxspeed` tags, including Swedish zones like `SE:urban` and per-direction limits. It stores a compact version in R2 for 30 days, so each tile is fetched from Overpass about once a month, whoever drives there. If Overpass is down, it serves an older copy.
- **Matching to your road:** the phone matches each GPS fix to the nearest road, using the driving direction to pick the right road at crossings. A new limit must be seen on 3 fixes in a row before it applies.
- **On screen:** the limit is shown next to the speed, as in "54 km/h · limit 50".

### Privacy

- **Stays on the phone:** the recordings and your name (IndexedDB / localStorage). A recording only leaves the phone when you export it yourself under the *i*.
- **Sent for her lines:** only a few numbers about the drive (g-forces, speeds, minutes, counts).
- **Sent for speed limits:** only which ~1 km map tiles you pass through, never your exact position.
- **Cleaned first:** free text from the phone, such as your name, is reduced to plain letters before it reaches Claude.

---

## Voice setup (Cloudflare, step by step)

You need about 20 minutes. All commands are run from the `worker/` folder.

### 0. What you need

| Thing | Where | Cost |
|---|---|---|
| Cloudflare account | [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) | Free plan is enough |
| Node.js 20 or newer | [nodejs.org](https://nodejs.org) | Free |
| Anthropic API key | [console.anthropic.com](https://console.anthropic.com) → API keys | Pay per use (small) |
| ElevenLabs API key | [elevenlabs.io](https://elevenlabs.io) → Developers → API keys | Pay per character |

### 1. Create her voice in ElevenLabs

1. In ElevenLabs, open **Voices → Voice Design** (or browse the **Voice Library**).
2. Describe her. For example:
   > *An elderly Swedish aristocratic woman in her eighties speaking English with a refined, old-fashioned British boarding-school accent and a faint Swedish lilt. Haughty, dry, theatrical, unimpressed. Slow, precise delivery with dramatic pauses.*
3. Generate a few previews and save the one you like.
4. Open the saved voice and copy its **Voice ID** (a string like `21m00Tcm4TlvDq8ikWAM`).

Lines use Eleven v4 delivery tags such as `[sighs]` and `[scoffs]`, so pick a voice that performs them well.

### 2. Create the API keys

- **Anthropic:**
  - Console → **API keys** → *Create key*. Copy it (starts with `sk-ant-`).
  - Under **Limits**, set a monthly spend limit (for example $5).
- **ElevenLabs:**
  - **Developers → API keys** → *Create*. Copy it.
  - If you can choose permissions, *Text to Speech* access is all the Worker needs.
  - Set a credit limit on the key if your plan offers one.

Never commit these keys or put them in the app. They only go into Cloudflare as secrets (step 6).

### 3. Install and log in to Cloudflare

```sh
cd worker
npm install
npx wrangler login        # opens the browser; approve access
```

### 4. Create the R2 bucket (audio cache)

R2 has to be enabled once per account: in the Cloudflare dashboard, open **R2 Object Storage** and click *Get started*. The free tier is 10 GB with no egress fees; Cloudflare may ask for a card even for the free tier. Then:

```sh
npx wrangler r2 bucket create the-driver-voice-cache
```

### 5. Edit `worker/wrangler.toml`

Change two lines under `[vars]`:

```toml
ALLOWED_ORIGINS = "https://paokarlsson.github.io"   # where the app is served from
VOICE_ID = "PASTE_YOUR_VOICE_ID_HERE"                # from step 1
```

Everything else can stay as it is:

- **`CLAUDE_MODEL`**: Claude Haiku, which is fast and cheap.
- **`TTS_MODEL`**: Eleven v4. Use `eleven_v4_turbo` for less delay.
- **`DAILY_LIVE_LIMIT`**: a soft daily cap on Claude-written lines.
- **Rate limits:** each IP may make at most 6 live, 40 ready-made and 30 map-tile requests per minute.

### 6. Add the secrets

```sh
npx wrangler secret put ANTHROPIC_API_KEY     # paste the sk-ant-... key, Enter
npx wrangler secret put ELEVENLABS_API_KEY    # paste the ElevenLabs key, Enter
```

### 7. Deploy

```sh
npx wrangler deploy
```

It prints the Worker's address, something like `https://the-driver-voice.<your-subdomain>.workers.dev`.

### 8. Check it

```sh
URL=https://the-driver-voice.<your-subdomain>.workers.dev
ORIGIN=https://paokarlsson.github.io

# Configuration: every value should be true
curl -s -H "Origin: $ORIGIN" $URL/health

# A ready-made line (the first call generates it, the next ones come from R2)
curl -s -D - -o bank.mp3 -X POST -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"kind":"hardBrake"}' $URL/bank | grep -i x-line

# Speed limits for one map tile (central Stockholm); the second call says X-Source: cache
curl -s -D - -H "Origin: $ORIGIN" "$URL/limits?tile=5933_903" | head -c 600

# A line written by Claude
curl -s -D - -o live.mp3 -X POST -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"kind":"verdict","driverName":"Pär","tripsBefore":3,"trip":{"movingMin":24,"distanceKm":19,"maxKmh":96,"counts":{"hardBrake":3,"hardAccel":1,"hardCorner":2},"styleChanges":["wilder","calmer"]}}' \
  $URL/live | grep -i x-line
```

The `X-Line` header holds the spoken text (URL-encoded). Open `bank.mp3` and `live.mp3` to hear her.

### 9. Point the app at the Worker

In `js/config.js`:

```js
export const VOICE_URL = 'https://the-driver-voice.<your-subdomain>.workers.dev';
```

Commit and push. GitHub Pages republishes, and she speaks on the next drive.

To try another Worker without committing, open the app once with `?voice=https://...`. The address is saved on that phone; `?voice=off` goes back to the default.

### Using the same Worker for more apps

- **One Worker and bucket for several apps:** each app sends its own `app` name (for example `bromsfri`), and audio is stored under `<app>/<voice>/<model>/` so it never mixes.
- **Different voices per app:** add an app → voice map in `wrangler.toml`, for example `VOICES = "{\"bromsfri\": \"another-voice-id\"}"`.
- **Allowing another site:** add its address to `ALLOWED_ORIGINS`, comma-separated.

### Lending the keys to svengelska and italiano

The two sibling apps keep their own prompts and build their requests exactly as they would for Anthropic, ElevenLabs and Google. They send them to this Worker instead, and it adds the key and forwards them (`worker/src/proxy.js`):

| Route | Goes to | Notes |
|---|---|---|
| `POST /claude/<app>/v1/messages` | Anthropic | Streamed answers pass straight through. |
| `GET /tts/<app>/v1/voices`, `/v1/models` | ElevenLabs | So the app can pick voices. The account's usage is not exposed. |
| `POST /tts/<app>/v1/text-to-speech/<voice>` | ElevenLabs | Cached in R2: the same words in the same voice are read once, for everybody. |
| `POST /gemini/<app>/v1beta/models/<model>:generateContent` | Google | italiano's book covers. |
| `PUT /tts/<app>/v1/clips/<voice>?model_id=&output_format=` | R2 | A clip the app already has (text in `X-Clip-Text`, URI-encoded) goes into the speech cache under the key a reading would get, so the next request for it is a free hit. Never replaces a clip that is there. |
| `PUT` / `GET /files/<app>/<kind>/<id>` | R2 | The app's own files; only kinds listed in `apps.js` (italiano: `covers`). PNG, JPEG or WebP, checked against the bytes. A new PUT replaces the old file. |

This is a different kind of route from `/bank` and `/live`. There the prompt is written in the Worker, so the worst a stranger can get is one of her lines. Here the Worker forwards whatever a browser on an allowed origin sends, and `curl` can pretend to be that browser. What limits the damage is in `worker/src/apps.js`:

- **Only listed apps**, each with the models it actually uses and the largest answer it asks for. Tools, fast mode and other fields that cost extra are refused.
- **A daily budget per app, in dollars:** $2 for svengelska and $4 for italiano. Claude is counted from the token usage in each answer, speech per character, images at a flat rate. When it is used up the app gets 429 until midnight UTC and says so on screen.
- **Per-IP rate limits:** 20 Claude or image requests and 120 new speech clips a minute, and 300 uploads a minute.
- **Uploads** are mp3 up to 4 MB or images up to 6 MB, and at most 300 MB per app per day. A speech request may carry only `text`, `model_id` and `language_code`, so a cached or uploaded clip always fits the request that finds it.

To turn it on:

1. Gemini needs one more secret, and only if italiano should draw covers: `npx wrangler secret put GEMINI_API_KEY`.
2. `npx wrangler deploy`.
3. `curl -s -H "Origin: $ORIGIN" $URL/health` now also shows `geminiKey`, `proxyRateLimit`, and under `apps` what each app has spent and uploaded today.

To change a budget or the allowed models, edit `worker/src/apps.js` and deploy. The apps have no keys of their own any more: everything goes through the Worker.

---

## Trying the prompt

Hear what she says before anyone drives. The script generates realistic driving situations and runs them through the same prompt code as the Worker:

```sh
cd worker
ANTHROPIC_API_KEY=sk-ant-... npm run try-prompts            # 12 lines as text
ANTHROPIC_API_KEY=sk-ant-... npm run try-prompts -- 30      # 30 lines

# Also speak them and save MP3s in worker/out/
ANTHROPIC_API_KEY=... ELEVENLABS_API_KEY=... VOICE_ID=... npm run try-prompts -- 8 --speak
```

Tune `SYSTEM_PROMPT`, `WORLD`, `BACKSTORY` and `KINDS` in `worker/src/countess.js` until she sounds right, then `npx wrangler deploy` again.

---

## Costs and limits

- **ElevenLabs:**
  - Eleven v4 costs about $0.08 per 1,000 characters through the API, and a line is about 100 characters.
  - Ready-made lines are generated once each and then served from R2 for free. All of them together cost well under $1.
  - A typical drive has a greeting, a couple of style remarks, a few jabs and a verdict: roughly 6–10 live lines, so around 5–10 cents.
- **Claude:** Haiku is a small fraction of the ElevenLabs cost per line.
- **Cloudflare:** Workers (100,000 requests a day) and R2 (10 GB) are free at this scale.
- **Overpass (speed limits):** free public servers run by volunteers. Because tiles are cached for 30 days in R2, a whole office driving the same roads costs Overpass only a handful of requests.

**Protection against a runaway bill**

- **Origin check:** the Worker only answers browsers on `ALLOWED_ORIGINS`.
- **Rate limit:** each IP gets at most 6 live lines a minute.
- **`DAILY_LIVE_LIMIT`:** caps Claude-written lines per day across everybody (default 300).
- **Daily budgets for the sibling apps:** svengelska and italiano each have a dollar budget per day; see [Lending the keys](#lending-the-keys-to-svengelska-and-italiano).
- **Spend limits:** set them in the Anthropic, ElevenLabs and Google consoles as a final backstop. With the sibling apps on the same keys, this matters more than before.

---

## Exporting a drive's log

Under the *i*, pick a drive and tap **Export log**. The phone's share sheet opens with one JSON file (AirDrop, Files, mail…); where files cannot be shared, it is saved as a download. A 15-minute drive is about 4–5 MB, most of it motion samples. Drives that were never stopped (the page was closed mid-drive) are listed too.

The file holds, in this order:

| Part | What it is |
|---|---|
| `overview` | Number of GPS and motion samples and the **longest gap** in each, plus every line she spoke, how many were skipped and how many live lines failed. |
| `trip` | The summary saved at Stop: distance, times, g-forces, event counts, sensor counts. |
| `log` | The journal, one entry per line, with `t` in seconds since Start. |
| `gps`, `motion` | The raw recordings as tables (`fields` + `rows`). `rawT0` is the time of row time 0, in seconds since 1970. |

Journal entries (`k`):

| `k` | Meaning |
|---|---|
| `start`, `stop` | App version, permissions, whether it runs from the home screen; the summary at the end. |
| `beat` | Every 30 s: speed, distance, sample counts, whether she is talking, whether the page is visible. **Missing beats mean the phone had put the app to sleep.** |
| `page`, `screenLock` | The page was hidden or shown; the screen wake lock was taken, released, refused or is unsupported. |
| `gps`, `motion` | First fix, GPS errors, first motion sample. |
| `event`, `style`, `jab`, `call` | What the drive triggered. A `jab` with `skipped` says why she kept quiet. |
| `voice` | Everything about a line: `live` (with the time it took), `live failed` (with the error), `prefetch failed`, `skipped` (with why), `say` (the text), `paused`, and `said` with how the clip ended: `ended`, `interrupted`, `gave up` (the phone paused it and never resumed) or `not played: <reason>`. |

Drives recorded before the journal existed export with an empty `log`; the `overview` gaps and the `trip` summary still tell most of the story.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| She greets and gives her verdict, but says nothing in between | Export the drive's log (above) and read `overview`. **A long `longestGapS`, or missing `beat` entries:** the phone locked or another app was in front, so the page was asleep; keep the app open on the screen. **`say` entries during the drive that you did not hear:** the phone played them somewhere else, typically a car's Bluetooth that connected after the greeting while the car was on another source. **No `say` entries and no `event`:** a calm drive only has the idle remarks every 4–7 minutes; look for `jab` entries and their `skipped` reason. **`live failed` and `prefetch failed`:** the Worker or the network; the error is in the entry. |
| `/health` shows `"anthropicKey": false` or `"elevenlabsKey": false` | The secret is missing. Run `npx wrangler secret put …` again, then `npx wrangler deploy`. |
| `"originAllowed": false`, or 403 in the browser console | The app's address is not in `ALLOWED_ORIGINS`. Use exactly the origin, e.g. `https://paokarlsson.github.io`, without a path or trailing slash. |
| 502 with `ElevenLabs 401` | Wrong ElevenLabs key, or the key lacks text-to-speech permission. |
| 502 with `ElevenLabs 404` or `voice_not_found` | Wrong `VOICE_ID`. |
| 502 with `Claude 401` / `Claude 404` | Wrong Anthropic key, or a model name your account cannot use. Check `CLAUDE_MODEL`. |
| 429 `slow down` | Per-IP rate limit; wait a minute. |
| svengelska or italiano says the daily budget is used up | The app's budget in `worker/src/apps.js` was reached; `/health` shows the spend under `apps`. It opens again at midnight UTC. Raise `dailyUsd` and deploy. |
| svengelska or italiano gets 400 `model not allowed` or `field not allowed here` | The app asks for something outside its entry in `worker/src/apps.js`. Add the model or raise `maxTokens` there and deploy. |
| 429 `daily limit reached` | `DAILY_LIVE_LIMIT` was hit; she falls back to ready-made lines until tomorrow (UTC). |
| No sound on iPhone | Check the ring/silent switch and the volume. Audio only starts after tapping Start. |
| She never asks for a name | She only asks once, before the first drive, and only when the voice is set up. Change or clear the name under the *i*. |
| Changed the voice and still hear the old one | You will not: the voice ID is part of the cache key. Old clips stay in R2 until you delete them in the dashboard. |
| No speed limit shown | The road has no `maxspeed` in OpenStreetMap (common on small roads), or the tile could not be fetched. `curl "$URL/limits?tile=…"` shows the roads; a 503 means all Overpass servers were busy, so the phone retries after 30 s. You can add missing limits at [openstreetmap.org](https://www.openstreetmap.org). |
| See what the Worker is doing | `npx wrangler tail` streams its logs live. |

---

## Development

```sh
npm test                      # app + Worker tests (no keys needed; APIs are faked)
python3 -m http.server 8080   # serve the app on http://localhost:8080
```

**Running the Worker locally:**

1. Create `worker/.dev.vars`; it is git-ignored. Example:

   ```
   ANTHROPIC_API_KEY=sk-ant-...
   ELEVENLABS_API_KEY=...
   VOICE_ID=...
   ALLOW_LOCALHOST=true
   ```

2. Run `cd worker && npx wrangler dev`.
3. Open `http://localhost:8080/?voice=http://localhost:8787`.

The local Worker uses a local R2 and the real APIs. `ANTHROPIC_URL`, `ELEVENLABS_URL`, `GEMINI_URL` and `OVERPASS_URL` can point it at fakes.

Sensors need HTTPS (or localhost) and a real phone. In the browser console:

- `theDriver.trips()` lists saved trip summaries.
- `theDriver.current()` shows the drive in progress.
- `theDriver.log()` shows the journal of the drive in progress, or of the last one.
- `theDriver.call()` makes her phone ring now (handy for demos).

**Files**

| | |
|---|---|
| `js/app.js` | UI, start/stop, wiring |
| `js/trip.js` | g-forces, events, style changes, trip summary |
| `js/voice.js` | fetching and playing her lines |
| `js/export.js` | a drive's log as one JSON file |
| `js/name.js` | tidying the typed name |
| `js/limits.js` | map tiles from the Worker, matching to the road you are on |
| `js/config.js` | the Worker's address |
| `js/sensors.js`, `lateral.js`, `geo.js`, `rawstore.js` | from [ecodriving](https://github.com/paokarlsson/ecodriving): sensors, mounting-independent g-force, raw data storage |
| `worker/src/index.js` | the Worker: CORS, rate limits, R2 cache, Claude, ElevenLabs |
| `worker/src/countess.js` | persona, world, backstory, prompt building and output cleanup |
| `worker/src/limits.js` | speed limits: Overpass query, `maxspeed` parsing, compact tiles, R2 cache |
| `worker/src/proxy.js` | pass-through routes for svengelska and italiano: checks, forwarding, speech cache, daily budget |
| `worker/src/apps.js` | which apps may use the pass-through, with their models and budgets |
| `worker/src/lines.js` | ready-made lines |
| `worker/scripts/try-prompts.mjs` | try the prompt against the real APIs |
