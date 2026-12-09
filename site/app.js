// Controls and saved settings. The AudioContext is only created or resumed
// inside a user tap (the Play button): the page never plays on its own.
import { createPadEngine, KEY_NAMES } from './audio/engine.js';

const STORAGE_KEY = 'ambient-pads:settings';
const DEFAULTS = { key: 0, volume: 0.8, tone: 0.85, motion: 0.2 };
const SUSPEND_AFTER_STOP_MS = 8000; // after the fade and the reverb tail

const clamp01 = (x) => Math.min(1, Math.max(0, x));

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const num = (v, fallback) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
    return {
      key: Math.min(11, Math.max(0, Math.round(num(saved.key, DEFAULTS.key)))),
      volume: clamp01(num(saved.volume, DEFAULTS.volume)),
      tone: clamp01(num(saved.tone, DEFAULTS.tone)),
      motion: clamp01(num(saved.motion, DEFAULTS.motion)),
    };
  } catch {
    return { ...DEFAULTS };
  }
}

function saveSettings() {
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
const playButton = document.getElementById('play');
const statusEl = document.getElementById('status');
const sliders = ['volume', 'tone', 'motion'].map((name) => ({
  name,
  input: document.getElementById(name),
  output: document.querySelector(`output[for="${name}"]`),
}));

function renderStatus() {
  const name = KEY_NAMES[settings.key].replace('/', ' or ');
  statusEl.textContent = `${playing ? 'Playing' : 'Stopped'}. Key ${name}.`;
}

function renderKeys() {
  keyButtons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === settings.key)));
}

function renderSlider({ name, input, output }) {
  const pct = Math.round(settings[name] * 100);
  input.value = settings[name];
  input.style.setProperty('--fill', `${settings[name] * 100}%`);
  input.setAttribute('aria-valuetext', `${pct}%`);
  output.textContent = `${pct}%`;
}

function renderPlay() {
  playButton.textContent = playing ? 'Stop' : 'Play';
  playButton.dataset.playing = String(playing);
}

function ensureEngine() {
  if (!ctx) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    ctx = new AudioContextClass();
    engine = createPadEngine(ctx, settings);
  }
}

playButton.addEventListener('click', () => {
  clearTimeout(suspendTimer);
  if (!playing) {
    ensureEngine();
    ctx.resume(); // inside the tap, as browsers require
    engine.play();
    playing = true;
  } else {
    engine.stop();
    playing = false;
    // Free the audio hardware once the fade and reverb tail are over.
    suspendTimer = setTimeout(() => {
      if (!playing && ctx && ctx.state === 'running') ctx.suspend();
    }, SUSPEND_AFTER_STOP_MS);
  }
  renderPlay();
  renderStatus();
});

keyButtons.forEach((button, i) => {
  button.addEventListener('click', () => {
    settings.key = i;
    saveSettings();
    engine?.setKey(i);
    renderKeys();
    renderStatus();
  });
});

const setters = { volume: 'setVolume', tone: 'setTone', motion: 'setMotion' };
for (const slider of sliders) {
  slider.input.addEventListener('input', () => {
    settings[slider.name] = clamp01(Number(slider.input.value));
    saveSettings();
    engine?.[setters[slider.name]](settings[slider.name]);
    renderSlider(slider);
  });
}

renderKeys();
sliders.forEach(renderSlider);
renderPlay();
renderStatus();

if ('serviceWorker' in navigator) {
  // Relative path: works at a domain root and in a subfolder.
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
