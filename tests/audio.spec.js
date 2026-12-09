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
      const ch = await t.render({ seconds: 8.5, engine: { key, volume: 0.6, tone: 0.85, motion: 0 } });
      const mag = t.spectrum(ch, 2.9);
      return t.bandPeaks(mag, {
        root: [root * 0.97, root * 1.03],
        fifth: [root * 1.47, root * 1.52], // equal-tempered fifth is 1.4983
        octave: [root * 1.97, root * 2.03],
        fifthUp: [root * 2.95, root * 3.05],
        below: [20, root * 0.85],
        minorThird: [root * 1.17, root * 1.23],
        majorThird: [root * 1.23, root * 1.29],
        thirdUp: [root * 2.43, root * 2.57],
      });
    }, { key, root });
    // The root sits on its equal-tempered frequency (detune spread is under 2%),
    // as a quieter foundation under the octave and the fifth above it.
    expect(Math.abs(r.root.hz - root) / root).toBeLessThan(0.02);
    expect(r.root.db).toBeGreaterThan(-35);
    expect(r.root.db).toBeLessThan(-3); // a foundation, not the lead
    expect(r.fifth.db).toBeGreaterThan(-25);
    // The octave and the fifth above it lead. How far each stands out varies by
    // key, because the voice's own harmonics overlap differently in each.
    expect(r.octave.db).toBeGreaterThan(-18);
    expect(r.fifthUp.db).toBeGreaterThan(-18);
    expect(Math.max(r.octave.db, r.fifthUp.db)).toBeGreaterThan(-4);
    // Nothing below the root, and never a third.
    expect(r.below.db).toBeLessThan(-45);
    expect(r.minorThird.db).toBeLessThan(-40);
    expect(r.majorThird.db).toBeLessThan(-40);
    expect(r.thirdUp.db).toBeLessThan(-35);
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

test('default voicing is close to the reference pad, and Tone keeps its range', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const hz = t.SR / (1 << 18);
    // Share of spectral power in [lo, hi) Hz, in dB re the total (40 Hz to 12 kHz).
    const share = (mag, lo, hi) => {
      let tot = 0, part = 0;
      for (let i = Math.ceil(40 / hz); i < Math.floor(12000 / hz); i++) {
        const p = mag[i] * mag[i];
        tot += p;
        if (i * hz >= lo && i * hz < hi) part += p;
      }
      return 10 * Math.log10(part / tot + 1e-12);
    };
    const out = {};
    for (const tone of [0, 0.4, 0.85, 1]) {
      const ch = await t.render({ seconds: 8.5, engine: { key: 0, volume: 0.8, tone, motion: 0.2 } });
      const mag = t.spectrum(ch, 3);
      let cen = 0, all = 0;
      for (let i = Math.ceil(40 / hz); i < Math.floor(12000 / hz); i++) { cen += mag[i] * mag[i] * i * hz; all += mag[i] * mag[i]; }
      out[tone] = {
        centroid: Math.round(cen / all),
        above1k: share(mag, 1000, 12000), above4k: share(mag, 4000, 12000),
        b80: share(mag, 80, 160), b160: share(mag, 160, 320), b320: share(mag, 320, 640), b640: share(mag, 640, 1280),
      };
    }
    return out;
  });
  const fmt = (o) => JSON.stringify(o, (k, v) => (typeof v === 'number' ? +v.toFixed(1) : v));
  console.log('spectral balance by Tone (dB re total):', fmt(r));
  // A reference pad measured (steady part, key C): centroid 599 Hz; power 160-320
  // Hz -6.4 dB, 320-640 -2.9, 640-1280 -7.8, above 1 kHz -6.9, above 4 kHz -36.4.
  // The Tone cap keeps the very top duller on purpose, and the low octave sits
  // halfway between the reference (-24 dB) and a low-heavy pad.
  const d = r[0.85];
  expect(d.centroid).toBeGreaterThan(350);
  expect(d.centroid).toBeLessThan(700);
  expect(d.above1k).toBeGreaterThan(-16);
  expect(d.above1k).toBeLessThan(-4);
  expect(Math.abs(d.b160 - -6.4)).toBeLessThan(5);
  expect(Math.abs(d.b320 - -2.9)).toBeLessThan(5);
  expect(Math.abs(d.b640 - -7.8)).toBeLessThan(5);
  expect(d.b80).toBeLessThan(-12);
  // The very top stays tame at every setting, and Tone 0 stays dark and warm.
  for (const tone of [0, 0.4, 0.85, 1]) expect(r[tone].above4k).toBeLessThan(-45);
  expect(r[0].above1k).toBeLessThan(-45);
  // Tone must still do something audible across its range.
  expect(r[0.85].above1k).toBeGreaterThan(r[0.4].above1k + 10);
  expect(r[0.4].above1k).toBeGreaterThan(r[0].above1k + 10);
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
  expect(r.stringsRms).toBeGreaterThan(0.001); // audible, not a rounding error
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
  // Checked on the loudest keys (the per-key trim moves the peaks around).
  const r = await run(page, async () => {
    const t = window.padTest;
    const peak = async (key, volume) => {
      const ch = await t.render({ seconds: 8, engine: { key, volume, tone: 1, motion: 1 } });
      return Math.max(t.peakOf(ch[0]), t.peakOf(ch[1]));
    };
    const out = [];
    for (const key of [0, 7, 8, 11]) out.push({ key, full: await peak(key, 1), half: await peak(key, Math.SQRT1_2) }); // gain 1.0 vs 0.5
    return out;
  });
  console.log('peak at max / half gain per key:', r.map((x) => `key ${x.key}: ${x.full.toFixed(3)} / ${x.half.toFixed(3)}`).join(' | '));
  for (const x of r) {
    expect(x.full / x.half).toBeGreaterThan(1.9);
    expect(x.full / x.half).toBeLessThan(2.1);
    expect(x.full).toBeLessThan(0.5); // below the ceiling's knee
  }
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

// 12 key changes per interval, in separate tests so they run in parallel.
for (const [interval, label] of [[1, 'a semitone'], [5, 'a fourth'], [7, 'a fifth']]) {
  test(`key changes do not dip into a hole: up ${label}`, async ({ page }) => {
    test.setTimeout(240_000);
    const dips = await run(page, async (d) => {
      const t = window.padTest;
      const at = 8;
      const level = (mix, s) => 20 * Math.log10(t.rmsOf(t.slice(mix, s, s + 0.05)) + 1e-9);
      const median = (mix, a, b) => {
        const v = [];
        for (let x = a; x < b; x += 0.05) v.push(level(mix, x));
        return v.sort((p, q) => p - q)[Math.floor(v.length / 2)];
      };
      const out = [];
      for (let from = 0; from < 12; from++) {
        const ch = await t.render({ seconds: at + 9, engine: { key: from, volume: 0.6, tone: 0.5, motion: 0 }, events: [{ t: at, op: 'setKey', arg: (from + d) % 12 }] });
        const mix = ch[0].map((x, i) => (x + ch[1][i]) / 2);
        const ref = Math.min(median(mix, at - 3, at - 0.3), median(mix, at + 6, at + 9));
        let min = 1e9;
        for (let x = at; x < at + 4.5; x += 0.05) min = Math.min(min, level(mix, x));
        out.push({ from, dip: min - ref });
      }
      return out;
    }, interval);
    const worst = dips.reduce((a, b) => (b.dip < a.dip ? b : a));
    console.log(`worst dip, 12 key changes up ${label}: ${worst.dip.toFixed(1)} dB (from key ${worst.from})`);
    // Before the rework 23 of 72 such changes dipped below -6 dB, worst -8.6 dB;
    // in real time the worst reached -17 dB. A crossfade itself costs a few dB.
    for (const { dip } of dips) expect(dip).toBeGreaterThan(-6);
  });
}

test('a note shared by two keys keeps sounding through the key change', async ({ page }) => {
  // C to G: G4 (the fifth up in C) becomes the octave in G, and G3 the root.
  // Cancelling copies of one pitch were what left a hole, so the tone is kept.
  const r = await run(page, async () => {
    const t = window.padTest;
    const at = 8;
    const ch = await t.render({ seconds: at + 12, engine: { key: 0, volume: 0.6, tone: 0.85, motion: 0 }, events: [{ t: at, op: 'setKey', arg: 7 }] });
    const G4 = 392.0;
    const bandDb = (from) => {
      const p = t.bandPeaks(t.spectrum(ch, from), { g4: [G4 * 0.985, G4 * 1.015] });
      return p.g4.db;
    };
    // G4 level in the 5.5 s before the change and the 5.5 s from 3.6 s after it.
    return { before: bandDb(at - 5.4), after: bandDb(at + 3.6) };
  });
  console.log('G4 relative level before / after the C to G change:', r.before.toFixed(1), r.after.toFixed(1));
  expect(r.before).toBeGreaterThan(-12);
  expect(r.after).toBeGreaterThan(-12);
});

test('every key is about equally loud, so a key change is not a level jump', async ({ page }) => {
  const r = await run(page, async () => {
    const t = window.padTest;
    const spread = async (tone) => {
      const dbs = [];
      for (let key = 0; key < 12; key++) {
        const ch = await t.render({ seconds: 14, engine: { key, volume: 0.6, tone, motion: 0 } });
        const mix = ch[0].map((x, i) => (x + ch[1][i]) / 2);
        dbs.push(20 * Math.log10(t.rmsOf(t.slice(mix, 6, 14))));
      }
      return { spread: Math.max(...dbs) - Math.min(...dbs), dbs: dbs.map((x) => +x.toFixed(1)) };
    };
    return { def: await spread(0.85), dark: await spread(0.4), top: await spread(1) };
  });
  console.log('loudness spread across the 12 keys (dB): default Tone', r.def.spread.toFixed(1), '| Tone 0.4', r.dark.spread.toFixed(1), '| Tone 1', r.top.spread.toFixed(1));
  // Before the per-key trim this was 6.9 dB at the default Tone.
  expect(r.def.spread).toBeLessThan(1.5);
  expect(r.dark.spread).toBeLessThan(3.5);
  expect(r.top.spread).toBeLessThan(3.5);
});
