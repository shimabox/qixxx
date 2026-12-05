// The Wisp drawn as a ribbon of light (src/render/renderer.ts's drawWisp(),
// shapes from src/render/wispShape.ts), read from the canvas's own pixels:
//
// - one Wisp at x1 and ten at x3 (the busiest field): every head has its
//   white dot, and every ribbon's body, away from its head, its core in the
//   speed's color (purple at x1; the whitish pink at x3, not white) and its
//   outer light in the core's color with the core's purple blur;
// - the Wisp surge's levels 1 and 2 on the core's surge run
//   (src/core/surgeRunFixture.ts): every ribbon's core still in the speed's
//   color, and its outer light in the level's color, none of the other
//   level's or the speed's;
// - while the run is paused (the board stands still but is drawn every
//   frame): the lightning and the head's dot keep moving with full motion,
//   and hold still with reduced motion;
// - on the live Title screen's still board (no Title demo), before the run
//   starts and again after a GAME OVER, no Wisp at all: no ribbon in the
//   renderer's curves, no head color, and none of its colors around its
//   starting cell. The first frame of play draws every one.
//
// The body is read along the curve the renderer drew each ribbon on, and
// the head's dot ahead of that curve's head, away from the body's white
// lightning (tests/e2e/support/wispRibbonPixels.ts). On a faked, paused page clock
// (tests/e2e/support/fakeClock.ts), so every wait is game time. Each test
// also saves the canvas as a PNG under its test-results folder, to look at
// the ribbon by eye.
import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { advanceUntil, loseAllLivesToIgniter } from './support/fakeClock';
import { installFakeAudio } from './support/fakeAudio';
import { expectHeadDot, expectRibbonBody, readHeadDots, readRibbons } from './support/wispRibbonPixels';
import {
  COLOR_WISP_HEAD,
  COLOR_WISP_HEAD_SURGE_1,
  COLOR_WISP_HEAD_SURGE_2,
  COLOR_WISP_TIP,
  COLOR_WISP_TRAIL_FAST,
  GRID_WIDTH,
  RENDER_SCALE,
} from '../../src/config';
import { playSurgeRun, SURGE_RUN_SEED } from '../../src/core/surgeRunFixture';
import { wispTrailColor } from '../../src/render/wispShape';

interface Point {
  x: number;
  y: number;
}

interface Hook {
  session: {
    getStatus: () => string;
    getStage: () => number;
    applyDebugOverrides: (o: { wispCount?: number; wispSpeedMultiplier?: number }) => void;
    update: (input: { dx: number; dy: number; drawHeld: boolean; slow?: boolean; confirm: boolean }) => void;
    getLives: () => number;
    getGame: () => {
      getWispSurgeLevel: () => number;
      getWisps: () => Array<{ getSpeedMultiplier: () => number; getPosition: () => Point }>;
    };
  };
  getWispSurgeDraw: () => { headColors: string[] };
  getWispRibbons: () => Array<Array<{ x: number; y: number }>>;
  isPaused: () => boolean;
}

interface View {
  status: string;
  stage: number;
  lives: number;
  level: number;
  speeds: number[];
  heads: Point[];
  headColors: string[];
}

const APP_URL = 'http://localhost:4173/';
const CLOCK_START = new Date('2026-01-01T00:00:00Z');
const FRAME_MS = 16;
const CANVAS_W = GRID_WIDTH * RENDER_SCALE;
// Around each head: within 3 cells of its cell's center.
const HEAD_REACH = 3 * RENDER_SCALE;

async function open(page: Page, url: string): Promise<void> {
  await installFakeAudio(page);
  await page.addInitScript(() => localStorage.setItem('zintori.muted', 'false'));
  await page.clock.install({ time: CLOCK_START });
  await page.goto(url);
  await page.clock.pauseAt(new Date(CLOCK_START.getTime() + 60_000));
  await page.clock.runFor(100);
}

const view = (page: Page): Promise<View> =>
  page.evaluate(() => {
    const g = (window as unknown as { __game__: Hook }).__game__;
    const game = g.session.getGame();
    return {
      status: g.session.getStatus(),
      stage: g.session.getStage(),
      lives: g.session.getLives(),
      level: game.getWispSurgeLevel(),
      speeds: game.getWisps().map((w) => w.getSpeedMultiplier()),
      heads: game.getWisps().map((w) => w.getPosition()),
      headColors: g.getWispSurgeDraw().headColors,
    };
  });

async function start(page: Page): Promise<void> {
  await page.keyboard.press('Space');
  await advanceUntil(page, async () => (await view(page)).status === 'playing', 2_000, FRAME_MS);
}

const headCenters = (heads: Point[]): Point[] => heads.map((h) => ({ x: (h.x + 0.5) * RENDER_SCALE, y: (h.y + 0.5) * RENDER_SCALE }));

/** Every Wisp's head dot, read ahead of its ribbon: one reading a Wisp. */
async function expectHeadDots(page: Page, heads: Point[], label: string): Promise<void> {
  const dots = await readHeadDots(page);
  expect(dots, label).toHaveLength(heads.length);
  for (const [i, white] of dots.entries()) expectHeadDot(white, `${label}, Wisp ${i}`);
}

/** The canvas's pixels within HEAD_REACH of every head, as one string, to compare frames. */
const headRegions = (page: Page, heads: Point[]): Promise<string> =>
  page.evaluate(
    ({ points, reach, canvasW }) => {
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const scale = canvas.width / canvasW;
      const r = Math.max(1, Math.round(reach * scale));
      return points.map((p) => Array.from(ctx.getImageData(Math.round(p.x * scale) - r, Math.round(p.y * scale) - r, r * 2 + 1, r * 2 + 1).data).join(',')).join('|');
    },
    { points: headCenters(heads), reach: HEAD_REACH, canvasW: CANVAS_W }
  );

async function saveCanvas(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await page.locator('#game-canvas').screenshot({ path: testInfo.outputPath(`${name}.png`) });
}

test.describe('the Wisp ribbon', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('one Wisp at x1: the white dot at its head, and its body\'s core and outer light in COLOR_WISP_HEAD', async ({ page }, testInfo) => {
    await open(page, `${APP_URL}?seed=1`);
    await start(page);
    await page.clock.runFor(1_500);
    const v = await view(page);
    expect(v.status).toBe('playing');
    expect(v.speeds).toEqual([1]);
    const bodies = await readRibbons(page, {
      core: COLOR_WISP_HEAD,
      light: [COLOR_WISP_HEAD, COLOR_WISP_HEAD],
      notLights: [[COLOR_WISP_HEAD_SURGE_2, COLOR_WISP_HEAD_SURGE_2]],
    });
    expect(bodies).toHaveLength(1);
    expectRibbonBody(bodies[0], 'x1');
    await saveCanvas(page, testInfo, 'one-wisp-x1');
    await expectHeadDots(page, v.heads, 'x1');
  });

  test('ten Wisps at x3: every head has its white dot, and every body its core in the fast color, not white, and its outer light in it', async ({ page }, testInfo) => {
    await open(page, `${APP_URL}?debug&seed=1`);
    await start(page);
    await page.evaluate(() => (window as unknown as { __game__: Hook }).__game__.session.applyDebugOverrides({ wispCount: 10, wispSpeedMultiplier: 3 }));
    await page.clock.runFor(1_000);
    const v = await view(page);
    expect(v.status).toBe('playing');
    expect(v.speeds).toEqual(Array(10).fill(3));
    // The outer light: the glow in the fast color under the core's purple
    // blur — not the blur alone, nor a level's color.
    const bodies = await readRibbons(page, {
      core: COLOR_WISP_TRAIL_FAST,
      light: [COLOR_WISP_TRAIL_FAST, COLOR_WISP_HEAD],
      notLights: [
        [COLOR_WISP_HEAD, COLOR_WISP_HEAD],
        [COLOR_WISP_HEAD_SURGE_1, COLOR_WISP_HEAD_SURGE_1],
      ],
    });
    expect(bodies).toHaveLength(10);
    for (const [i, body] of bodies.entries()) expectRibbonBody(body, `Wisp ${i}`);
    await saveCanvas(page, testInfo, 'ten-wisps-x3');
    await expectHeadDots(page, v.heads, 'x3');
  });

  test('on the surge run, levels 1 and 2 turn every ribbon\'s outer light the level\'s color, its core keeping the speed\'s', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const samples = playSurgeRun().samples;
    await open(page, `${APP_URL}?seed=${SURGE_RUN_SEED}`);
    await page.evaluate((samples) => {
      const s = (window as unknown as { __game__: Hook }).__game__.session;
      const update = s.update.bind(s);
      let next = 0;
      s.update = (input) => {
        if (s.getStatus() === 'stageclear') return update({ dx: 0, dy: 0, drawHeld: false, slow: false, confirm: true });
        if (s.getStatus() !== 'playing' || next >= samples.length) return update(input);
        const q = samples[next++];
        return update({ dx: q.dx, dy: q.dy, drawHeld: q.drawHeld, slow: q.slow, confirm: false });
      };
    }, samples);
    await start(page);
    for (const [level, color, other] of [
      [1, COLOR_WISP_HEAD_SURGE_1, COLOR_WISP_HEAD_SURGE_2],
      [2, COLOR_WISP_HEAD_SURGE_2, COLOR_WISP_HEAD_SURGE_1],
    ] as const) {
      await advanceUntil(
        page,
        async () => {
          const v = await view(page);
          if (v.lives !== 3 || (v.status !== 'playing' && v.status !== 'stageclear')) throw new Error(`the surge run went off its course: ${JSON.stringify(v)}`);
          return v.level >= level;
        },
        110_000,
        FRAME_MS
      );
      // A moment on, past the surge cue's own ring.
      await page.clock.runFor(FRAME_MS * 40);
      const v = await view(page);
      expect(v.stage).toBe(6);
      expect(v.level).toBe(level);
      expect(v.headColors).toEqual(v.heads.map(() => color));
      const core = wispTrailColor(v.speeds[0]);
      expect(v.speeds.map(wispTrailColor)).toEqual(v.speeds.map(() => core));
      const bodies = await readRibbons(page, {
        core,
        light: [color, color],
        notLights: [
          [other, other],
          [core, core],
        ],
      });
      expect(bodies).toHaveLength(v.heads.length);
      for (const [i, body] of bodies.entries()) expectRibbonBody(body, `level ${level}, Wisp ${i}`);
      await saveCanvas(page, testInfo, `surge-level-${level}`);
      await expectHeadDots(page, v.heads, `level ${level}`);
    }
  });

  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test.describe(reducedMotion === 'reduce' ? 'with reduced motion' : 'with full motion', () => {
      test.use({ reducedMotion });

      test(`while paused, the ribbon around the heads ${reducedMotion === 'reduce' ? 'holds still' : 'keeps moving'}`, async ({ page }, testInfo) => {
        await open(page, `${APP_URL}?debug&seed=1`);
        await start(page);
        await page.evaluate(() => (window as unknown as { __game__: Hook }).__game__.session.applyDebugOverrides({ wispCount: 3 }));
        await page.clock.runFor(1_000);
        await page.keyboard.press('KeyP');
        await advanceUntil(page, () => page.evaluate(() => (window as unknown as { __game__: Hook }).__game__.isPaused()), 1_000, FRAME_MS);
        // Long enough for a tail still easing toward its trail's length (a
        // fifth of the way each frame) to settle well under a pixel's rounding.
        await page.clock.runFor(FRAME_MS * 150);
        const v = await view(page);
        expect(v.status).toBe('playing');
        const frames: string[] = [];
        for (let i = 0; i < 12; i++) {
          frames.push(await headRegions(page, v.heads));
          await page.clock.runFor(FRAME_MS);
        }
        // The board stands still while paused.
        expect((await view(page)).heads).toEqual(v.heads);
        const distinct = new Set(frames).size;        if (reducedMotion === 'reduce') expect(distinct).toBe(1);
        else expect(distinct).toBeGreaterThan(1);
        await saveCanvas(page, testInfo, `paused-${reducedMotion}`);
      });
    });
  }
});

/** What the last frame drew of the Wisps: how many ribbon curves, and their heads' colors. */
const drawn = (page: Page): Promise<{ ribbons: number; headColors: string[] }> =>
  page.evaluate(() => {
    const g = (window as unknown as { __game__: Hook }).__game__;
    return { ribbons: g.getWispRibbons().length, headColors: g.getWispSurgeDraw().headColors };
  });

// A pixel is in a Wisp's color within this RGB distance of it. The Title
// screen's still board around a Wisp holds only the background and the grid
// (each over 250 from the Wisp's purple and from white).
const WISP_COLOR_NEAR = 40;

/**
 * Of the canvas's pixels within HEAD_REACH of each head's cell, how many lie
 * within WISP_COLOR_NEAR of any of `colors`.
 */
const pixelsInColors = (page: Page, heads: Point[], colors: string[]): Promise<number> =>
  page.evaluate(
    ({ points, reach, canvasW, colors, near }) => {
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const scale = canvas.width / canvasW;
      const r = Math.max(1, Math.round(reach * scale));
      const wants = colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
      let count = 0;
      for (const p of points) {
        const data = ctx.getImageData(Math.round(p.x * scale) - r, Math.round(p.y * scale) - r, r * 2 + 1, r * 2 + 1).data;
        for (let i = 0; i < data.length; i += 4) {
          if (wants.some((w) => Math.hypot(data[i] - w[0], data[i + 1] - w[1], data[i + 2] - w[2]) <= near)) count++;
        }
      }
      return count;
    },
    { points: headCenters(heads), reach: HEAD_REACH, canvasW: CANVAS_W, colors, near: WISP_COLOR_NEAR }
  );

// The live Title screen's still board (no Title demo, here a `?seed=` page,
// which has none) draws no Wisp: no ribbon, no head color, and around each
// Wisp's starting cell none of its speed's color or the head dot's white.
// The run started from it draws every Wisp from its very first frame, and
// so does GAME OVER; back on Title after it, none again.
test.describe('the Wisp on the Title screen', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('is not drawn on the still board; the first frame of play draws every Wisp', async ({ page }, testInfo) => {
    await open(page, `${APP_URL}?seed=1`);
    await page.clock.runFor(FRAME_MS * 2);
    const title = await view(page);
    expect(title.status).toBe('title');
    expect(title.heads.length).toBeGreaterThan(0);
    expect(await drawn(page)).toEqual({ ribbons: 0, headColors: [] });
    const colors = [wispTrailColor(title.speeds[0]), COLOR_WISP_TIP];
    expect(await pixelsInColors(page, title.heads, colors)).toBe(0);
    await saveCanvas(page, testInfo, 'title');

    await page.keyboard.press('Space');
    // Half a frame at a time: the first look at 'playing' is the frame that
    // played the run's first tick.
    await advanceUntil(page, async () => (await view(page)).status === 'playing', 2_000, FRAME_MS / 2);
    const first = await view(page);
    const count = first.heads.length;
    expect(await drawn(page)).toEqual({ ribbons: count, headColors: first.heads.map(() => COLOR_WISP_HEAD) });
    expect(await pixelsInColors(page, first.heads, colors)).toBeGreaterThan(0);
    await saveCanvas(page, testInfo, 'first-frame');
  });

  test('is drawn on GAME OVER and not again on the Title screen after it', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await open(page, `${APP_URL}?seed=1`);
    await start(page);
    await loseAllLivesToIgniter(page);
    await advanceUntil(page, () => page.locator('#gameover-back-button').isVisible(), 5_000);
    await page.clock.runFor(1_000);
    const over = await view(page);
    expect(over.status).toBe('gameover');
    expect((await drawn(page)).ribbons).toBe(over.heads.length);

    await page.locator('#gameover-back-button').click();
    await advanceUntil(page, async () => (await view(page)).status === 'title', 2_000, FRAME_MS);
    await page.clock.runFor(FRAME_MS * 2);
    const title = await view(page);
    expect(title.status).toBe('title');
    expect(title.heads.length).toBeGreaterThan(0);
    expect(await drawn(page)).toEqual({ ribbons: 0, headColors: [] });
    expect(await pixelsInColors(page, title.heads, [wispTrailColor(title.speeds[0]), COLOR_WISP_TIP])).toBe(0);
    await saveCanvas(page, testInfo, 'title-after-gameover');
  });
});
