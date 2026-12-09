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
export const OUTPUT_CEILING = 0.68;

const SMOOTHING = 0.08; // time constant (s) for slider-driven changes
const MASTER_TRIM = 0.08; // gain staging so peaks stay well below the ceiling
const CUTOFF_LFO_CENTS = 1000; // filter swing at motion = 1
const DETUNE_LFO_CENTS = 14; // pad detune swing at motion = 1
const DRIFT_LFO_CENTS = 10; // string ensemble drift at motion = 1
const PAN_LFO_DEPTH = 0.7; // stereo swing at motion = 1

// ---- Voicing: the numbers to tweak when tuning by ear ---------------------

// Pad. Soft-edged waves instead of raw sawtooth: harmonic n has amplitude
// 1/n^SOFT_SAW_SLOPE (a sawtooth is 1/n), so there is far less buzz. The
// centre oscillator is a pure sine for body.
const SOFT_SAW_SLOPE = 1.35;
const SOFT_SAW_HARMONICS = 32;
const PAD_NOTES = [
  { ratio: 1, level: 0.5, upper: false },
  { ratio: 2, level: 0.5, upper: true },
  { ratio: 1.5, level: 0.28, upper: false },
];
// One dominant oscillator per note plus two weaker detuned ones, panned left
// and right. Equal-strength detuned oscillators at nearly the same pitch beat
// down to almost nothing every second or two; keeping the side voices at a
// fraction of the centre bounds that to a few dB, so the pad never drops out.
// `lfo` picks which slow LFO moves the oscillator's pitch.
const PAD_OSCILLATORS = [
  { wave: 'soft', cents: -6, level: 0.3, pan: -0.7, lfo: 'detune' },
  { wave: 'sine', cents: 0, level: 1.0, pan: 0, lfo: 'detune' },
  { wave: 'soft', cents: 6, level: 0.3, pan: 0.7, lfo: 'detune' },
];

// Strings: a four-voice ensemble per note, slowly drifting in pitch. Each
// voice is darkened by its own low-pass (a multiple of the note's pitch) and a
// low-mid body resonance, then shares the pad's Tone filter and reverb.
const STRINGS = {
  level: 0.55, // relative to the pad
  notes: [
    { ratio: 1, level: 0.55 },
    { ratio: 1.5, level: 0.38 },
    { ratio: 2, level: 0.26 },
  ],
  // Same idea as the pad: a dominant centre voice, weaker detuned voices to each side.
  ensemble: [
    { cents: 0, level: 1.0, pan: 0, lfo: 'detune' },
    { cents: -9, level: 0.3, pan: -0.7, lfo: 'driftUp' },
    { cents: 9, level: 0.3, pan: 0.7, lfo: 'driftDown' },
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
  wet: 0.55,
  dry: 0.65,
};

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
  let current = null;
  const voices = new Set();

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
  lowShelf.connect(highShelf);
  highShelf.connect(master);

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

  // Waves for the pad: a softened sawtooth (1/n^slope harmonics).
  const softSaw = (() => {
    const real = new Float32Array(SOFT_SAW_HARMONICS + 1);
    const imag = new Float32Array(SOFT_SAW_HARMONICS + 1);
    for (let n = 1; n <= SOFT_SAW_HARMONICS; n++) imag[n] = 1 / n ** SOFT_SAW_SLOPE;
    return ctx.createPeriodicWave(real, imag);
  })();

  // A voice has two gain stages in series: `attack` only ever fades in and
  // `release` only ever fades out, so a fade-out can start at any moment
  // (even mid fade-in) without overlapping automation on one parameter.
  function startVoice(fadeSeconds, shape) {
    const t = ctx.currentTime;
    const rootHz = keyRootHz(keyIndex);
    const release = ctx.createGain();
    release.connect(filterA);
    const attack = ctx.createGain();
    attack.gain.setValueAtTime(0, t);
    attack.gain.setValueCurveAtTime(FADES[shape].in, t, fadeSeconds);
    attack.connect(release);
    const upper = ctx.createGain();
    upper.gain.value = toneToUpperLevel(tone);
    upper.connect(attack);
    const oscillators = []; // { osc, lfo }: lfo is the node feeding osc.detune
    const nodes = [release, attack, upper];

    const lfos = { detune: lfoDetune, driftUp: lfoDriftUp, driftDown: lfoDriftDown };
    // Optional stereo placement between an oscillator's gain and its note.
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

    const addOscillator = (target, hz, cents, wave, lfo) => {
      const osc = ctx.createOscillator();
      if (wave === 'soft') osc.setPeriodicWave(softSaw);
      else osc.type = wave;
      osc.frequency.value = hz;
      osc.detune.value = cents;
      lfo.depth.connect(osc.detune);
      osc.connect(target);
      osc.start(t);
      oscillators.push({ osc, lfo });
    };

    // Pad.
    for (const note of PAD_NOTES) {
      const noteGain = ctx.createGain();
      noteGain.gain.value = note.level / PAD_LEVEL_SUM;
      noteGain.connect(note.upper ? upper : attack);
      nodes.push(noteGain);
      for (const spec of PAD_OSCILLATORS) {
        const oscGain = ctx.createGain();
        oscGain.gain.value = spec.level;
        place(oscGain, noteGain, spec.pan);
        nodes.push(oscGain);
        addOscillator(oscGain, rootHz * note.ratio, spec.cents, spec.wave, lfos[spec.lfo]);
      }
    }

    // Strings underneath: ensemble of sawtooths, darkened, with a body resonance.
    if (stringLevel > 0) {
      const bus = ctx.createGain();
      bus.gain.value = stringLevel;
      bus.connect(attack);
      nodes.push(bus);
      for (const note of STRINGS.notes) {
        const hz = rootHz * note.ratio;
        const body = ctx.createBiquadFilter();
        body.type = 'peaking';
        body.frequency.value = STRINGS.bodyHz;
        body.Q.value = 1.2;
        body.gain.value = STRINGS.bodyGainDb;
        const tame = ctx.createBiquadFilter();
        tame.type = 'lowpass';
        tame.frequency.value = hz * STRINGS.lowpassMultiple;
        tame.Q.value = 0.5;
        const noteGain = ctx.createGain();
        noteGain.gain.value = note.level / STRING_LEVEL_SUM;
        tame.connect(body);
        body.connect(noteGain);
        noteGain.connect(bus);
        nodes.push(tame, body, noteGain);
        // Pan before the shared darkening filter so each side gets its own tame.
        for (const spec of STRINGS.ensemble) {
          const oscGain = ctx.createGain();
          oscGain.gain.value = spec.level;
          place(oscGain, tame, spec.pan);
          nodes.push(oscGain);
          addOscillator(oscGain, hz, spec.cents, 'sawtooth', lfos[spec.lfo]);
        }
      }
    }

    const voice = { release, upper, oscillators, nodes };
    voices.add(voice);
    return voice;
  }

  function endVoice(voice, fadeSeconds, shape) {
    const t = ctx.currentTime;
    voice.release.gain.setValueCurveAtTime(FADES[shape].out, t, fadeSeconds);
    // The curve ends at exactly 0, so stopping the oscillators is silent.
    const stopAt = t + fadeSeconds + 0.05;
    let remaining = voice.oscillators.length;
    for (const { osc, lfo } of voice.oscillators) {
      osc.onended = () => {
        lfo.depth.disconnect(osc.detune);
        osc.disconnect();
        if (--remaining === 0) {
          voice.nodes.forEach((n) => n.disconnect());
          voices.delete(voice);
        }
      };
      osc.stop(stopAt);
    }
  }

  return {
    play() {
      if (playing) return;
      playing = true;
      current = startVoice(FADE_SECONDS.playStop, 'smooth');
    },
    stop() {
      if (!playing) return;
      playing = false;
      endVoice(current, FADE_SECONDS.playStop, 'smooth');
      current = null;
    },
    setKey(index) {
      const next = clampKey(index);
      if (next === keyIndex) return;
      keyIndex = next;
      if (!playing) return;
      endVoice(current, FADE_SECONDS.keyChange, 'power');
      current = startVoice(FADE_SECONDS.keyChange, 'power');
    },
    setVolume(v) {
      volume = clamp01(v);
      ramp(master.gain, volumeToGain(volume) * MASTER_TRIM);
    },
    setTone(v) {
      tone = clamp01(v);
      for (const f of [filterA, filterB]) ramp(f.frequency, toneToCutoff(tone));
      for (const voice of voices) ramp(voice.upper.gain, toneToUpperLevel(tone));
    },
    setMotion(v) {
      motion = clamp01(v);
      ramp(lfoCutoff.depth.gain, motion * CUTOFF_LFO_CENTS);
      ramp(lfoDetune.depth.gain, motion * DETUNE_LFO_CENTS);
      ramp(lfoPan.depth.gain, motion * PAN_LFO_DEPTH);
      ramp(lfoDriftUp.depth.gain, motion * DRIFT_LFO_CENTS);
      ramp(lfoDriftDown.depth.gain, -motion * DRIFT_LFO_CENTS);
    },
    get isPlaying() {
      return playing;
    },
    get state() {
      return { key: keyIndex, volume, tone, motion, playing };
    },
  };
}
