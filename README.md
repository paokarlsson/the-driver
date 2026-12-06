# The Driver

*as judged by the Countess*

A slim web app that captures your driving style with nothing but your phone's GPS and motion sensors, while a Swedish countess with an English boarding-school accent comments on it from the back seat. No OBD dongle, no install, nothing to sign up for. She is trying very hard to be nice. It is not going well.

- **App:** static files on GitHub Pages (`index.html`, `css/`, `js/`).
- **Worker:** a small Cloudflare Worker, which now lives in its own repo, [apps-backend](https://github.com/paokarlsson/apps-backend). For The Driver it does two jobs:
  - **Voice:** it holds the Claude and ElevenLabs keys, writes her lines with Claude, speaks them with ElevenLabs (Eleven v4) and caches the audio in R2.
  - **Speed limits:** it fetches speed limits from OpenStreetMap (Overpass) and caches them in R2 per map tile.

  The same Worker is the server for [svengelska](https://github.com/paokarlsson/svengelska) and [italiano](https://github.com/paokarlsson/italiano), which is why it moved out of this repo.

The app works without the Worker too: leave `js/config.js` empty and it just records your drive in silence, without speed limits.

---

## Contents

1. [How it works](#how-it-works)
2. [Voice setup](#voice-setup)
3. [Costs and limits](#costs-and-limits)
4. [Exporting a drive's log](#exporting-a-drives-log)
5. [Troubleshooting](#troubleshooting)
6. [Development](#development)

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

Everything about her lives in `src/countess.js` in [apps-backend](https://github.com/paokarlsson/apps-backend).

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

**Ready-made lines** are in `src/lines.js` in apps-backend. Edit freely; a line starting with `{n}` is held back until n drives.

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

## Voice setup

Her voice, her lines and the speed limits come from the Worker in [apps-backend](https://github.com/paokarlsson/apps-backend). Setting it up — the ElevenLabs voice, the API keys, the R2 bucket, the secrets and the deploy — is described step by step in its README, and so is trying the prompt (`npm run try-prompts`) and tuning her persona in `src/countess.js`.

Once it is deployed, point the app at it in `js/config.js`:

```js
export const VOICE_URL = 'https://the-driver-voice.<your-subdomain>.workers.dev';
```

Commit and push. GitHub Pages republishes, and she speaks on the next drive.

To try another Worker without committing, open the app once with `?voice=https://...`. The address is saved on that phone; `?voice=off` goes back to the default.

---

## Costs and limits

A typical drive has a greeting, a couple of style remarks, a few jabs and a verdict: roughly 6–10 live lines, so around 5–10 cents of ElevenLabs and a fraction of that in Claude. Ready-made lines are generated once and then served from R2 for free, and speed limits come from free public Overpass servers, cached for 30 days. The Worker's protection against a runaway bill — origin check, rate limits, `DAILY_LIVE_LIMIT` and spend limits — is described in [apps-backend](https://github.com/paokarlsson/apps-backend#costs-and-limits).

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

Errors from the Worker itself (`/health`, 403, 429, 502) are listed in [apps-backend](https://github.com/paokarlsson/apps-backend#troubleshooting).

| Symptom | Cause and fix |
|---|---|
| She greets and gives her verdict, but says nothing in between | Export the drive's log (above) and read `overview`. **A long `longestGapS`, or missing `beat` entries:** the phone locked or another app was in front, so the page was asleep; keep the app open on the screen. **`say` entries during the drive that you did not hear:** the phone played them somewhere else, typically a car's Bluetooth that connected after the greeting while the car was on another source. **No `say` entries and no `event`:** a calm drive only has the idle remarks every 4–7 minutes; look for `jab` entries and their `skipped` reason. **`live failed` and `prefetch failed`:** the Worker or the network; the error is in the entry. |
| No sound on iPhone | Check the ring/silent switch and the volume. Audio only starts after tapping Start. |
| She never asks for a name | She only asks once, before the first drive, and only when the voice is set up. Change or clear the name under the *i*. |
| Changed the voice and still hear the old one | You will not: the voice ID is part of the cache key. Old clips stay in R2 until you delete them in the dashboard. |
| No speed limit shown | The road has no `maxspeed` in OpenStreetMap (common on small roads), or the tile could not be fetched. `curl "$URL/limits?tile=…"` shows the roads; a 503 means all Overpass servers were busy, so the phone retries after 30 s. You can add missing limits at [openstreetmap.org](https://www.openstreetmap.org). |

---

## Development

```sh
npm test                      # app tests (no keys needed)
python3 -m http.server 8080   # serve the app on http://localhost:8080
```

**Running the Worker locally:** see [apps-backend](https://github.com/paokarlsson/apps-backend#development). Then open `http://localhost:8080/?voice=http://localhost:8787`.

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
