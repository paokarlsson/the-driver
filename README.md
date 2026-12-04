# The Driver

*as judged by the Countess*

A slim web app that captures your driving style with nothing but your phone's GPS and motion sensors, while a disdainful Swedish aristocrat comments on it in English. No OBD dongle, no install, nothing to sign up for. She is never satisfied.

## Status

First shell: a Start/Stop button and an info dialog. Coming next:

- Sensors: GPS, gyro and accelerometer (reused from [ecodriving](https://github.com/paokarlsson/ecodriving)).
- Driving profiles: Rally Hooligan, Panic Braker, Snail, Lead Foot, Jittery One, Saint and more, with a rolling live score and a whole-trip verdict.
- The Countess's voice: ElevenLabs v4 through a Cloudflare Worker that holds the key and caches clips in R2.

## Run locally

Any static server works, for example:

```sh
npx serve .
```

Published on GitHub Pages from `main` by `.github/workflows/pages.yml`.
