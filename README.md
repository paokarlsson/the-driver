# The Driver

*as judged by the Countess*

A slim web app that captures your driving style with nothing but your phone's GPS and motion sensors, while a disdainful Swedish aristocrat comments on it in English. No OBD dongle, no install, nothing to sign up for. She is never satisfied.

## Status

Sensors are in: Start asks for location and motion access, then records GPS, gyro and accelerometer to the phone (IndexedDB). `js/trip.js` turns that into braking, acceleration and cornering forces, trip statistics and driving events (hard brake, hard launch, hard corner). The gold dot in the dial shows the g-force live. `sensors.js`, `lateral.js`, `geo.js` and `rawstore.js` come from [ecodriving](https://github.com/paokarlsson/ecodriving); the phone's mounting is learnt automatically and remembered.

In devtools: `theDriver.trips()` lists saved trip summaries, `theDriver.current()` the drive in progress.

Coming next:

- Speed limits from OpenStreetMap.
- Driving profiles: Rally Hooligan, Panic Braker, Snail, Lead Foot, Jittery One, Saint and more, with a rolling live score and a whole-trip verdict.
- The Countess's voice: ElevenLabs v4 through a Cloudflare Worker that holds the key and caches clips in R2.

## Run locally and test

Any static server works, for example:

```sh
npx serve .
npm test
```

Sensors need HTTPS (or localhost) and a real phone.

Published on GitHub Pages from `main` by `.github/workflows/pages.yml`.
