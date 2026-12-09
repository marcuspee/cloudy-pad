import { test, expect } from '@playwright/test';

// Count AudioContexts the page creates, without touching the app's code.
const trackAudioContexts = (page) =>
  page.addInitScript(() => {
    window.__contexts = [];
    const Original = window.AudioContext;
    window.AudioContext = class extends Original {
      constructor(...args) {
        super(...args);
        window.__contexts.push(this);
      }
    };
  });

const lit = (page) => page.locator('#keys button[aria-pressed="true"]');

test('never auto-plays: no AudioContext until a key is tapped', async ({ page }) => {
  await trackAudioContexts(page);
  await page.goto('/');
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => window.__contexts.length)).toBe(0);

  // Moving a slider is not a reason to start audio either.
  await page.getByRole('slider', { name: 'Volume' }).press('ArrowRight');
  expect(await page.evaluate(() => window.__contexts.length)).toBe(0);
  await expect(lit(page)).toHaveCount(0);

  // Tapping a key starts the pad in that key.
  await page.getByRole('button', { name: 'D', exact: true }).click();
  expect(await page.evaluate(() => window.__contexts.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__contexts[0].state)).toBe('running');
  await expect(page.locator('#status')).toHaveText('Playing. Key D.');
  await expect(lit(page)).toHaveCount(1);

  // Tapping the lit key again stops it.
  await page.getByRole('button', { name: 'D', exact: true }).click();
  await expect(page.locator('#status')).toHaveText('Stopped. Key D.');
  await expect(lit(page)).toHaveCount(0);
});

test('a piano octave: 7 white and 5 black keys, only the playing key is lit', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#keys .white')).toHaveCount(7);
  await expect(page.locator('#keys .black')).toHaveCount(5);
  // Black keys sit above and are narrower than the white ones.
  const geo = await page.evaluate(() => {
    const box = (sel) => document.querySelector(sel).getBoundingClientRect();
    return { white: box('.white'), black: box('.black') };
  });
  expect(geo.black.height).toBeLessThan(geo.white.height);
  expect(geo.black.width).toBeLessThan(geo.white.width);

  await page.getByRole('button', { name: 'F sharp or G flat' }).click();
  await expect(lit(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'F sharp or G flat' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toHaveText('Playing. Key F♯ or G♭.');

  // Another key crossfades: the highlight moves, the pad keeps playing.
  await page.getByRole('button', { name: 'A', exact: true }).click();
  await expect(lit(page)).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'A', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toHaveText('Playing. Key A.');

  // The lit key is visibly different, and yellow.
  const bg = (el) => el.evaluate((n) => getComputedStyle(n).backgroundColor);
  expect(await bg(lit(page))).toBe('rgb(255, 213, 74)');
  expect(await bg(page.locator('#keys .white[aria-pressed="false"]').first())).not.toBe('rgb(255, 213, 74)');
});

test('Fade Out stops the pad without touching the key', async ({ page }) => {
  await page.goto('/');
  const fade = page.getByRole('button', { name: 'Fade Out' });
  await expect(fade).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('button', { name: 'G', exact: true }).click();
  await expect(fade).toHaveAttribute('aria-disabled', 'false');
  await fade.click();
  await expect(page.locator('#status')).toHaveText('Stopped. Key G.');
  await expect(lit(page)).toHaveCount(0);
  await expect(fade).toHaveAttribute('aria-disabled', 'true');
  // Tapping the same key starts it again.
  await page.getByRole('button', { name: 'G', exact: true }).click();
  await expect(page.locator('#status')).toHaveText('Playing. Key G.');
});

test('presets: an empty one stores the sound, changes are saved into it, recall restores it', async ({ page }) => {
  await page.goto('/');
  const p1 = page.getByRole('button', { name: /^Preset 1/ });
  const p2 = page.getByRole('button', { name: /^Preset 2/ });
  const vol = page.getByRole('slider', { name: 'Volume' });
  await expect(p1).toContainText('Empty');
  await expect(page.locator('.preset[aria-pressed="true"]')).toHaveCount(0);

  // Preset 1: key E, volume 0.3. Changes made while it is active are saved.
  await p1.click();
  await expect(p1).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'E', exact: true }).click();
  await vol.fill('0.3');
  await page.getByRole('slider', { name: 'Tone' }).fill('0.5');
  await expect(p1).toContainText('E');

  // Preset 2: key A, volume 0.9.
  await p2.click();
  await page.getByRole('button', { name: 'A', exact: true }).click();
  await vol.fill('0.9');
  await expect(p2).toHaveAttribute('aria-pressed', 'true');
  await expect(p1).toHaveAttribute('aria-pressed', 'false');

  // Back to Preset 1 while playing: the key and sliders return.
  await p1.click();
  await expect(vol).toHaveValue('0.3');
  await expect(page.getByRole('slider', { name: 'Tone' })).toHaveValue('0.5');
  await expect(page.getByRole('button', { name: 'E', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toHaveText('Playing. Key E. Preset 1.');

  // Presets survive a reload, and recalling one from stopped starts the pad.
  await page.reload();
  await expect(p1).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#status')).toHaveText('Stopped. Key E. Preset 1.'); // never auto-played
  await p2.click();
  await expect(vol).toHaveValue('0.9');
  await expect(page.locator('#status')).toHaveText('Playing. Key A. Preset 2.');
  await expect(page.getByRole('button', { name: 'A', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('hopping between keys quickly while playing throws no errors', async ({ page }) => {
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto('/');
  const keys = page.locator('#keys button');
  await keys.nth(0).click();
  // Never the same key twice in a row (that would stop the pad).
  for (let i = 1; i < 40; i++) await keys.nth((i * 5) % 12).click({ delay: 0 });
  await page.waitForTimeout(500);
  await expect(page.locator('#status')).toHaveText(/^Playing\./);
  expect(problems).toEqual([]);
});

test('key and slider positions are remembered', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'A', exact: true }).click();
  for (const [name, value] of [['Volume', '0.25'], ['Tone', '0.9'], ['Motion', '0.1']]) {
    await page.getByRole('slider', { name }).fill(value);
  }
  await page.reload();
  // Remembered, but never auto-played, so nothing is lit until a tap.
  await expect(page.locator('#status')).toHaveText('Stopped. Key A.');
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveValue('0.25');
  await expect(page.getByRole('slider', { name: 'Tone' })).toHaveValue('0.9');
  await expect(page.getByRole('slider', { name: 'Motion' })).toHaveValue('0.1');
});

test('bad saved settings fall back to defaults', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ambient-pads:settings', '{"key":99,"volume":"loud","tone":-4}'));
  await page.goto('/');
  await expect(page.locator('#status')).toHaveText('Stopped. Key B.'); // clamped to 11
  await expect(page.getByRole('slider', { name: 'Volume' })).toHaveValue('0.8');
  await expect(page.getByRole('slider', { name: 'Tone' })).toHaveValue('0');
});

test('works with a keyboard alone', async ({ page }) => {
  await trackAudioContexts(page);
  await page.goto('/');
  // Sliders come first, then presets and Fade Out, then the keys in musical order.
  await page.getByRole('slider', { name: 'Volume' }).focus();
  const before = Number(await page.getByRole('slider', { name: 'Volume' }).inputValue());
  await page.keyboard.press('ArrowLeft');
  expect(Number(await page.getByRole('slider', { name: 'Volume' }).inputValue())).toBeLessThan(before);
  const outline = await page.getByRole('slider', { name: 'Volume' }).evaluate((n) => getComputedStyle(n).outlineStyle);
  expect(outline).not.toBe('none');

  await page.getByRole('button', { name: 'C sharp or D flat' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'C sharp or D flat' })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.__contexts.length)).toBe(1);
  await page.keyboard.press('Space'); // the lit key again: stops
  await expect(page.locator('#status')).toHaveText('Stopped. Key C♯ or D♭.');
  // Tab moves through the keys in order C, C#, D...
  await page.getByRole('button', { name: 'C', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'C sharp or D flat' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'D', exact: true })).toBeFocused();
});

test('screen reader basics: names, values, live status', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1, name: 'Ambient Pads' })).toHaveCount(1);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByRole('group', { name: 'Key' })).toBeVisible();
  for (const name of ['Volume', 'Tone', 'Motion']) {
    const slider = page.getByRole('slider', { name });
    await expect(slider).toHaveAttribute('aria-valuetext', /^\d+%$/);
  }
  await expect(page.locator('#status')).toHaveAttribute('aria-live', 'polite');
});

const VIEWPORTS = [
  ['phone portrait', 390, 844],
  ['phone portrait narrow', 360, 740],
  ['phone landscape small', 568, 320],
  ['phone landscape', 844, 390],
  ['tablet portrait', 768, 1024],
  ['desktop', 1280, 720],
];
for (const [name, width, height] of VIEWPORTS) {
  test(`one screen, no scrolling, 48px targets: ${name} ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const m = await page.evaluate(() => {
      const de = document.documentElement;
      const boxes = [...document.querySelectorAll('button, input[type=range]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { id: el.id || el.textContent.trim(), black: el.classList.contains('black'), piano: !!el.closest('.piano'), x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
      });
      return { sw: de.scrollWidth, sh: de.scrollHeight, bsw: document.body.scrollWidth, bsh: document.body.scrollHeight, iw: innerWidth, ih: innerHeight, boxes };
    });
    expect(m.sh).toBeLessThanOrEqual(m.ih);
    expect(m.sw).toBeLessThanOrEqual(m.iw);
    expect(m.bsh).toBeLessThanOrEqual(m.ih);
    expect(m.boxes).toHaveLength(19); // 12 keys + 3 presets + Fade Out + 3 sliders
    for (const b of m.boxes) {
      expect(b.w, `${b.id} width`).toBeGreaterThanOrEqual(48);
      expect(b.h, `${b.id} height`).toBeGreaterThanOrEqual(48);
      expect(b.x, `${b.id} inside left`).toBeGreaterThanOrEqual(0);
      expect(b.y, `${b.id} inside top`).toBeGreaterThanOrEqual(0);
      expect(b.right, `${b.id} inside right`).toBeLessThanOrEqual(m.iw + 0.5);
      expect(b.bottom, `${b.id} inside bottom`).toBeLessThanOrEqual(m.ih + 0.5);
    }
    // Nothing overlaps another control.
    for (let i = 0; i < m.boxes.length; i++) {
      for (let j = i + 1; j < m.boxes.length; j++) {
        const a = m.boxes[i], b = m.boxes[j];
        if (a.black !== b.black && a.piano && b.piano) continue; // black keys sit on the white ones
        const overlap = a.x < b.right - 1 && b.x < a.right - 1 && a.y < b.bottom - 1 && b.y < a.bottom - 1;
        expect(overlap, `${a.id} overlaps ${b.id}`).toBe(false);
      }
    }
  });
}

test('high contrast: text colours meet WCAG AA against their background', async ({ page }) => {
  await page.goto('/');
  const ratios = await page.evaluate(() => {
    const parse = (c) => c.match(/[\d.]+/g).slice(0, 3).map(Number);
    const lum = ([r, g, b]) => {
      const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const solidBg = (el) => { for (let n = el; n; n = n.parentElement) { const c = getComputedStyle(n).backgroundColor; if (!c.endsWith(', 0)') && c !== 'transparent') return parse(c); } return [0, 0, 0]; };
    for (const sel of ['[data-key="0"]', '[data-key="3"]', '[data-preset="0"]']) document.querySelector(sel).click();
    const pairs = [...document.querySelectorAll('.piano button, .panel button, .slider .name, .slider output, .slider .end, .preset small')];
    return pairs.map((el) => ({ el: el.className || el.tagName, ratio: ratio(parse(getComputedStyle(el).color), solidBg(el)) }));
  });
  for (const r of ratios) expect(r.ratio, r.el).toBeGreaterThanOrEqual(4.5);
});

test('no external requests: everything comes from the site itself', async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const requested = [];
  page.on('request', (req) => requested.push(req.url()));
  await page.goto('/');
  await page.getByRole('button', { name: 'D', exact: true }).click();
  await page.waitForTimeout(1500);
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(requested.length).toBeGreaterThan(3);
  const foreign = requested.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'));
  expect(foreign).toEqual([]);
});

test('no console errors on load', async ({ page }) => {
  const problems = [];
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
  page.on('pageerror', (e) => problems.push(String(e)));
  await page.goto('/');
  await page.waitForTimeout(500);
  expect(problems).toEqual([]);
});

test('source has no external URLs or inline script and style', async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  for (const file of walk('site').filter((f) => /\.(html|css|js|webmanifest|svg)$/.test(f))) {
    const text = readFileSync(file, 'utf8');
    const urls = text.match(/https?:\/\/[^\s"')<>]+/g) ?? [];
    // The SVG namespace is an identifier, not a request.
    expect(urls.filter((u) => u !== 'http://www.w3.org/2000/svg'), file).toEqual([]);
    // No root-absolute URLs: they would break in a subfolder.
    expect(text, file).not.toMatch(/(?:src|href)=["']\/[^/]/);
  }
  const html = readFileSync('site/index.html', 'utf8');
  expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/);
  expect(html).not.toMatch(/<style|\sstyle=/);
});
