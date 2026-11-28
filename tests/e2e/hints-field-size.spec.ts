// The field keeps its size and place with the hints and HOW TO PLAY: on
// Title (with the HOW TO PLAY button) it is the largest 4:3 box that fits
// below the HUD row, centered (tests/e2e/support/fieldLayout.ts); in play
// (with the first hint on) it is exactly where it was on Title; and the
// Japanese page has the same box as the English one.
import { test, expect, type Browser } from '@playwright/test';
import { expectFieldFitsGameRoot } from './support/fieldLayout';

const APP_URL = 'http://localhost:4173/';
const CLOCK_START = new Date('2026-01-01T00:00:00Z');

interface Shape {
  viewport: { width: number; height: number };
  hasTouch: boolean;
}

/** Opens Title in a new context and returns the field's box there, checked against the space it has. */
async function titleField(browser: Browser, c: Shape, locale: string) {
  const context = await browser.newContext({ locale, viewport: c.viewport, hasTouch: c.hasTouch });
  const page = await context.newPage();
  await page.clock.install({ time: CLOCK_START });
  await page.goto(APP_URL);
  await page.clock.pauseAt(new Date(CLOCK_START.getTime() + 60_000));
  await page.clock.runFor(100);
  await expect(page.locator('#how-to-play-button')).toBeVisible();
  const field = await expectFieldFitsGameRoot(page, { position: true });
  return { context, page, field };
}

for (const c of [
  { viewport: { width: 1280, height: 800 }, hasTouch: false },
  { viewport: { width: 390, height: 844 }, hasTouch: true },
  { viewport: { width: 844, height: 390 }, hasTouch: true },
  { viewport: { width: 667, height: 375 }, hasTouch: true },
]) {
  for (const locale of ['en-US', 'ja-JP']) {
    test(`the field at ${c.viewport.width}x${c.viewport.height} (${locale}) keeps its size on Title and in play`, async ({ browser }) => {
      const { context, page, field: onTitle } = await titleField(browser, c, locale);
      const field = () =>
        page.evaluate(() => {
          const r = document.getElementById('game-canvas')!.getBoundingClientRect();
          return { width: r.width, height: r.height, left: r.left, top: r.top };
        });
      if (locale !== 'en-US') {
        // The same box as on the English Title screen, on the same machine.
        const en = await titleField(browser, c, 'en-US');
        expect(onTitle).toEqual(en.field);
        await en.context.close();
      }
      await page.keyboard.press('Enter');
      await page.clock.runFor(200);
      await expect(page.locator('#hint-bar')).toBeVisible();
      expect(await field()).toEqual(onTitle);
      await context.close();
    });
  }
}
