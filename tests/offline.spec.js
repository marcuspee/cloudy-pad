import { test, expect } from '@playwright/test';

// The same checks at the domain root and in a subfolder. The subfolder is
// provided by tests/server.mjs only, so it is skipped when PAD_URL points at
// another server such as the Docker container (which serves the root).
const bases = process.env.PAD_URL ? ['/'] : ['/', '/ambient-pads/'];
for (const base of bases) {
  test.describe(`served at ${base}`, () => {
    test('loads without a single failed request', async ({ page }) => {
      const bad = [];
      page.on('response', (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.url()}`));
      page.on('requestfailed', (r) => bad.push(`failed ${r.url()}`));
      await page.goto(base);
      await expect(page.getByRole('heading', { name: 'Ambient Pads' })).toBeVisible();
      await page.evaluate(() => navigator.serviceWorker.ready);
      expect(bad).toEqual([]);
    });

    test('service worker scope matches the folder, manifest and icons resolve', async ({ page, baseURL }) => {
      await page.goto(base);
      const reg = await page.evaluate(async () => {
        const r = await navigator.serviceWorker.ready;
        return r.scope;
      });
      expect(reg).toBe(new URL(base, baseURL).href);
      const manifestHref = await page.locator('link[rel=manifest]').evaluate((l) => l.href);
      expect(manifestHref).toBe(new URL('manifest.webmanifest', reg).href);
      const manifest = await (await page.request.get(manifestHref)).json();
      expect(manifest.start_url).toBe('./');
      expect(manifest.scope).toBe('./');
      for (const icon of manifest.icons) {
        const res = await page.request.get(new URL(icon.src, manifestHref).href);
        expect(res.status(), icon.src).toBe(200);
      }
      // Every URL in the page is relative.
      const attrs = await page.evaluate(() =>
        [...document.querySelectorAll('[src],[href]')].map((e) => e.getAttribute('src') ?? e.getAttribute('href')));
      for (const a of attrs) expect(a.startsWith('/') || /^[a-z]+:/i.test(a), a).toBe(false);
    });

    test('works offline after the first visit, including audio', async ({ page, context }) => {
      await page.goto(base);
      await page.evaluate(() => navigator.serviceWorker.ready);
      // Wait until the worker controls the page and the precache is complete.
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      const cached = await page.evaluate(async () => (await (await caches.open('ambient-pads-v1')).keys()).length);
      expect(cached).toBeGreaterThanOrEqual(11);

      await context.setOffline(true);
      await page.reload();
      await expect(page.getByRole('heading', { name: 'Ambient Pads' })).toBeVisible();
      await page.getByRole('button', { name: 'E', exact: true }).click();
      await page.getByRole('button', { name: 'Play' }).click();
      await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible();
      await expect(page.locator('#status')).toHaveText('Playing. Key E.');
      // The engine module loaded from the cache and the style applied.
      const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(bg).toBe('rgb(11, 13, 18)');
    });
  });
}
