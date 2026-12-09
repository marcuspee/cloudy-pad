// Controls and saved settings. The AudioContext is only created or resumed
// inside a user tap (a key or preset): the page never plays on its own.
import { createPadEngine, KEY_NAMES } from './audio/engine.js';

const STORAGE_KEY = 'ambient-pads:settings';
const DEFAULTS = { key: 0, volume: 0.8, tone: 0.85, motion: 0.2 };
const PRESET_COUNT = 3;
const PRESET_GLIDE_SECONDS = 3; // same length as a key change, so a preset recall is one crossfade
const SUSPEND_AFTER_STOP_MS = 8000; // after the fade and the reverb tail

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

function cleanSound(saved) {
  return {
    key: Math.min(11, Math.max(0, Math.round(num(saved.key, DEFAULTS.key)))),
    volume: clamp01(num(saved.volume, DEFAULTS.volume)),
    tone: clamp01(num(saved.tone, DEFAULTS.tone)),
    motion: clamp01(num(saved.motion, DEFAULTS.motion)),
  };
}

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const presets = Array.from({ length: PRESET_COUNT }, (_, i) => {
      const p = Array.isArray(saved.presets) ? saved.presets[i] : null;
      return p && typeof p === 'object' ? cleanSound(p) : null;
    });
    const preset = Number.isInteger(saved.preset) && saved.preset >= 0 && saved.preset < PRESET_COUNT ? saved.preset : null;
    return { ...cleanSound(saved), presets, preset };
  } catch {
    return { ...DEFAULTS, presets: Array(PRESET_COUNT).fill(null), preset: null };
  }
}

function saveSettings() {
  // While a preset is active, every change is written back into it.
  if (settings.preset !== null) {
    const { key, volume, tone, motion } = settings;
    settings.presets[settings.preset] = { key, volume, tone, motion };
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable: settings just won't persist */
  }
}

const settings = loadSettings();
let ctx = null;
let engine = null;
let playing = false;
let suspendTimer = null;

const keyButtons = [...document.querySelectorAll('#keys button')];
const presetButtons = [...document.querySelectorAll('.preset')];
const fadeButton = document.getElementById('fadeout');
const statusEl = document.getElementById('status');
const sliders = ['volume', 'tone', 'motion'].map((name) => ({
  name,
  input: document.getElementById(name),
  output: document.querySelector(`output[for="${name}"]`), // only Volume shows a number
}));

function renderStatus() {
  const name = KEY_NAMES[settings.key].replace('/', ' or ');
  const preset = settings.preset === null ? '' : ` Preset ${settings.preset + 1}.`;
  statusEl.textContent = `${playing ? 'Playing' : 'Stopped'}. Key ${name}.${preset}`;
}

// A key is lit only while the pad is playing in it.
function renderKeys() {
  keyButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(playing && i === settings.key)));
  fadeButton.setAttribute('aria-disabled', String(!playing));
}

function renderPresets() {
  presetButtons.forEach((button, i) => {
    button.setAttribute('aria-pressed', String(i === settings.preset));
    const saved = settings.presets[i];
    button.querySelector('small').textContent = saved ? KEY_NAMES[saved.key].split('/')[0] : 'Empty';
  });
}

function renderSlider({ name, input, output }) {
  const pct = Math.round(settings[name] * 100);
  input.value = settings[name];
  input.style.setProperty('--f', String(settings[name]));
  input.setAttribute('aria-valuetext', `${pct}%`);
  if (output) output.textContent = `${pct}%`;
}

function renderAll() {
  renderKeys();
  renderPresets();
  sliders.forEach(renderSlider);
  renderStatus();
}

// Every one of these runs inside a tap, which is what lets audio start.
function startPlaying() {
  clearTimeout(suspendTimer);
  if (!ctx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    ctx = new AudioContextClass();
    engine = createPadEngine(ctx, settings);
  }
  ctx.resume();
  engine.setKey(settings.key);
  engine.play();
  playing = true;
}

function stopPlaying() {
  engine.stop();
  playing = false;
  // Free the audio hardware once the fade and reverb tail are over.
  suspendTimer = setTimeout(() => {
    if (!playing && ctx && ctx.state === 'running') ctx.suspend();
  }, SUSPEND_AFTER_STOP_MS);
}

// Tap a key: start it. Tap the lit key: stop. Tap another while playing: crossfade.
keyButtons.forEach((button, i) => {
  button.addEventListener('click', () => {
    if (playing && i === settings.key) {
      stopPlaying();
    } else {
      settings.key = i;
      if (playing) engine.setKey(i);
      else startPlaying();
    }
    saveSettings();
    renderAll();
  });
});

fadeButton.addEventListener('click', () => {
  if (!playing) return;
  stopPlaying();
  renderAll();
});

// An empty preset stores the current sound. A saved one is recalled: the key
// crossfades and the sliders glide, and the pad starts if it was stopped.
presetButtons.forEach((button, i) => {
  button.addEventListener('click', () => {
    const saved = settings.presets[i];
    settings.preset = i;
    if (saved) {
      Object.assign(settings, saved);
      if (playing) {
        engine.setKey(settings.key);
        engine.setVolume(settings.volume, PRESET_GLIDE_SECONDS);
        engine.setTone(settings.tone, PRESET_GLIDE_SECONDS);
        engine.setMotion(settings.motion, PRESET_GLIDE_SECONDS);
      } else {
        if (engine) {
          engine.setVolume(settings.volume);
          engine.setTone(settings.tone);
          engine.setMotion(settings.motion);
        }
        startPlaying();
      }
    }
    saveSettings();
    renderAll();
  });
});

const setters = { volume: 'setVolume', tone: 'setTone', motion: 'setMotion' };
for (const slider of sliders) {
  slider.input.addEventListener('input', () => {
    settings[slider.name] = clamp01(Number(slider.input.value));
    saveSettings();
    engine?.[setters[slider.name]](settings[slider.name]);
    renderSlider(slider);
    renderPresets();
  });
}

renderAll();

if ('serviceWorker' in navigator) {
  // Relative path: works at a domain root and in a subfolder.
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
