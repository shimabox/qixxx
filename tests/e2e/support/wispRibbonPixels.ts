// The Wisp ribbon's body, read off the canvas's own pixels along the curve
// the renderer drew it on (window.__game__.getWispRibbons(), logical canvas
// px), away from its head: the head's dot, its blur and its ring are left
// out, so the colors read are the ribbon's alone.
//
// Two parts of the body are read apart (src/render/wispShape.ts's
// wispColors() gives each one's colors):
//
// - the core: within RIBBON_CORE_IN_CELLS of the curve, inside the core's
//   stroke (WISP_CORE_WIDTH_CELLS wide), in the speed's color. The white
//   lightning runs in there too, so only a share of these pixels show the
//   core's color. A pixel is in a color within RIBBON_CORE_NEAR of it (RGB
//   distance): the color itself, not its direction from the background, so
//   white (#ffffff) and the whitish pink COLOR_WISP_TRAIL_FAST (#ffd6f5), 42
//   apart, are told apart.
// - the outer light: RIBBON_OUTER_FROM_CELLS to RIBBON_OUTER_TO_CELLS off the
//   curve, past the core's edge and so clear of the lightning (at most
//   WISP_BOLT_AMPLITUDE_CELLS off the curve, plus half its width): the outer
//   glow, with the core's blur over it (three wider, fainter strokes of the
//   curve, the widest reaching past the glow), both laid thinly over the
//   background. On level 0 the glow takes the core's color and the blur
//   COLOR_WISP_HEAD; on levels 1 and 2 both take the level's color. A pixel
//   shows a [glow, blur] pair when its difference from the background is
//   a * (glow - background) + b * (blur - background) for some a, b >= 0 (the
//   two laid over the background at any opacities), give or take
//   RIBBON_LIGHT_MAX_RESIDUAL of its length, and is at least
//   RIBBON_LIGHT_MIN_STRENGTH as strong as the glow's own difference.
//
// The head's white dot is read apart (readHeadDots()): the white pixels
// within HEAD_DOT_REACH_CELLS of the curve's head, on the half of that disk
// ahead of the head — away from where the ribbon runs — so the white
// lightning in the body cannot stand in for the dot, and a dot drawn off the
// head, down the ribbon, is not found. Pixels near the ribbon's own body
// further along (folded back past the head after a bounce) or near another
// Wisp are left out. The dot flickers in size, so the most read on any of
// HEAD_DOT_FRAMES frames in a row counts.
import { expect, type Page } from '@playwright/test';
import { COLOR_BACKGROUND, GRID_WIDTH, RENDER_SCALE } from '../../../src/config';

/** What a Wisp's ribbon body should look like. */
export interface RibbonLook {
  /** The core's color: the speed's (wispTrailColor()). */
  core: string;
  /** The outer light's [glow, blur] colors. */
  light: [string, string];
  /** [glow, blur] pairs the outer light must not show. */
  notLights: Array<[string, string]>;
}

/** A band around a circle (logical canvas px) left out of the reading: a ring drawn over the ribbon. */
export interface RibbonExclusion {
  x: number;
  y: number;
  radius: number;
  halfWidth: number;
}

export interface RibbonPixels {
  /** Core pixels read, those in the core's color, and the white ones (within RIBBON_CORE_NEAR of #ffffff). */
  core: { pixels: number; inColor: number; white: number };
  /** Outer-light pixels read, those showing `light`, and those showing each of `notLights`. */
  outer: { pixels: number; inLight: number; stray: number[] };
}

const CANVAS_W = GRID_WIDTH * RENDER_SCALE;
// The head's dot (at most WISP_FLASH_RADIUS_CELLS, 0.95) with its blur's
// widest circle (the radius plus WISP_FLASH_BLUR_CELLS, 2.2: 3.15 cells) and
// its ring (up to WISP_RING_TO_RADIUS_CELLS, 2.2) all lie within this many
// cells of the head.
const RIBBON_HEAD_CLEAR_CELLS = 4.5;
// Another Wisp's ribbon, glow and blur included, lies within this many cells
// of its curve (the core's blur's widest stroke reaches half the core's
// width plus the blur, 1.6 cells surged: 2.4 cells); pixels that near
// another Wisp are not read.
const RIBBON_OTHER_CLEAR_CELLS = 3.5;
// Inside the core's edge (WISP_CORE_WIDTH_CELLS / 2 = 0.8).
const RIBBON_CORE_IN_CELLS = 0.55;
// Past the core's edge and its antialiasing, out to the outer glow's edge
// (WISP_GLOW_WIDTH_CELLS / 2 = 1.3; 1.5 surged).
const RIBBON_OUTER_FROM_CELLS = 1.0;
const RIBBON_OUTER_TO_CELLS = 1.3;
const RIBBON_CORE_NEAR = 24;
const RIBBON_LIGHT_MAX_RESIDUAL = 0.05;
const RIBBON_LIGHT_MIN_STRENGTH = 0.2;
// Measured at device pixel ratio 1 on every frame the specs read the body
// on (tests/e2e/wisp-ribbon.spec.ts, tests/e2e/wisp-surge.spec.ts): at least
// 49 core and 39 outer pixels a Wisp; of the core, 0.42 at the least in its
// color, always more than are white (2.2 times as many at the least); of the
// outer light, 0.83 at the least showing its pair, and none any other pair
// asked about. Drawn wrong — the core white, no ribbon, the outer light in
// the wrong level's colors or in the blur's alone — the core's share in its
// color, or the outer light's showing its pair, falls to 0, or a pair asked
// about shows on 0.98 at the least. Each minimum share sits about halfway
// down from what is drawn right, leaving room for the ribbon's shape and the
// board under it; the stray share's maximum just above none.
const RIBBON_MIN_CORE_PIXELS = 20;
const RIBBON_MIN_OUTER_PIXELS = 15;
const RIBBON_CORE_MIN_SHARE = 0.25;
const RIBBON_LIGHT_MIN_SHARE = 0.5;
const RIBBON_STRAY_MAX_SHARE = 0.05;
// The dot is at least WISP_TIP_RADIUS_MIN_CELLS (0.45) across its radius,
// and at most WISP_FLASH_RADIUS_CELLS (0.95) flashing; the lightning's head
// point sits on the curve's head, its round cap reaching half its width
// (0.16 cells) ahead of it, and no further.
const HEAD_DOT_REACH_CELLS = 1.0;
// The ribbon's direction at its head is taken from the first curve point at
// least this far from it.
const HEAD_DOT_DIRECTION_MIN_CELLS = 0.25;
// Pixels nearer than HEAD_DOT_OWN_CLEAR_CELLS (the core's half width, 0.8,
// plus the lightning's reach off the curve, 0.5) to the ribbon's own curve
// HEAD_DOT_OWN_FROM_CELLS or further along it from the head are not read:
// right behind the head the curve is the body the half-disk already faces
// away from; further along, it is a turn or a fold lying ahead.
const HEAD_DOT_OWN_FROM_CELLS = 1.5;
const HEAD_DOT_OWN_CLEAR_CELLS = 1.3;
// White: every RGB channel at least this.
const HEAD_DOT_WHITE_MIN = 235;
// Measured at device pixel ratio 1 over the HEAD_DOT_FRAMES frames each
// spec reads the heads on: the most white pixels ahead of a head on any of
// them is 12 at the least with the dot drawn, and 2 at the most with the dot
// left out (the lightning's end on the head) or drawn down the ribbon, its
// blur and the lightning kept. About half of the least.
const HEAD_DOT_MIN_PIXELS = 5;
const HEAD_DOT_FRAMES = 12;
const HEAD_DOT_FRAME_MS = 16;

/**
 * For every Wisp the last frame drew, in order, its body's pixels against
 * `look`. Pixels within `exclude`'s bands are not read.
 */
export const readRibbons = (page: Page, look: RibbonLook, exclude: RibbonExclusion[] = []): Promise<RibbonPixels[]> =>
  page.evaluate(
    (o) => {
      const g = (window as unknown as { __game__: { getWispRibbons: () => Array<Array<{ x: number; y: number }>> } }).__game__;
      const ribbons = g.getWispRibbons();
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const scale = canvas.width / o.canvasW;
      const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
      const bg = rgb(o.background);
      const core = rgb(o.look.core);
      const white = rgb('#ffffff');
      const pair = (p: string[]) => p.map((c) => rgb(c).map((v, i) => v - bg[i]));
      const light = pair(o.look.light);
      const notLights = o.look.notLights.map(pair);
      const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const away = (d: number[], a: number, u: number[], b: number, v: number[]) =>
        Math.hypot(d[0] - a * u[0] - b * v[0], d[1] - a * u[1] - b * v[1], d[2] - a * u[2] - b * v[2]);
      // How far `d` (a pixel's difference from the background) lies from the
      // nearest a * u + b * v with a, b >= 0.
      const residual = (d: number[], u: number[], v: number[]) => {
        const only = (w: number[]) => away(d, Math.max(0, dot(d, w) / dot(w, w)), w, 0, w);
        const uu = dot(u, u);
        const vv = dot(v, v);
        const uv = dot(u, v);
        const det = uu * vv - uv * uv;
        if (det > 1e-6 * uu * vv) {
          const a = (dot(d, u) * vv - dot(d, v) * uv) / det;
          const b = (dot(d, v) * uu - dot(d, u) * uv) / det;
          if (a >= 0 && b >= 0) return away(d, a, u, b, v);
        }
        return Math.min(only(u), only(v));
      };
      const shows = (d: number[], len: number, [u, v]: number[][]) =>
        len >= Math.hypot(u[0], u[1], u[2]) * o.minStrength && residual(d, u, v) <= len * o.maxResidual;
      const S = o.cell;
      // Distance from (x, y) to the polyline, and how far along it (from the head) its nearest point lies.
      const nearest = (pts: Array<{ x: number; y: number }>, x: number, y: number) => {
        if (pts.length === 1) return { d: Math.hypot(x - pts[0].x, y - pts[0].y), at: 0 };
        let best = Number.POSITIVE_INFINITY;
        let at = 0;
        let run = 0;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
          const d = Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy));
          const len = Math.sqrt(len2);
          if (d < best) {
            best = d;
            at = run + t * len;
          }
          run += len;
        }
        return { d: best, at };
      };
      return ribbons.map((pts, w) => {
        const result = { core: { pixels: 0, inColor: 0, white: 0 }, outer: { pixels: 0, inLight: 0, stray: notLights.map(() => 0) } };
        if (pts.length === 0) return result;
        const reach = o.outerTo * S;
        const xs = pts.map((p) => p.x);
        const ys = pts.map((p) => p.y);
        const left = Math.max(0, Math.floor((Math.min(...xs) - reach) * scale));
        const top = Math.max(0, Math.floor((Math.min(...ys) - reach) * scale));
        const right = Math.min(canvas.width, Math.ceil((Math.max(...xs) + reach) * scale));
        const bottom = Math.min(canvas.height, Math.ceil((Math.max(...ys) + reach) * scale));
        if (right <= left || bottom <= top) return result;
        const data = ctx.getImageData(left, top, right - left, bottom - top).data;
        const head = pts[0];
        for (let py = top; py < bottom; py++) {
          for (let px = left; px < right; px++) {
            const x = (px + 0.5) / scale;
            const y = (py + 0.5) / scale;
            const own = nearest(pts, x, y);
            if (own.d > reach) continue;
            if (own.at < o.headClear * S || Math.hypot(x - head.x, y - head.y) < o.headClear * S) continue;
            const nearOther = ribbons.some(
              (other, k) =>
                k !== w &&
                other.length > 0 &&
                (nearest(other, x, y).d < o.otherClear * S || Math.hypot(x - other[0].x, y - other[0].y) < o.headClear * S)
            );
            if (nearOther) continue;
            if (o.exclude.some((e) => Math.abs(Math.hypot(x - e.x, y - e.y) - e.radius) <= e.halfWidth)) continue;
            const i = ((py - top) * (right - left) + (px - left)) * 4;
            const p = [data[i], data[i + 1], data[i + 2]];
            if (own.d <= o.coreIn * S) {
              result.core.pixels++;
              if (Math.hypot(p[0] - core[0], p[1] - core[1], p[2] - core[2]) <= o.coreNear) result.core.inColor++;
              if (Math.hypot(p[0] - white[0], p[1] - white[1], p[2] - white[2]) <= o.coreNear) result.core.white++;
            } else if (own.d >= o.outerFrom * S) {
              result.outer.pixels++;
              const d = [p[0] - bg[0], p[1] - bg[1], p[2] - bg[2]];
              const len = Math.hypot(d[0], d[1], d[2]);
              if (shows(d, len, light)) result.outer.inLight++;
              notLights.forEach((n, k) => {
                if (shows(d, len, n)) result.outer.stray[k]++;
              });
            }
          }
        }
        return result;
      });
    },
    {
      look,
      exclude,
      canvasW: CANVAS_W,
      cell: RENDER_SCALE,
      background: COLOR_BACKGROUND,
      headClear: RIBBON_HEAD_CLEAR_CELLS,
      otherClear: RIBBON_OTHER_CLEAR_CELLS,
      coreIn: RIBBON_CORE_IN_CELLS,
      outerFrom: RIBBON_OUTER_FROM_CELLS,
      outerTo: RIBBON_OUTER_TO_CELLS,
      coreNear: RIBBON_CORE_NEAR,
      maxResidual: RIBBON_LIGHT_MAX_RESIDUAL,
      minStrength: RIBBON_LIGHT_MIN_STRENGTH,
    }
  );

/**
 * For every Wisp the last frame drew, in order, the white pixels within
 * HEAD_DOT_REACH_CELLS of its curve's head on the half ahead of it (the side
 * the ribbon does not run to). A ribbon with no second point far enough
 * from its head to give a direction is read over the whole disk.
 */
const readHeadDotsFrame = (page: Page): Promise<number[]> =>
  page.evaluate(
    (o) => {
      const g = (window as unknown as { __game__: { getWispRibbons: () => Array<Array<{ x: number; y: number }>> } }).__game__;
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const scale = canvas.width / o.canvasW;
      const S = o.cell;
      const ribbons = g.getWispRibbons();
      // Distance from (x, y) to the polyline.
      const distance = (pts: Array<{ x: number; y: number }>, x: number, y: number) => {
        let best = Math.hypot(x - pts[0].x, y - pts[0].y);
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len2 = dx * dx + dy * dy;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
          best = Math.min(best, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)));
        }
        return best;
      };
      return ribbons.map((pts, w) => {
        if (pts.length === 0) return 0;
        const head = pts[0];
        const next = pts.find((p) => Math.hypot(p.x - head.x, p.y - head.y) >= o.directionMin * S);
        const dir = next ? { x: next.x - head.x, y: next.y - head.y } : null;
        // The curve from HEAD_DOT_OWN_FROM_CELLS along it on.
        const far: Array<{ x: number; y: number }> = [];
        let run = 0;
        for (let i = 0; i + 1 < pts.length; i++) {
          const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
          if (far.length === 0 && run + len >= o.ownFrom * S) {
            const t = len > 0 ? (o.ownFrom * S - run) / len : 1;
            far.push({ x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t });
          }
          if (far.length > 0) far.push(pts[i + 1]);
          run += len;
        }
        const reach = o.reach * S;
        const left = Math.max(0, Math.floor((head.x - reach) * scale));
        const top = Math.max(0, Math.floor((head.y - reach) * scale));
        const right = Math.min(canvas.width, Math.ceil((head.x + reach) * scale));
        const bottom = Math.min(canvas.height, Math.ceil((head.y + reach) * scale));
        if (right <= left || bottom <= top) return 0;
        const data = ctx.getImageData(left, top, right - left, bottom - top).data;
        let white = 0;
        for (let py = top; py < bottom; py++) {
          for (let px = left; px < right; px++) {
            const x = (px + 0.5) / scale;
            const y = (py + 0.5) / scale;
            const dx = x - head.x;
            const dy = y - head.y;
            if (Math.hypot(dx, dy) > reach) continue;
            if (dir && dx * dir.x + dy * dir.y > 0) continue;
            // The ribbon's own body further along (a sharp turn or a bounce
            // off an edge folds it back past its head) carries the lightning
            // too.
            if (far.length > 0 && distance(far, x, y) < o.ownClear * S) continue;
            const nearOther = ribbons.some(
              (other, k) => k !== w && other.length > 0 && (distance(other, x, y) < o.otherClear * S || Math.hypot(x - other[0].x, y - other[0].y) < o.headClear * S)
            );
            if (nearOther) continue;
            const i = ((py - top) * (right - left) + (px - left)) * 4;
            if (data[i] >= o.whiteMin && data[i + 1] >= o.whiteMin && data[i + 2] >= o.whiteMin) white++;
          }
        }
        return white;
      });
    },
    {
      canvasW: CANVAS_W,
      cell: RENDER_SCALE,
      reach: HEAD_DOT_REACH_CELLS,
      directionMin: HEAD_DOT_DIRECTION_MIN_CELLS,
      whiteMin: HEAD_DOT_WHITE_MIN,
      headClear: RIBBON_HEAD_CLEAR_CELLS,
      otherClear: RIBBON_OTHER_CLEAR_CELLS,
      ownFrom: HEAD_DOT_OWN_FROM_CELLS,
      ownClear: HEAD_DOT_OWN_CLEAR_CELLS,
    }
  );

/**
 * For every Wisp drawn, in order, the most white pixels ahead of its head
 * on any of the next HEAD_DOT_FRAMES frames (the page's clock run a frame
 * at a time between readings). The dot's radius flickers every
 * WISP_TIP_FLICKER_FRAMES frames; the largest it gets over this stretch is
 * what is read.
 */
export async function readHeadDots(page: Page): Promise<number[]> {
  let best: number[] | null = null;
  for (let frame = 0; frame < HEAD_DOT_FRAMES; frame++) {
    if (frame > 0) await page.clock.runFor(HEAD_DOT_FRAME_MS);
    const dots = await readHeadDotsFrame(page);
    if (best === null) best = dots;
    else {
      if (dots.length !== best.length) throw new Error(`the Wisps changed while their heads were read: ${best.length} then ${dots.length}`);
      best = best.map((n, i) => Math.max(n, dots[i]));
    }
  }
  return best ?? [];
}

/** The head's dot is drawn at the head: enough white ahead of it. */
export function expectHeadDot(white: number, label: string): void {
  expect(white, label).toBeGreaterThanOrEqual(HEAD_DOT_MIN_PIXELS);
}

/** The two readings of the same Wisp, added up. */
export function addRibbonPixels(a: RibbonPixels, b: RibbonPixels): RibbonPixels {
  return {
    core: { pixels: a.core.pixels + b.core.pixels, inColor: a.core.inColor + b.core.inColor, white: a.core.white + b.core.white },
    outer: {
      pixels: a.outer.pixels + b.outer.pixels,
      inLight: a.outer.inLight + b.outer.inLight,
      stray: a.outer.stray.map((n, k) => n + b.outer.stray[k]),
    },
  };
}

/**
 * The body's core is in the core's color, not white (more of it in the
 * color than white: the lightning alone is white), and its outer light shows
 * the look's pair and none of the others.
 */
export function expectRibbonBody(body: RibbonPixels, label: string): void {
  expect(body.core.pixels, label).toBeGreaterThanOrEqual(RIBBON_MIN_CORE_PIXELS);
  expect(body.core.inColor / body.core.pixels, label).toBeGreaterThanOrEqual(RIBBON_CORE_MIN_SHARE);
  expect(body.core.inColor, label).toBeGreaterThan(body.core.white);
  expect(body.outer.pixels, label).toBeGreaterThanOrEqual(RIBBON_MIN_OUTER_PIXELS);
  expect(body.outer.inLight / body.outer.pixels, label).toBeGreaterThanOrEqual(RIBBON_LIGHT_MIN_SHARE);
  for (const stray of body.outer.stray) expect(stray / body.outer.pixels, label).toBeLessThanOrEqual(RIBBON_STRAY_MAX_SHARE);
}
