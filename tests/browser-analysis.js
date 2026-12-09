// Runs inside the page (injected by the tests). Renders the real engine in an
// OfflineAudioContext and measures the result. Returns numbers only.
window.padTest = (() => {
  const SR = 48000;

  // opts: { seconds, engine: {key, volume, tone, motion}, events: [{t, op, arg}] }
  async function render(opts) {
    const { createPadEngine } = await import(new URL('audio/engine.js', document.baseURI).href);
    const ctx = new OfflineAudioContext(2, Math.round(SR * opts.seconds), SR);
    const engine = createPadEngine(ctx, opts.engine || {});
    engine.play();
    for (const ev of opts.events || []) {
      if (ev.t <= 0) engine[ev.op](ev.arg);
      else ctx.suspend(ev.t).then(() => { engine[ev.op](ev.arg); ctx.resume(); });
    }
    const buf = await ctx.startRendering();
    return [buf.getChannelData(0), buf.getChannelData(1)];
  }

  const slice = (ch, from, to) => ch.subarray(Math.round(from * SR), Math.round(to * SR));
  const peakOf = (a) => { let p = 0; for (const x of a) { const v = Math.abs(x); if (v > p) p = v; if (Number.isNaN(x)) return NaN; } return p; };
  const rmsOf = (a) => { let s = 0; for (const x of a) s += x * x; return Math.sqrt(s / a.length); };
  const maxStep = (a) => { let m = 0; for (let i = 1; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - a[i - 1])); return m; };

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
          const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
        }
      }
    }
  }

  // Spectrum of the left+right mix, Hann windowed, 2^18 samples from `from`.
  function spectrum(channels, from) {
    const n = 1 << 18, start = Math.round(from * SR);
    const re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      re[i] = (channels[0][start + i] + channels[1][start + i]) * 0.5 * w;
    }
    fft(re, im);
    const mag = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) mag[i] = Math.hypot(re[i], im[i]);
    return mag;
  }

  // bands: { name: [loHz, hiHz] } -> { name: { hz, db } } with db relative to the global peak.
  function bandPeaks(mag, bands) {
    const hzPerBin = SR / (1 << 18);
    let global = 0;
    for (let i = 5; i < mag.length; i++) global = Math.max(global, mag[i]);
    const out = {};
    for (const [name, [lo, hi]] of Object.entries(bands)) {
      let best = 0, bestBin = 0;
      for (let i = Math.floor(lo / hzPerBin); i <= Math.ceil(hi / hzPerBin); i++) {
        if (mag[i] > best) { best = mag[i]; bestBin = i; }
      }
      out[name] = { hz: bestBin * hzPerBin, db: 20 * Math.log10((best || 1e-12) / global) };
    }
    return out;
  }

  return { SR, render, slice, peakOf, rmsOf, maxStep, spectrum, bandPeaks };
})();
