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
2. Tap a piano key. The pad starts in that key and the key lights yellow. Sound never starts by itself; audio is created only when you tap.
3. Tap another key to crossfade to it over 3 seconds. Tap the lit key, or **Fade Out** (top right), to stop; both fade over 2 seconds.
4. **Presets 1-3** keep a key and Volume, Tone and Motion for each song. Tapping an empty preset stores the current sound in it; while a preset is lit, every change you make is saved into it. Tapping a saved preset crossfades the key and glides the sliders over 3 seconds (and starts the pad if it was stopped).

Volume, Tone and Motion are horizontal faders with a ridged cap and tick marks. Volume shows its percentage; Tone is marked Warm to Bright and Motion Less to More, so it is clear which way to push.

The layout is landscape first (sliders top left, presets and Fade Out top right, one octave of piano keys across the bottom) and still fits one screen in portrait down to 360 px wide.
4. **Volume** uses a squared curve. **Tone** sets the filter (about 300 Hz to 2.8 kHz, logarithmic) and the level of the upper octave. The top of the knob is deliberately modest: it is the point beyond which the pad was too bright. **Motion** sets how much slow movement (0.05 to 0.2 Hz) is applied to filter, detune and pan; at 0 there is no LFO movement.

Your last key and slider positions are saved in the browser.

## The sound

Each key plays its root and fifth as a quieter foundation, with the root an octave up and the fifth above that leading (never a third), in two layers:

- **Pad:** three oscillators per note: a dominant centre voice, plus two weaker voices detuned about 26 cents either way and panned hard left and right. Soft-edged waves (harmonics fall off faster than a sawtooth).
- **Strings, underneath:** a three-voice bowed-string ensemble on the same notes, built the same way, slowly drifting in pitch with Motion, each darkened and given a low-mid body resonance. It sits below the pad in level.

The keys are loudness-matched (a per-key trim measured from the engine, glided over the crossfade): without it they differed by almost 7 dB, and changing key sounded like a dip or a jump. A note that two keys share (a fourth or fifth apart) keeps sounding through a key change and is never crossfaded against a copy of itself. Notes use equal temperament, so shared notes are the exact same pitch.

Roots run from A2 (110 Hz) to G#3 (207.65 Hz), equal temperament, A4 = 440 Hz. Chain: oscillators, low-pass filter (two stages, 24 dB/oct, driven by Tone), reverb (dark impulse response generated in code), a gentle fixed warmth EQ, master gain, limiter, output. The limiter and a final soft ceiling are safety stages: at maximum settings they stay idle, so the output is linear and peaks stay below -3 dBFS.

The detuned oscillators beat against the centre voice. That chorus is present at any Motion setting. The side voices are kept to about a fifth of the centre's strength on purpose: detuned oscillators of equal strength beat down to near silence every second or two, which showed up as a brief dropout after some key changes. With one dominant oscillator per note, and shared notes kept sounding, the worst dip measured on 36 key changes is about -2 dB (it was -8.6 dB offline and -17 dB in a real-time run). A second, real-time-only cause was fades scheduled at the current clock time: the browser could apply them late and leave the new notes silent until the end of the 3 s crossfade. Fades now start 0.1 s ahead (`SCHEDULE_LEAD` in `engine.js`). Measured in Chrome with an AudioWorklet meter over 14 random key changes, the worst dip went from -9 to -14 dB (on two of three runs) to about -5 dB or better in every run (offline tests cannot show this one).

### Matching a reference pad

`tools/compare-audio.mjs` measures a clip and prints its brightness, octave-band balance, note levels, stereo width, level dips and slow drift, so two pads can be compared row by row. Decode the clip, render the engine to the same format, and compare:

```bash
ffmpeg -i clip.m4a -ac 2 -ar 48000 -f f32le clip.f32
node tools/compare-audio.mjs ref=clip.f32:3:8 ours=ours.f32:4:12
```

Set `ROOT_HZ` if the clip is not in C. The current voicing was tuned against one reference pad this way. It cannot tell you whether something sounds good, only how close its measurements are. The audio of the reference is not stored in the repo.

### Tuning by ear

The numbers that shape the sound are in one block at the top of `site/audio/engine.js` ("Voicing"): `SOFT_SAW_SLOPE` and `MELLOW_SLOPE` (higher is softer), the `PAD_*` and `STRINGS` note levels and detune, `REVERB` (brightness, length, wet and dry) and `WARMTH`. After changing them, run the tests: they print the measured brightness, string level and peaks.

## Layout

```
site/                  everything the browser loads
site/audio/engine.js   the pad synthesiser, no DOM code
site/app.js            controls and saved settings
site/sw.js             service worker (offline)
tests/                 Playwright tests
tools/make-icons.mjs   dev tool that renders the PNG icons (npm run icons)
tools/compare-audio.mjs  dev tool that compares pads by measurement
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

- **Audio** (real engine rendered in an `OfflineAudioContext`): not silent at default settings and silent at volume 0; peak below -3 dBFS at maximum volume, tone and motion in all 12 keys and during key crossfades; root frequency within 2% for every key, nothing below the root, a clear fifth, no third; the default voicing's spectral balance stays close to the reference pad's measurements (and the top end stays tame at every Tone setting); the reverb impulse response is dark, blooms in and rings for seconds; the string layer is present, underneath the pad and plays only the root, fifth, octave and fifth above; the limiter stays idle at maximum settings; Motion 0 is steady and Motion 1 moves; no sample-step clicks on play, stop, key change or any slider move; no dropouts (a fresh voice and 36 key changes never dip more than 6 dB under their steady level, measured on the mono sum), and a note shared by two keys keeps sounding; all 12 keys within 1.5 dB of each other in loudness; fade shapes and true silence after Stop.
- **Interface:** no `AudioContext` before a key tap, a 7 white + 5 black key octave where only the playing key is lit, tap-again and Fade Out stop, presets store, save changes and recall, saved settings, keyboard use, accessible names, contrast, no scrolling and 48 px minimum targets from 568x320 landscape and 360x740 portrait to desktop, no external requests.
- **Offline and subfolder:** the same checks at `/` and at `/ambient-pads/`, including reloading offline and playing from the cache.

The tests cannot tell you whether it sounds good. Listen to it.
