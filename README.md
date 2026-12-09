# Ambient Pads

A free, single-page web app that plays a sustained ambient pad in any of the 12 keys, so musicians can layer over it without extra software (built with worship music in mind, but it works for anything). Self host it for yourself or for others.

- Static files only: plain HTML, CSS and JavaScript (ES modules). No framework, no build step, no runtime dependencies.
- All sound is synthesised in the browser with the Web Audio API. There are no audio files.
- No backend, accounts, analytics or external requests of any kind. It works offline once loaded.
- Installable as an app on a phone (web app manifest and icons).

## Run it

```bash
docker compose up --build
```

Then open <http://localhost:8080>. The site is served by Caddy from one container.

Because every URL is relative, you can also put the contents of `site/` at a domain root or in a subfolder such as `/ambient-pads/` on any static host.

> Offline use and "install as app" need a secure context: `https://`, or `http://localhost`. Over plain `http://` on a LAN address the pad still plays, but the service worker will not register.
>
> iPhones: the hardware silent switch mutes Web Audio. Turn it off if you hear nothing.

## Use it

1. Pick a key (C to B). The current key is highlighted.
2. Tap **Play**. Sound never starts by itself; audio is created only when you tap.
3. Change key at any time: the old key crossfades into the new one over 3 seconds. Play and Stop fade over 2 seconds.
4. **Volume** uses a squared curve. **Tone** sets the filter (about 300 Hz to 6 kHz, logarithmic) and the level of the upper octave. **Motion** sets how much slow movement (0.05 to 0.2 Hz) is applied to filter, detune and pan; at 0 there is no LFO movement.

Your last key and slider positions are saved in the browser.

## The sound

Each key plays its root in two octaves plus the fifth (no third), with three slightly detuned oscillators per note. Roots run from A2 (110 Hz) to G#3 (207.65 Hz), equal temperament, A4 = 440 Hz. Chain: oscillators, low-pass filter, reverb (impulse response generated in code), master gain, limiter, output. A final soft ceiling keeps the output below -3 dBFS.

The three oscillators per note beat against each other slowly. That is the chorus of the pad and is present at any Motion setting.

## Layout

```
site/                  everything the browser loads
site/audio/engine.js   the pad synthesiser, no DOM code
site/app.js            controls and saved settings
site/sw.js             service worker (offline)
tests/                 Playwright tests
tools/make-icons.mjs   dev tool that renders the PNG icons (npm run icons)
Dockerfile, Caddyfile, docker-compose.yml
```

## Tests

Dev dependencies are for tests only. The tests use the Chrome already installed at `$CHROME_PATH`; they never download a browser.

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install
CHROME_PATH=/path/to/chrome npm test
```

To run the same tests against the Docker container (this also exercises Caddy's real headers and Content-Security-Policy; the subfolder tests are skipped because the container serves the root):

```bash
docker compose up --build -d
PAD_URL=http://localhost:8080 CHROME_PATH=/path/to/chrome npm test
docker compose down
```

What they measure:

- **Audio** (real engine rendered in an `OfflineAudioContext`): not silent at default settings and silent at volume 0; peak below -3 dBFS at maximum volume, tone and motion in all 12 keys and during key crossfades; root frequency within 1% for every key, nothing below the root, a clear fifth, no third; Tone raises the upper octave and brightness; Motion 0 is steady and Motion 1 moves; no sample-step clicks on play, stop, key change or any slider move; fade shapes and true silence after Stop.
- **Interface:** no `AudioContext` before the Play tap, 12 keys with one highlighted, saved settings, keyboard use, accessible names, contrast, no scrolling and 48 px minimum targets from 320x568 to desktop in portrait and landscape, no external requests.
- **Offline and subfolder:** the same checks at `/` and at `/ambient-pads/`, including reloading offline and playing from the cache.

The tests cannot tell you whether it sounds good. Listen to it.
