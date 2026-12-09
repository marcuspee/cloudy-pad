# Ambient Pads

A free, single-page web app that plays a sustained ambient pad in any of the
12 keys. Static files only. Must work offline and run from one Docker
container.

## Hard rules
- Plain HTML, CSS and JavaScript (ES modules). No framework, no bundler, no
  build step, no runtime dependencies. Dev dependencies are for tests only.
- No audio files. All sound is synthesised with the Web Audio API.
- No backend, no accounts, no analytics and no external requests of any
  kind (no CDNs, no web fonts). Everything the app needs is in site/.
- Every URL is relative, so the site works at a domain root and in a
  subfolder such as /ambient-pads/.
- The site must always build and run with: docker compose up --build
- Never auto-play. Create or resume the AudioContext only inside a user tap.

## Layout
site/                 everything the browser loads
site/audio/engine.js  the pad synthesiser, no DOM code in this file
site/app.js           controls and saved settings
site/sw.js            service worker
tests/                Playwright tests
Dockerfile, Caddyfile and docker-compose.yml sit at the repo root.

## Sound
- Voice per key: the root and fifth (a quieter foundation) with the root an
  octave up and the fifth above that leading. Never a third. Three
  oscillators per note: one dominant centre and two weaker, detuned sides
  (about 25 cents) panned hard left and right.
- A note that two keys share is the same tone and keeps sounding through a
  key change; it is never crossfaded against a copy of itself (two copies of
  one pitch cancel).
- All 12 keys are about equally loud (a per-key trim, glided over the
  crossfade), so changing key is not a level jump.
- A bowed-string ensemble layer sits underneath the pad. It plays the same
  notes, never a third, and shares the Tone filter and the reverb. The pad
  uses soft-edged waves, not raw sawtooth.
- Root notes sit between A2 (110 Hz) and G#3 (207.65 Hz), equal temperament,
  A4 = 440 Hz, so every key is in a similar register.
- Chain: oscillators > low-pass filter (two stages, 24 dB/oct) > reverb
  (dark impulse response generated in code) > warmth EQ > master gain >
  limiter > output. The limiter is a safety stage: at maximum settings it
  must stay idle, so the output is linear and free of limiter distortion.
- Tone 0 to 1 maps to a filter cutoff of about 300 Hz to 2.8 kHz on a
  logarithmic curve (the top of the knob is what used to be the 75%
  position; anything brighter is not wanted), and raises the level of the
  upper octave.
- No dropouts: detuned oscillators of similar strength at nearly the same
  pitch beat down to near silence. Keep one dominant oscillator per note and
  the detuned ones weak and panned. A key change must never dip more than
  6 dB under the steady level (measured over 50 ms windows, on the mono sum).
- Motion 0 to 1 sets the depth of slow LFOs (0.05 to 0.2 Hz) on cutoff,
  detune and pan. At 0 the pad is steady.
- Volume uses a squared curve. Peak output stays below -3 dBFS.
- Key change crossfades over 3 seconds. Play and Stop fade over 2 seconds.
  Every parameter change is ramped; nothing may click.

## Interface
- Landscape first (phone, tablet, browser); still one screen with no scrolling
  in portrait, down to 360 px wide.
- Layout: Volume, Tone and Motion sliders top left; Preset 1-3 and a Fade Out
  button top right; one octave of piano keys (C to B, white and black, each
  labelled) across the bottom.
- Volume, Tone and Motion are horizontal faders (not generic sliders). Volume
  shows its percentage; Tone is labelled Warm to Bright and Motion Less to
  More, with no number.
- No Play/Stop button. Tapping a key starts the pad in that key; tapping the
  lit key stops it; tapping another key crossfades. Fade Out stops the pad
  (2 s) without reaching for the key. A key is lit yellow only while playing.
- Presets: the active preset is lit yellow. An empty preset stores the current
  sound when tapped. While a preset is active every change (key, sliders) is
  saved into it. Recalling a preset crossfades the key and glides the sliders
  over 3 s, and starts the pad if stopped.
- Dark, high-contrast, readable at arm's length. Touch targets at least
  48 px. Works with a keyboard and with screen readers.
- Remember the last key, slider positions and presets in localStorage.

## Testing
- Playwright with the Chrome already installed at $CHROME_PATH. Do not
  download browsers.
- Audio is verified with OfflineAudioContext: not silent, no clipping,
  correct root frequency.
- Run all tests and docker compose up --build before finishing any task.

## Workflow
- Keep changes small and focused on the task asked.
- Update README.md when behaviour or commands change.
- You cannot hear the output. Never claim it sounds good; report what the
  tests measured.
