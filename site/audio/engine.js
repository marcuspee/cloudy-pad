// Ambient Pads synthesis engine. Pure Web Audio: no DOM code in this file.
//
// Chain: oscillators > low-pass filter > reverb (generated impulse response)
//        > master gain > limiter > output
//
// Two layers share that chain: a warm pad (soft-edged oscillators) and a
// bowed-string ensemble underneath it. Both play the same notes: the root,
// the fifth and the root an octave up. There is never a third.
//
// The engine works with any BaseAudioContext, so the same code runs live in an
// AudioContext and offline in an OfflineAudioContext (used by the tests).

export const KEY_NAMES = [
  'C', 'C♯/D♭', 'D', 'D♯/E♭', 'E', 'F', 'F♯/G♭', 'G', 'G♯/A♭', 'A', 'A♯/B♭', 'B',
];

export const A4_HZ = 440;
export const CUTOFF_MIN_HZ = 300;
// The Tone knob's top is what used to be the 75% position (by request: any
// brighter was never wanted). The curve is still logarithmic from 300 Hz.
export const TONE_RANGE = 0.75;
export const CUTOFF_MAX_HZ = CUTOFF_MIN_HZ * (6000 / CUTOFF_MIN_HZ) ** TONE_RANGE; // about 2.83 kHz
// Slow LFO rates in Hz (spec: 0.05 to 0.2 Hz).
export const LFO_HZ = { cutoff: 0.11, detune: 0.17, pan: 0.07, drift: 0.09 };
// Fade lengths in seconds.
export const FADE_SECONDS = { playStop: 2, keyChange: 3 };
// Ceiling of the final safety stage: -3.35 dBFS, below the -3 dBFS limit.
// Fades are scheduled this far ahead of ctx.currentTime. Real-time contexts render
// in blocks, so a fade whose start is already in the past can be applied late and
// leave a new note silent until its crossfade is nearly over (a dropout).
const SCHEDULE_LEAD = 0.1;
export const OUTPUT_CEILING = 0.68;

const SMOOTHING = 0.08; // time constant (s) for slider-driven changes
const MASTER_TRIM = 0.038; // gain staging so peaks stay well below the ceiling
const CUTOFF_LFO_CENTS = 1000; // filter swing at motion = 1
const DETUNE_LFO_CENTS = 14; // pad detune swing at motion = 1
const DRIFT_LFO_CENTS = 10; // string ensemble drift at motion = 1
const PAN_LFO_DEPTH = 0.7; // stereo swing at motion = 1

// ---- Voicing: the numbers to tweak when tuning by ear ---------------------

// Pad. Soft-edged waves instead of raw sawtooth: harmonic n has amplitude
// 1/n^slope (a sawtooth is 1/n), so there is far less buzz. 'soft' is used for
// the detuned side voices, 'mellow' (steeper) for the centre voice.
const SOFT_SAW_SLOPE = 1.2;
const MELLOW_SLOPE = 1.35;
const WAVE_HARMONICS = 32;
// Notes, as semitones above the key's root (equal temperament, so the fifth is
// 7 and notes shared between two keys are exactly the same pitch): the root and
// fifth as a quiet foundation, with the octave above and the fifth above that
// leading. `upper` notes follow the Tone-controlled upper-octave level. Never a
// third.
const PAD_NOTES = [
  { semis: 0, level: 0.06, upper: false }, // root
  { semis: 7, level: 0.28, upper: false }, // fifth
  { semis: 12, level: 0.7, upper: true }, // root, octave up
  { semis: 19, level: 0.6, upper: true }, // fifth, octave up
];
// One dominant centre oscillator per note plus two weaker detuned side voices
// panned hard left and right. Equal-strength detuned oscillators at nearly the
// same pitch beat down to almost nothing every second or two, so the sides stay
// a fifth of the centre: wide and thick, but the level never drops out (also
// when summed to mono). `lfo` picks which slow LFO moves the pitch.
const PAD_OSCILLATORS = [
  { wave: 'soft', cents: -26, level: 0.22, pan: -1, lfo: 'detune' },
  { wave: 'mellow', cents: 0, level: 1.0, pan: 0, lfo: 'detune' },
  { wave: 'soft', cents: 26, level: 0.22, pan: 1, lfo: 'detune' },
];

// Strings: a four-voice ensemble per note, slowly drifting in pitch. Each
// voice is darkened by its own low-pass (a multiple of the note's pitch) and a
// low-mid body resonance, then shares the pad's Tone filter and reverb.
const STRINGS = {
  level: 0.55, // relative to the pad
  notes: [
    { semis: 0, level: 0.12 },
    { semis: 7, level: 0.3 },
    { semis: 12, level: 0.45 },
    { semis: 19, level: 0.4 },
  ],
  // Same idea as the pad: a dominant centre voice, weaker detuned voices to each side.
  ensemble: [
    { cents: 0, level: 1.0, pan: 0, lfo: 'detune' },
    { cents: -22, level: 0.22, pan: -1, lfo: 'driftUp' },
    { cents: 22, level: 0.22, pan: 1, lfo: 'driftDown' },
  ],
  lowpassMultiple: 6, // string low-pass cutoff = pitch x this
  bodyHz: 330,
  bodyGainDb: 3,
};

// Reverb: dark and slow to bloom. Brightness falls quickly along the tail.
const REVERB = {
  seconds: 4.5,
  rt60: 4,
  preDelay: 0.03, // s of silence
  bloom: 0.14, // s to fade the first reflections in
  brightStart: 0.38, // one-pole coefficient at t = 0 (higher is brighter)
  brightDecay: 1.2, // s: how fast the tail darkens
  brightFloor: 0.015,
  wet: 0.9,
  dry: 0.55,
};

// Per-key loudness trim, in dB. The voice's own harmonics overlap differently in
// each key, so without this the keys differed by almost 7 dB (G quietest, C#
// loudest), and changing key sounded like the level dropping or jumping. The
// values were measured from the engine at the default Tone; a test keeps the
// keys within about 2 dB of each other.
const KEY_TRIM_DB = [1.6, -3.8, 1.8, 1.9, -3.1, -1.1, -2.5, 3.1, 2.5, -1.8, 0, 0.6];
const dbToGain = (db) => 10 ** (db / 20);

// Fixed warmth EQ after the reverb: a touch more low end, less top end.
const WARMTH = { lowShelfHz: 200, lowShelfDb: 1.5, highShelfHz: 3000, highShelfDb: -4 };

// ---------------------------------------------------------------------------

const PAD_LEVEL_SUM = PAD_OSCILLATORS.reduce((sum, o) => sum + o.level, 0);
const STRING_LEVEL_SUM = STRINGS.ensemble.reduce((sum, o) => sum + o.level, 0);

const clamp01 = (x) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));
const clampKey = (k) => Math.min(11, Math.max(0, Math.round(Number.isFinite(k) ? k : 0)));

// Fade shapes, as explicit curves so a fade lasts exactly its length.
// 'smooth' is a raised cosine (play/stop); 'power' is a quarter sine, which
// keeps loudness even when two different keys crossfade.
function makeFadeCurves(points = 256) {
  const smoothIn = new Float32Array(points);
  const smoothOut = new Float32Array(points);
  const powerIn = new Float32Array(points);
  const powerOut = new Float32Array(points);
  for (let i = 0; i < points; i++) {
    const x = i / (points - 1);
    smoothIn[i] = 0.5 - 0.5 * Math.cos(Math.PI * x);
    smoothOut[i] = 0.5 + 0.5 * Math.cos(Math.PI * x);
    powerIn[i] = Math.sin((Math.PI / 2) * x);
    powerOut[i] = Math.cos((Math.PI / 2) * x);
  }
  smoothOut[points - 1] = 0;
  powerOut[points - 1] = 0;
  return { smooth: { in: smoothIn, out: smoothOut }, power: { in: powerIn, out: powerOut } };
}
const FADES = makeFadeCurves();

/** Root frequency for key index 0 (C) to 11 (B): A2 (110 Hz) to G#3 (207.65 Hz). */
export function keyRootHz(index) {
  const i = clampKey(index);
  const midi = i <= 8 ? 48 + i : 36 + i; // C3..G#3, then A2..B2
  return A4_HZ * 2 ** ((midi - 69) / 12);
}

/** Tone 0..1 to filter cutoff, logarithmic, 300 Hz to about 2.83 kHz. */
export function toneToCutoff(tone) {
  return CUTOFF_MIN_HZ * (CUTOFF_MAX_HZ / CUTOFF_MIN_HZ) ** clamp01(tone);
}

/** Tone 0..1 to the gain of the upper octave (relative to the root). */
export function toneToUpperLevel(tone) {
  return 0.12 + 0.88 * TONE_RANGE * clamp01(tone);
}

/** Volume 0..1 to gain, squared curve. */
export function volumeToGain(volume) {
  return clamp01(volume) ** 2;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Reverb impulse response generated in code: dark, decaying, blooming stereo noise. */
export function makeImpulseResponse(ctx, options = {}) {
  const { seconds, rt60, preDelay, bloom, brightStart, brightDecay, brightFloor } = { ...REVERB, ...options };
  const seed = options.seed ?? 1;
  const rate = ctx.sampleRate;
  const length = Math.floor(seconds * rate);
  const buffer = ctx.createBuffer(2, length, rate);
  const delaySamples = Math.floor(preDelay * rate);
  const bloomSamples = Math.floor(bloom * rate);
  const fadeOut = Math.floor(0.5 * rate);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(seed + ch * 7919);
    const data = buffer.getChannelData(ch);
    let lp1 = 0;
    let lp2 = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      // Two one-pole stages in series (12 dB/oct), cutoff falling along the tail.
      const k = brightStart * Math.exp(-t / brightDecay) + brightFloor;
      lp1 += k * (rng() * 2 - 1 - lp1);
      lp2 += k * (lp1 - lp2);
      let env = Math.exp((-6.908 * t) / rt60);
      if (i < delaySamples) env = 0;
      else if (i < delaySamples + bloomSamples) {
        const x = (i - delaySamples) / bloomSamples;
        env *= x * x * (3 - 2 * x); // smoothstep
      }
      if (i > length - fadeOut) env *= (length - i) / fadeOut;
      data[i] = lp2 * env;
    }
  }
  return buffer;
}

// Transparent below 0.5, then a soft knee towards OUTPUT_CEILING. Inputs
// outside -1..1 are clamped by the WaveShaper, so the output can never exceed
// the ceiling.
function makeCeilingCurve() {
  const knee = 0.5;
  const n = 2049;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const ax = Math.abs(x);
    const y = ax <= knee ? ax : knee + (OUTPUT_CEILING - knee) * Math.tanh((ax - knee) / (OUTPUT_CEILING - knee));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

/**
 * Create the pad engine on `ctx`.
 * options: { key, volume, tone, motion, strings (0..1 string layer level), destination }
 */
export function createPadEngine(ctx, options = {}) {
  let keyIndex = clampKey(options.key ?? 0);
  let volume = clamp01(options.volume ?? 0.6);
  let tone = clamp01(options.tone ?? 0.5);
  let motion = clamp01(options.motion ?? 0.3);
  const stringLevel = clamp01(options.strings ?? 1) * STRINGS.level;
  let playing = false;

  const tc = (glide) => (glide > 0 ? glide / 5 : SMOOTHING); // setTargetAtTime: about 99% after 5 time constants
  // Click-free parameter change: an exponential approach from wherever the
  // parameter currently is. Never a direct jump.
  const ramp = (param, value, timeConstant = SMOOTHING) =>
    param.setTargetAtTime(value, ctx.currentTime, timeConstant);

  // Output stage: master gain > limiter > ceiling > destination.
  const master = ctx.createGain();
  master.gain.value = volumeToGain(volume) * MASTER_TRIM;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.knee.value = 8;
  limiter.ratio.value = 12;
  limiter.attack.value = 0.004;
  limiter.release.value = 0.25;
  const ceiling = ctx.createWaveShaper();
  ceiling.curve = makeCeilingCurve();
  master.connect(limiter);
  limiter.connect(ceiling);
  ceiling.connect(options.destination ?? ctx.destination);

  // Warmth EQ > master.
  const lowShelf = ctx.createBiquadFilter();
  lowShelf.type = 'lowshelf';
  lowShelf.frequency.value = WARMTH.lowShelfHz;
  lowShelf.gain.value = WARMTH.lowShelfDb;
  const highShelf = ctx.createBiquadFilter();
  highShelf.type = 'highshelf';
  highShelf.frequency.value = WARMTH.highShelfHz;
  highShelf.gain.value = WARMTH.highShelfDb;
  const keyTrim = ctx.createGain();
  keyTrim.gain.value = dbToGain(KEY_TRIM_DB[keyIndex]);
  lowShelf.connect(highShelf);
  highShelf.connect(keyTrim);
  keyTrim.connect(master);

  // Tone filter (two low-pass stages, 24 dB/oct) > pan > dry + reverb > warmth EQ.
  const filterA = ctx.createBiquadFilter();
  const filterB = ctx.createBiquadFilter();
  for (const f of [filterA, filterB]) {
    f.type = 'lowpass';
    f.frequency.value = toneToCutoff(tone);
    f.Q.value = 0.6;
  }
  const panner = ctx.createStereoPanner();
  const dry = ctx.createGain();
  dry.gain.value = REVERB.dry;
  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulseResponse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = REVERB.wet;
  filterA.connect(filterB);
  filterB.connect(panner);
  panner.connect(dry);
  panner.connect(reverb);
  reverb.connect(wet);
  dry.connect(lowShelf);
  wet.connect(lowShelf);

  // Slow LFOs. Each runs always; motion only scales its depth, so at 0 the
  // depth is exactly zero and the pad is steady.
  const makeLfo = (hz, depth) => {
    const osc = ctx.createOscillator();
    osc.frequency.value = hz;
    const depthGain = ctx.createGain();
    depthGain.gain.value = depth;
    osc.connect(depthGain);
    osc.start();
    return { osc, depth: depthGain };
  };
  const lfoCutoff = makeLfo(LFO_HZ.cutoff, motion * CUTOFF_LFO_CENTS);
  const lfoDetune = makeLfo(LFO_HZ.detune, motion * DETUNE_LFO_CENTS);
  const lfoPan = makeLfo(LFO_HZ.pan, motion * PAN_LFO_DEPTH);
  // Drift: the same slow wave with opposite signs, so alternate string voices
  // move apart and together (a slow ensemble chorus).
  const lfoDriftUp = makeLfo(LFO_HZ.drift, motion * DRIFT_LFO_CENTS);
  const lfoDriftDown = makeLfo(LFO_HZ.drift, -motion * DRIFT_LFO_CENTS);
  for (const f of [filterA, filterB]) lfoCutoff.depth.connect(f.detune);
  lfoPan.depth.connect(panner.pan);

  // Waves for the pad: softened sawtooths (1/n^slope harmonics).
  const makeWave = (slope) => {
    const real = new Float32Array(WAVE_HARMONICS + 1);
    const imag = new Float32Array(WAVE_HARMONICS + 1);
    for (let n = 1; n <= WAVE_HARMONICS; n++) imag[n] = 1 / n ** slope;
    return ctx.createPeriodicWave(real, imag);
  };
  const waves = { soft: makeWave(SOFT_SAW_SLOPE), mellow: makeWave(MELLOW_SLOPE) };
  const lfos = { detune: lfoDetune, driftUp: lfoDriftUp, driftDown: lfoDriftDown };

  // The string layer shares one bus, so its level is a single number.
  const stringBus = ctx.createGain();
  stringBus.gain.value = stringLevel;
  stringBus.connect(filterA);

  const midiHz = (midi) => A4_HZ * 2 ** ((midi - 69) / 12);

  // Tones, not voices. What sounds for a key is one tone per (layer, note),
  // keyed by layer and MIDI note. A note that two keys share (a fifth or fourth
  // apart) is the same tone, so it keeps sounding through a key change instead of
  // being crossfaded against a second copy of itself: two copies of one pitch
  // cancel each other depending on their phase, which left a hole.
  const wantedTones = (key) => {
    const rootMidi = key <= 8 ? 48 + key : 36 + key;
    const out = new Map();
    for (const note of PAD_NOTES) {
      out.set(`pad:${rootMidi + note.semis}`, { layer: 'pad', midi: rootMidi + note.semis, note });
    }
    if (stringLevel > 0) {
      for (const note of STRINGS.notes) {
        out.set(`strings:${rootMidi + note.semis}`, { layer: 'strings', midi: rootMidi + note.semis, note });
      }
    }
    return out;
  };
  const levelOf = (layer, note) =>
    (layer === 'pad' ? note.level / PAD_LEVEL_SUM : note.level / STRING_LEVEL_SUM) *
    (note.upper ? toneToUpperLevel(tone) : 1);

  const active = new Map(); // key -> tone currently sustaining (not fading out)

  // A tone has two gain stages in series: `attack` only ever fades in and
  // `release` only ever fades out, so a fade-out can start at any moment (even
  // mid fade-in) without overlapping automation on one parameter.
  function startTone({ layer, midi, note }, fadeSeconds, shape) {
    const t = ctx.currentTime + SCHEDULE_LEAD;
    const hz = midiHz(midi);
    const release = ctx.createGain();
    release.connect(layer === 'pad' ? filterA : stringBus);
    const attack = ctx.createGain();
    attack.gain.setValueAtTime(0, t);
    attack.gain.setValueCurveAtTime(FADES[shape].in, t, fadeSeconds);
    attack.connect(release);
    const level = ctx.createGain();
    level.gain.value = levelOf(layer, note);
    level.connect(attack);
    const oscillators = []; // { osc, lfo }: lfo is the node feeding osc.detune
    const nodes = [release, attack, level];

    // Optional stereo placement between an oscillator's gain and its target.
    const place = (from, to, pan) => {
      if (!pan) {
        from.connect(to);
        return;
      }
      const panNode = ctx.createStereoPanner();
      panNode.pan.value = pan;
      from.connect(panNode);
      panNode.connect(to);
      nodes.push(panNode);
    };
    const addOscillator = (target, level, pan, cents, wave, lfo) => {
      const oscGain = ctx.createGain();
      oscGain.gain.value = level;
      place(oscGain, target, pan);
      nodes.push(oscGain);
      const osc = ctx.createOscillator();
      if (waves[wave]) osc.setPeriodicWave(waves[wave]);
      else osc.type = wave;
      osc.frequency.value = hz;
      osc.detune.value = cents;
      lfo.depth.connect(osc.detune);
      osc.connect(oscGain);
      osc.start(t);
      oscillators.push({ osc, lfo });
    };

    if (layer === 'pad') {
      for (const spec of PAD_OSCILLATORS) {
        addOscillator(level, spec.level, spec.pan, spec.cents, spec.wave, lfos[spec.lfo]);
      }
    } else {
      // Strings: ensemble of sawtooths, darkened, with a body resonance.
      const tame = ctx.createBiquadFilter();
      tame.type = 'lowpass';
      tame.frequency.value = hz * STRINGS.lowpassMultiple;
      tame.Q.value = 0.5;
      const body = ctx.createBiquadFilter();
      body.type = 'peaking';
      body.frequency.value = STRINGS.bodyHz;
      body.Q.value = 1.2;
      body.gain.value = STRINGS.bodyGainDb;
      tame.connect(body);
      body.connect(level);
      nodes.push(tame, body);
      for (const spec of STRINGS.ensemble) {
        addOscillator(tame, spec.level, spec.pan, spec.cents, 'sawtooth', lfos[spec.lfo]);
      }
    }
    return { layer, midi, note, level, release, oscillators, nodes };
  }

  function endTone(tone, fadeSeconds, shape) {
    const t = ctx.currentTime + SCHEDULE_LEAD;
    tone.release.gain.setValueCurveAtTime(FADES[shape].out, t, fadeSeconds);
    // The curve ends at exactly 0, so stopping the oscillators is silent.
    const stopAt = t + fadeSeconds + 0.05;
    let remaining = tone.oscillators.length;
    for (const { osc, lfo } of tone.oscillators) {
      osc.onended = () => {
        lfo.depth.disconnect(osc.detune);
        osc.disconnect();
        if (--remaining === 0) tone.nodes.forEach((n) => n.disconnect());
      };
      osc.stop(stopAt);
    }
  }

  return {
    play() {
      if (playing) return;
      playing = true;
      for (const [id, want] of wantedTones(keyIndex)) {
        active.set(id, startTone(want, FADE_SECONDS.playStop, 'smooth'));
      }
    },
    stop() {
      if (!playing) return;
      playing = false;
      for (const tone of active.values()) endTone(tone, FADE_SECONDS.playStop, 'smooth');
      active.clear();
    },
    setKey(index) {
      const next = clampKey(index);
      if (next === keyIndex) return;
      keyIndex = next;
      // Glide the loudness trim over the crossfade, like everything else.
      ramp(keyTrim.gain, dbToGain(KEY_TRIM_DB[next]), FADE_SECONDS.keyChange / 5);
      if (!playing) return;
      const wanted = wantedTones(next);
      for (const [id, tone] of active) {
        const want = wanted.get(id);
        if (!want) {
          endTone(tone, FADE_SECONDS.keyChange, 'power');
          active.delete(id);
        } else {
          // Shared note: keep it sounding, and glide to its role in the new key.
          tone.note = want.note;
          ramp(tone.level.gain, levelOf(tone.layer, want.note), FADE_SECONDS.keyChange / 5);
        }
      }
      for (const [id, want] of wanted) {
        if (!active.has(id)) active.set(id, startTone(want, FADE_SECONDS.keyChange, 'power'));
      }
    },
    // Each setter takes an optional glide time in seconds (a preset change uses
    // the key-change length so the whole sound crossfades together).
    setVolume(v, glide) {
      volume = clamp01(v);
      ramp(master.gain, volumeToGain(volume) * MASTER_TRIM, tc(glide));
    },
    setTone(v, glide) {
      tone = clamp01(v);
      for (const f of [filterA, filterB]) ramp(f.frequency, toneToCutoff(tone), tc(glide));
      for (const t of active.values()) if (t.note.upper) ramp(t.level.gain, levelOf(t.layer, t.note), tc(glide));
    },
    setMotion(v, glide) {
      motion = clamp01(v);
      ramp(lfoCutoff.depth.gain, motion * CUTOFF_LFO_CENTS, tc(glide));
      ramp(lfoDetune.depth.gain, motion * DETUNE_LFO_CENTS, tc(glide));
      ramp(lfoPan.depth.gain, motion * PAN_LFO_DEPTH, tc(glide));
      ramp(lfoDriftUp.depth.gain, motion * DRIFT_LFO_CENTS, tc(glide));
      ramp(lfoDriftDown.depth.gain, -motion * DRIFT_LFO_CENTS, tc(glide));
    },
    get isPlaying() {
      return playing;
    },
    get state() {
      return { key: keyIndex, volume, tone, motion, playing };
    },
  };
}
