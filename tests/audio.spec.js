import { test, expect } from '@playwright/test';

const MINUS_3_DBFS = 10 ** (-3 / 20); // 0.7079
const ROOTS = [130.81, 138.59, 146.83, 155.56, 164.81, 174.61, 185.0, 196.0, 207.65, 110.0, 116.54, 123.47];
const KEY_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// These tests inject an analysis script into the page, which a strict CSP (as in
// the Docker container) correctly blocks. They test the engine, not the CSP;
// the UI and offline specs run under the real policy.
test.use({ bypassCSP: true });

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.addScriptTag({ path: 'tests/browser-analysis.js' });
});

// Render in the page and return plain numbers.
const run = (page, fn, arg) => page.evaluate(fn, arg);

test('pure mappings: key roots, tone cutoff, squared volume', async ({ page }) => {
  const r = await run(page, async () => {
    const m = await import(new URL('audio/engine.js', document.baseURI).href);
    return {
      roots: Array.from({ length: 12 }, (_, i) => m.keyRootHz(i)),
      cut0: m.toneToCutoff(0), cut1: m.toneToCutoff(1), cutMid: m.toneToCutoff(0.5),
      oldCut75: 300 * 20 ** 0.75, upper0: m.toneToUpperLevel(0), upper1: m.toneToUpperLevel(1),
      vol: [0, 0.5, 1].map(m.volumeToGain),
      lfo: Object.values(m.LFO_HZ),
      fades: m.FADE_SECONDS,
    };
  });
  r.roots.forEach((hz, i) => expect(hz).toBeCloseTo(ROOTS[i], 1));
  expect(r.roots[9]).toBeCloseTo(110, 6); // A2
  expect(r.roots[8]).toBeCloseTo(207.65, 1); // G#3
  expect(Math.min(...r.roots)).toBeGreaterThanOrEqual(110 - 1e-6);
  expect(Math.max(...r.roots)).toBeLessThanOrEqual(207.66);
  expect(r.cut0).toBeCloseTo(300, 6);
  // The top of the knob is the old 75% position: about 2.83 kHz, not 6 kHz.
  expect(r.cut1).toBeCloseTo(r.oldCut75, 6);
  expect(r.cut1).toBeLessThan(2900);
  expect(r.cutMid).toBeCloseTo(Math.sqrt(300 * r.cut1), 3); // logarithmic curve
  expect(r.upper0).toBeCloseTo(0.12, 6);
  expect(r.upper1).toBeCloseTo(0.12 + 0.88 * 0.75, 6);
  expect(r.vol).toEqual([0, 0.25, 1]);
  r.lfo.forEach((hz) => { expect(hz).toBeGreaterThanOrEqual(0.05); expect(hz).toBeLessThanOrEqual(0.2); });
  expect(r.fades).toEqual({ playStop: 2, keyChange: 3 });
});

test('not silent at default settings, silent at volume 0', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const loud = await t.render({ seconds: 6, engine: { key: 0, volume: 0.6, tone: 0.5, motion: 0.3 } });
    const mute = await t.render({ seconds: 6, engine: { key: 0, volume: 0, tone: 0.5, motion: 0.3 } });
    return { rms: t.rmsOf(t.slice(loud[0], 3, 6)), muteRms: t.rmsOf(t.slice(mute[0], 3, 6)), peak: t.peakOf(loud[0]) };
  });
  console.log('default settings: rms', r.rms.toFixed(4), 'peak', r.peak.toFixed(4));
  expect(r.rms).toBeGreaterThan(0.01); // > -40 dBFS
  expect(r.muteRms).toBeLessThan(1e-6);
});

test('no clipping: peak below -3 dBFS at worst-case settings in every key', async ({ page }) => {
  const peaks = await run(page, async () => {
    const t = window.padTest;
    const out = [];
    for (let key = 0; key < 12; key++) {
      const ch = await t.render({ seconds: 8, engine: { key, volume: 1, tone: 1, motion: 1 } });
      out.push(Math.max(t.peakOf(ch[0]), t.peakOf(ch[1])));
    }
    return out;
  });
  console.log('worst-case peaks (linear):', peaks.map((p) => p.toFixed(3)).join(' '));
  for (const p of peaks) {
    expect(Number.isNaN(p)).toBe(false);
    expect(p).toBeGreaterThan(0.05);
    expect(p).toBeLessThan(MINUS_3_DBFS);
  }
});

test('no clipping during a key crossfade at maximum settings', async ({ page }) => {
  const peak = await run(page, async () => {
    const t = window.padTest;
    const events = [3, 5, 7, 9, 11, 13].map((s, i) => ({ t: s * 1.0, op: 'setKey', arg: (i * 5 + 3) % 12 }));
    const ch = await t.render({ seconds: 20, engine: { key: 0, volume: 1, tone: 1, motion: 1 }, events });
    return Math.max(t.peakOf(ch[0]), t.peakOf(ch[1]));
  });
  console.log('crossfade worst-case peak:', peak.toFixed(3));
  expect(peak).toBeLessThan(MINUS_3_DBFS);
});

for (let key = 0; key < 12; key++) {
  test(`voicing and root frequency, key ${KEY_NAMES[key]}`, async ({ page }) => {
    const root = ROOTS[key];
    const r = await run(page, async ({ key, root }) => {
      const t = window.padTest;
      const ch = await t.render({ seconds: 8.5, engine: { key, volume: 0.6, tone: 0.5, motion: 0 } });
      const mag = t.spectrum(ch, 2.9);
      return t.bandPeaks(mag, {
        root: [root * 0.9, root * 1.1],
        below: [20, root * 0.85],
        fifth: [root * 1.45, root * 1.55],
        minorThird: [root * 1.17, root * 1.23],
        majorThird: [root * 1.23, root * 1.29],
      });
    }, { key, root });
    // The strongest component near the root sits on the root (detune spread is under 1%).
    expect(Math.abs(r.root.hz - root) / root).toBeLessThan(0.01);
    expect(r.root.db).toBeGreaterThan(-12);
    // Nothing below the root, a clear fifth, and no third.
    expect(r.below.db).toBeLessThan(-45);
    expect(r.fifth.db).toBeGreaterThan(-20);
    expect(r.minorThird.db).toBeLessThan(-40);
    expect(r.majorThird.db).toBeLessThan(-40);
  });
}

test('tone raises the upper octave and opens the filter', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const root = 130.81;
    const measure = async (tone) => {
      const ch = await t.render({ seconds: 8.5, engine: { key: 0, volume: 0.6, tone, motion: 0 } });
      const p = t.bandPeaks(t.spectrum(ch, 2.9), { root: [root * 0.97, root * 1.03], upper: [root * 1.94, root * 2.06], bright: [2500, 5500] });
      return { upperVsRoot: p.upper.db - p.root.db, brightDb: p.bright.db };
    };
    return { low: await measure(0), high: await measure(1) };
  });
  console.log('tone 0 vs 1:', JSON.stringify(r));
  expect(r.high.upperVsRoot).toBeGreaterThan(r.low.upperVsRoot + 6);
  expect(r.high.brightDb).toBeGreaterThan(r.low.brightDb + 20);
});

test('motion 0 is steady, motion 1 moves', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    // Left-channel level in 12 s windows (hop 2 s), once the 2 s fade-in and
    // the 4.5 s reverb build-up are over. The window is much longer than the
    // 0.5 to 2 s beating between detuned oscillators (the chorus, present at
    // any motion), so this measures slow movement. LFOs run 5 to 20 s per cycle.
    const variation = async (motion) => {
      const ch = await t.render({ seconds: 56, engine: { key: 0, volume: 0.6, tone: 0.3, motion } });
      const levels = [];
      for (let s = 8; s + 12 <= 56; s += 2) levels.push(t.rmsOf(t.slice(ch[0], s, s + 12)));
      const lo = Math.min(...levels), hi = Math.max(...levels);
      return (hi - lo) / ((hi + lo) / 2);
    };
    return { steady: await variation(0), moving: await variation(1) };
  });
  console.log('level variation, motion 0:', r.steady.toFixed(4), 'motion 1:', r.moving.toFixed(4));
  expect(r.steady).toBeLessThan(0.1);
  expect(r.moving).toBeGreaterThan(r.steady * 2.5);
});

test('nothing clicks: play, stop, key change and slider moves are ramped', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    // Quiet, dark settings so steady-state sample steps are small and a click would stand out.
    const base = { key: 0, volume: 0.5, tone: 0.25, motion: 0 };
    // Largest sample-to-sample step during the change, relative to the larger
    // of the steady states before and after it. A click would be a step far
    // beyond both.
    const ratio = async (events, from, to, seconds) => {
      const ch = await t.render({ seconds, engine: base, events });
      const before = t.maxStep(t.slice(ch[0], 5, 6));
      const after = t.maxStep(t.slice(ch[0], seconds - 1.5, seconds - 0.5));
      return { change: t.maxStep(t.slice(ch[0], from, to)) / Math.max(before, after), before, after };
    };
    return {
      keyChange: await ratio([{ t: 6, op: 'setKey', arg: 7 }], 6, 12, 14),
      volumeJump: await ratio([{ t: 6, op: 'setVolume', arg: 1 }], 6, 8, 12),
      toneJump: await ratio([{ t: 6, op: 'setTone', arg: 1 }], 6, 8, 12),
      motionJump: await ratio([{ t: 6, op: 'setMotion', arg: 1 }], 6, 8, 12),
      // Stop at 6 s: the whole fade-out and the moment oscillators are cut.
      stop: await ratio([{ t: 6, op: 'stop' }], 6, 12, 14),
    };
  });
  console.log('max step vs larger steady state:', JSON.stringify(r, (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));
  expect(r.keyChange.change).toBeLessThan(1.5);
  expect(r.stop.change).toBeLessThan(1.5);
  expect(r.volumeJump.change).toBeLessThan(1.5);
  expect(r.toneJump.change).toBeLessThan(1.5);
  expect(r.motionJump.change).toBeLessThan(1.5);
});

test('play and stop fade over about 2 seconds', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const win = (ch, s) => t.rmsOf(t.slice(ch, s, s + 0.5));
    const opts = { key: 0, volume: 0.8, tone: 0.5, motion: 0 };
    const up = await t.render({ seconds: 12, engine: opts });
    const down = await t.render({ seconds: 20, engine: opts, events: [{ t: 10, op: 'stop' }] });
    const full = t.rmsOf(t.slice(up[0], 8, 12));
    const f = (ch, s) => +(win(ch, s) / full).toFixed(3);
    return {
      up: [0, 0.5, 1, 1.5, 2, 3].map((s) => f(up[0], s)),
      // Level 0, 0.5, 1, 2 and 3 s after Stop (the reverb tail rings on briefly).
      down: [10, 10.5, 11, 12, 13].map((s) => f(down[0], s)),
      end: t.peakOf(t.slice(down[0], 17, 20)),
    };
  });
  console.log('fade-in at 0,0.5,1,1.5,2,3 s:', r.up.join(' '), '| after Stop at 0,0.5,1,2,3 s:', r.down.join(' '));
  expect(r.up[0]).toBeLessThan(0.1); // starts from silence, no jump
  expect(r.up[2]).toBeGreaterThan(r.up[0]);
  expect(r.up[5]).toBeGreaterThan(r.up[2]);
  expect(r.up[1]).toBeLessThan(0.7); // still well short of full at 0.5 s
  expect(r.down[0]).toBeGreaterThan(r.down[2]); // falling
  expect(r.down[2]).toBeGreaterThan(r.down[4]);
  expect(r.down[4]).toBeLessThan(0.35);
  expect(r.end).toBeLessThan(1e-4); // true silence once the tail is gone
});

test('warm voicing: little energy up high, and Tone still opens the top end', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const hz = t.SR / (1 << 18);
    // Share of spectral power above `from` Hz, in dB relative to the total (40 Hz to 12 kHz).
    const above = (mag, from) => {
      let tot = 0, hi = 0;
      for (let i = Math.ceil(40 / hz); i < Math.floor(12000 / hz); i++) {
        const p = mag[i] * mag[i];
        tot += p;
        if (i * hz > from) hi += p;
      }
      return 10 * Math.log10(hi / tot + 1e-12);
    };
    const out = {};
    for (const tone of [0, 0.4, 0.7, 1]) {
      const ch = await t.render({ seconds: 8.5, engine: { key: 0, volume: 0.8, tone, motion: 0 } });
      const mag = t.spectrum(ch, 3);
      out[tone] = { above1k: +above(mag, 1000).toFixed(1), above2k: +above(mag, 2000).toFixed(1) };
    }
    return out;
  });
  console.log('share of power above 1k / 2k (dB re total):', JSON.stringify(r));
  // The default Tone (0.4) and the top of the knob (1.0, the old 75% position).
  expect(r[0.4].above2k).toBeLessThan(-60);
  expect(r[1].above2k).toBeLessThan(-30);
  // Tone must still do something audible across its range.
  expect(r[1].above2k).toBeGreaterThan(r[0.7].above2k + 5);
  expect(r[0.7].above2k).toBeGreaterThan(r[0].above2k + 20);
});

test('reverb impulse response is dark, blooms in, and rings for seconds', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const m = await import(new URL('audio/engine.js', document.baseURI).href);
    const ctx = new OfflineAudioContext(2, t.SR, t.SR);
    const ir = m.makeImpulseResponse(ctx).getChannelData(0);
    const n = 1 << 18, hz = t.SR / n;
    const buf = new Float64Array(n);
    buf.set(ir.subarray(0, n));
    const mag = t.spectrum([buf, buf], 0);
    let tot = 0, cen = 0, hi = 0;
    for (let i = Math.ceil(40 / hz); i < Math.floor(12000 / hz); i++) {
      const p = mag[i] * mag[i];
      tot += p; cen += p * i * hz;
      if (i * hz > 2000) hi += p;
    }
    const rms = (a, b) => t.rmsOf(ir.subarray(Math.round(a * t.SR), Math.round(b * t.SR)));
    return {
      centroid: cen / tot,
      above2k: 10 * Math.log10(hi / tot),
      preDelay: t.peakOf(ir.subarray(0, Math.round(0.025 * t.SR))),
      early: rms(0.1, 0.3), mid: rms(1.5, 1.7), late: rms(3.5, 3.7),
      seconds: ir.length / t.SR,
    };
  });
  console.log('reverb IR:', JSON.stringify(r, (k, v) => (typeof v === 'number' ? +v.toFixed(3) : v)));
  // The previous IR measured a 4.1 kHz centroid and -1.7 dB above 2 kHz.
  expect(r.centroid).toBeLessThan(2000);
  expect(r.above2k).toBeLessThan(-5);
  expect(r.preDelay).toBe(0);
  expect(r.mid).toBeLessThan(r.early);
  expect(r.late).toBeLessThan(r.mid);
  expect(r.late).toBeGreaterThan(0); // still ringing near the end
  expect(r.seconds).toBeGreaterThanOrEqual(4);
});

test('string layer: present, underneath the pad, same notes', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const root = 130.81;
    const opts = { key: 0, volume: 0.5, tone: 0.5, motion: 0 };
    const withStrings = await t.render({ seconds: 8.5, engine: { ...opts, strings: 1 } });
    const padOnly = await t.render({ seconds: 8.5, engine: { ...opts, strings: 0 } });
    // The chain is linear at this level, so the difference is the strings alone.
    const diff = withStrings.map((ch, c) => ch.map((x, i) => x - padOnly[c][i]));
    const seg = (ch) => t.slice(ch, 4, 8);
    const stringsRms = t.rmsOf(seg(diff[0]));
    const padRms = t.rmsOf(seg(padOnly[0]));
    // Strings-only spectrum: the notes present, and still no third.
    const bands = t.bandPeaks(t.spectrum(diff, 2.9), {
      root: [root * 0.97, root * 1.03], fifth: [root * 1.47, root * 1.53], octave: [root * 1.97, root * 2.03],
      below: [20, root * 0.85], minorThird: [root * 1.17, root * 1.23], majorThird: [root * 1.23, root * 1.29],
    });
    return { ratio: stringsRms / padRms, stringsRms, padRms, peak: Math.max(t.peakOf(withStrings[0]), t.peakOf(withStrings[1])), bands };
  });
  console.log('strings/pad level:', r.ratio.toFixed(2), 'peak', r.peak.toFixed(3), 'bands', JSON.stringify(r.bands, (k, v) => (typeof v === 'number' ? +v.toFixed(1) : v)));
  expect(r.stringsRms).toBeGreaterThan(0.005); // audible, not a rounding error
  expect(r.ratio).toBeGreaterThan(0.25); // a real layer...
  expect(r.ratio).toBeLessThan(0.9); // ...but underneath the pad
  expect(r.bands.root.db).toBeGreaterThan(-15);
  expect(r.bands.fifth.db).toBeGreaterThan(-25);
  expect(r.bands.below.db).toBeLessThan(-40);
  expect(r.bands.minorThird.db).toBeLessThan(-35);
  expect(r.bands.majorThird.db).toBeLessThan(-35);
});

test('limiter and ceiling stay idle: at maximum settings the output is still linear', async ({ page }) => {
  // If the limiter or soft ceiling were working, halving the volume gain
  // would not halve the peak. This keeps the sound free of limiter distortion.
  const r = await run(page, async () => {
    const t = window.padTest;
    const peak = async (volume) => {
      const ch = await t.render({ seconds: 8, engine: { key: 9, volume, tone: 1, motion: 1 } });
      return Math.max(t.peakOf(ch[0]), t.peakOf(ch[1]));
    };
    return { full: await peak(1), half: await peak(Math.SQRT1_2) }; // gain 1.0 vs 0.5
  });
  console.log('peak at max / at half gain:', r.full.toFixed(3), r.half.toFixed(3), 'ratio', (r.full / r.half).toFixed(3));
  expect(r.full / r.half).toBeGreaterThan(1.9);
  expect(r.full / r.half).toBeLessThan(2.1);
  expect(r.full).toBeLessThan(0.5); // below the ceiling's knee (key A is the loudest)
});

// ---- Key changes must never leave a hole ----------------------------------
// Detuned oscillators of similar strength at nearly the same pitch beat down
// to almost nothing every second or two. The ensembles keep one dominant
// oscillator per note so that depth stays small. Measured on 50 ms windows.

test('a fresh voice never beats down to near silence, in any key', async ({ page }) => {
  const rows = await run(page, async () => {
    const t = window.padTest;
    const out = [];
    for (let key = 0; key < 12; key++) {
      const ch = await t.render({ seconds: 20, engine: { key, volume: 0.6, tone: 0.5, motion: 0 } });
      const mix = ch[0].map((x, i) => (x + ch[1][i]) / 2);
      const w = [];
      for (let s = 2.5; s + 0.05 < 20; s += 0.05) w.push(20 * Math.log10(t.rmsOf(t.slice(mix, s, s + 0.05)) + 1e-9));
      const sorted = [...w].sort((a, b) => a - b);
      out.push(sorted[0] - sorted[Math.floor(w.length / 2)]);
    }
    return out;
  });
  console.log('deepest 50 ms dip under the median, per key (dB):', rows.map((x) => x.toFixed(1)).join(' '));
  // Before the ensembles were reworked these reached -8.8 dB.
  for (const dip of rows) expect(dip).toBeGreaterThan(-6);
});

test('key changes do not dip into a hole (fourths, fifths and neighbours)', async ({ page }) => {
  const dips = await run(page, async () => {
    const t = window.padTest;
    const at = 8;
    const level = (mix, s) => 20 * Math.log10(t.rmsOf(t.slice(mix, s, s + 0.05)) + 1e-9);
    const median = (mix, a, b) => {
      const v = [];
      for (let x = a; x < b; x += 0.05) v.push(level(mix, x));
      return v.sort((p, q) => p - q)[Math.floor(v.length / 2)];
    };
    const out = [];
    for (const d of [1, 5, 7]) {
      for (let from = 0; from < 12; from++) {
        const ch = await t.render({ seconds: at + 9, engine: { key: from, volume: 0.6, tone: 0.5, motion: 0 }, events: [{ t: at, op: 'setKey', arg: (from + d) % 12 }] });
        const mix = ch[0].map((x, i) => (x + ch[1][i]) / 2);
        const ref = Math.min(median(mix, at - 3, at - 0.3), median(mix, at + 6, at + 9));
        let min = 1e9;
        for (let x = at; x < at + 4.5; x += 0.05) min = Math.min(min, level(mix, x));
        out.push({ from, d, dip: min - ref });
      }
    }
    return out;
  });
  const worst = dips.reduce((a, b) => (b.dip < a.dip ? b : a));
  console.log(`worst dip over ${dips.length} key changes: ${worst.dip.toFixed(1)} dB (key ${worst.from}, +${worst.d} semitones)`);
  // Before the rework 23 of 72 such changes dipped below -6 dB, worst -8.6 dB;
  // in real time the worst reached -17 dB. A crossfade itself costs a few dB.
  for (const { dip } of dips) expect(dip).toBeGreaterThan(-6);
});
