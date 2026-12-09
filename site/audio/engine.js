// Ambient Pads synthesis engine. Pure Web Audio: no DOM code in this file.
//
// Chain: oscillators > low-pass filter > reverb (generated impulse response)
//        > master gain > limiter > output
//
// The engine works with any BaseAudioContext, so the same code runs live in an
// AudioContext and offline in an OfflineAudioContext (used by the tests).

export const KEY_NAMES = [
  'C', 'C♯/D♭', 'D', 'D♯/E♭', 'E', 'F', 'F♯/G♭', 'G', 'G♯/A♭', 'A', 'A♯/B♭', 'B',
];

export const A4_HZ = 440;
export const CUTOFF_MIN_HZ = 300;
export const CUTOFF_MAX_HZ = 6000;
// Slow LFO rates in Hz (spec: 0.05 to 0.2 Hz).
export const LFO_HZ = { cutoff: 0.11, detune: 0.17, pan: 0.07 };
// Fade lengths in seconds.
export const FADE_SECONDS = { playStop: 2, keyChange: 3 };
// Ceiling of the final safety stage: -3.35 dBFS, below the -3 dBFS limit.
export const OUTPUT_CEILING = 0.68;

const SMOOTHING = 0.08; // time constant (s) for slider-driven changes
const MASTER_TRIM = 0.5; // gain staging so peaks stay well below the ceiling
const REVERB_WET = 0.5;
const REVERB_DRY = 0.65;
const CUTOFF_LFO_CENTS = 1000; // filter swing at motion = 1
const DETUNE_LFO_CENTS = 14; // oscillator detune swing at motion = 1
const PAN_LFO_DEPTH = 0.7; // stereo swing at motion = 1

// Voice: root, the root an octave up, and the fifth. No third.
const NOTES = [
  { ratio: 1, level: 0.5, upper: false },
  { ratio: 2, level: 0.5, upper: true },
  { ratio: 1.5, level: 0.28, upper: false },
];
// Three slightly detuned oscillators per note.
const OSCILLATORS = [
  { type: 'sawtooth', cents: -6 },
  { type: 'triangle', cents: 0 },
  { type: 'sawtooth', cents: 6 },
];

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

const clamp01 = (x) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));
const clampKey = (k) => Math.min(11, Math.max(0, Math.round(Number.isFinite(k) ? k : 0)));

/** Root frequency for key index 0 (C) to 11 (B): A2 (110 Hz) to G#3 (207.65 Hz). */
export function keyRootHz(index) {
  const i = clampKey(index);
  const midi = i <= 8 ? 48 + i : 36 + i; // C3..G#3, then A2..B2
  return A4_HZ * 2 ** ((midi - 69) / 12);
}

/** Tone 0..1 to filter cutoff, logarithmic 300 Hz to 6 kHz. */
export function toneToCutoff(tone) {
  return CUTOFF_MIN_HZ * (CUTOFF_MAX_HZ / CUTOFF_MIN_HZ) ** clamp01(tone);
}

/** Tone 0..1 to the gain of the upper octave (relative to the root). */
export function toneToUpperLevel(tone) {
  return 0.12 + 0.88 * clamp01(tone);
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

/** Reverb impulse response generated in code: damped, decaying stereo noise. */
export function makeImpulseResponse(ctx, { seconds = 4, rt60 = 3.5, seed = 1 } = {}) {
  const rate = ctx.sampleRate;
  const length = Math.floor(seconds * rate);
  const buffer = ctx.createBuffer(2, length, rate);
  const fadeIn = Math.floor(0.02 * rate);
  const fadeOut = Math.floor(0.5 * rate);
  for (let ch = 0; ch < 2; ch++) {
    const rng = mulberry32(seed + ch * 7919);
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      const damp = 0.6 - 0.5 * (i / length); // darker as the tail decays
      lp += damp * ((rng() * 2 - 1) - lp);
      let env = Math.exp((-6.908 * t) / rt60);
      if (i < fadeIn) env *= i / fadeIn;
      if (i > length - fadeOut) env *= (length - i) / fadeOut;
      data[i] = lp * env;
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
 * options: { key, volume, tone, motion, destination }
 */
export function createPadEngine(ctx, options = {}) {
  let keyIndex = clampKey(options.key ?? 0);
  let volume = clamp01(options.volume ?? 0.6);
  let tone = clamp01(options.tone ?? 0.5);
  let motion = clamp01(options.motion ?? 0.3);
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

  // Filter > pan > dry + reverb > master.
  const filter = ctx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = toneToCutoff(tone);
  filter.Q.value = 0.7;
  const panner = ctx.createStereoPanner();
  const dry = ctx.createGain();
  dry.gain.value = REVERB_DRY;
  const reverb = ctx.createConvolver();
  reverb.buffer = makeImpulseResponse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = REVERB_WET;
  filter.connect(panner);
  panner.connect(dry);
  panner.connect(reverb);
  reverb.connect(wet);
  dry.connect(master);
  wet.connect(master);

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
  lfoCutoff.depth.connect(filter.detune);
  lfoPan.depth.connect(panner.pan);

  // A voice has two gain stages in series: `attack` only ever fades in and
  // `release` only ever fades out, so a fade-out can start at any moment
  // (even mid fade-in) without overlapping automation on one parameter.
  function startVoice(fadeSeconds, shape) {
    const t = ctx.currentTime;
    const rootHz = keyRootHz(keyIndex);
    const release = ctx.createGain();
    release.connect(filter);
    const attack = ctx.createGain();
    attack.gain.setValueAtTime(0, t);
    attack.gain.setValueCurveAtTime(FADES[shape].in, t, fadeSeconds);
    attack.connect(release);
    const upper = ctx.createGain();
    upper.gain.value = toneToUpperLevel(tone);
    upper.connect(attack);
    const oscillators = [];
    const nodes = [release, attack, upper];
    for (const note of NOTES) {
      const noteGain = ctx.createGain();
      noteGain.gain.value = note.level / OSCILLATORS.length;
      noteGain.connect(note.upper ? upper : attack);
      nodes.push(noteGain);
      for (const spec of OSCILLATORS) {
        const osc = ctx.createOscillator();
        osc.type = spec.type;
        osc.frequency.value = rootHz * note.ratio;
        osc.detune.value = spec.cents;
        lfoDetune.depth.connect(osc.detune);
        osc.connect(noteGain);
        osc.start(t);
        oscillators.push(osc);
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
    for (const osc of voice.oscillators) {
      osc.onended = () => {
        lfoDetune.depth.disconnect(osc.detune);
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
      ramp(filter.frequency, toneToCutoff(tone));
      for (const voice of voices) ramp(voice.upper.gain, toneToUpperLevel(tone));
    },
    setMotion(v) {
      motion = clamp01(v);
      ramp(lfoCutoff.depth.gain, motion * CUTOFF_LFO_CENTS);
      ramp(lfoDetune.depth.gain, motion * DETUNE_LFO_CENTS);
      ramp(lfoPan.depth.gain, motion * PAN_LFO_DEPTH);
    },
    get isPlaying() {
      return playing;
    },
    get state() {
      return { key: keyIndex, volume, tone, motion, playing };
    },
  };
}
