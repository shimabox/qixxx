// The Wisp's drawn shape: a ribbon of light along the exact positions its
// head passed through, the lightning inside it, the head's dot and ring, and
// their colors. Pure functions — no DOM/Canvas; src/render/renderer.ts's
// drawWisp() only paints what these return.
//
// Coordinates here are in cells, in the core's own units: a Wisp position
// (x, y) lies in the cell (Math.round(x), Math.round(y)) (Wisp.getPosition()),
// so a cell's center is at its integer coordinates. The renderer maps a
// point to the canvas at ((x + 0.5) * RENDER_SCALE, (y + 0.5) * RENDER_SCALE),
// the same place it draws a cell's center.
//
// Curves are flat arrays [x0, y0, x1, y1, ...], head first. The functions
// that build one take an optional `out` array to fill (cleared first), so the
// renderer can reuse its arrays frame after frame.
//
// What hits is unchanged and not drawn: src/core/collision.ts's
// checkCollision() hits on each trail point and on every cell between two
// consecutive points, walked along a Bresenham line. wispTrailCells() walks
// the same line by the same rule (the core's walk is not exported, and the
// core is left as it is); src/render/wispShape.test.ts checks the two agree,
// and that every such cell's center lies within 1.0 cell of the ribbon's
// curve — inside the outer glow, half of WISP_GLOW_WIDTH_CELLS (1.3) wide.
import type { Point } from '../core/field';
import type { WispSurgeLevel } from '../core/wispSurge';
import {
  COLOR_WISP_HEAD,
  COLOR_WISP_HEAD_SURGE_1,
  COLOR_WISP_HEAD_SURGE_2,
  COLOR_WISP_TIP,
  COLOR_WISP_TRAIL_FAST,
  RENDER_SCALE,
  WISP_BOLT_PERIOD_FRAMES,
  WISP_CORE_BLUR_CELLS,
  WISP_CORE_SURGE_BLUR_CELLS,
  WISP_CURVE_MAX_SEGMENT_CELLS,
  WISP_CURVE_SMOOTH_PASSES,
  WISP_FLASH_BLUR_CELLS,
  WISP_FLASH_FRAMES,
  WISP_FLASH_RADIUS_CELLS,
  WISP_FLASH_SHRINK_CELLS,
  WISP_GLOW_ALPHA,
  WISP_GLOW_SURGE_ALPHA,
  WISP_GLOW_SURGE_WIDTH_CELLS,
  WISP_GLOW_WIDTH_CELLS,
  WISP_RING_ALPHA,
  WISP_RING_CHANCE,
  WISP_RING_FROM_RADIUS_CELLS,
  WISP_RING_SLOT_FRAMES,
  WISP_RING_TO_RADIUS_CELLS,
  WISP_TAIL_EASE,
  WISP_TIP_BLUR_MIN_CELLS,
  WISP_TIP_BLUR_RANGE_CELLS,
  WISP_TIP_FLICKER_FRAMES,
  WISP_TIP_RADIUS_MIN_CELLS,
  WISP_TIP_RADIUS_RANGE_CELLS,
  WISP_TIP_REDUCED_RADIUS_CELLS,
  WISP_TIP_SURGE_BLUR_MIN_CELLS,
  WISP_TRAIL_FAST_AT_MULTIPLIER,
} from '../config';

/** A position in cells (the core's own units). */
export interface WispPoint {
  x: number;
  y: number;
}

export interface WispTrailCell {
  x: number;
  y: number;
  /**
   * Where the cell lies along the trail: 0 at the head, i at trail point i,
   * and a fraction between two points for the cells walked between them.
   */
  at: number;
}

/**
 * Every cell the trail can hit — its points and the cells between each two
 * consecutive points — each once, at its place nearest the head, ordered
 * from the tail to the head.
 */
export function wispTrailCells(trail: ReadonlyArray<Readonly<Point>>): WispTrailCell[] {
  const nearest = new Map<number, WispTrailCell>();
  const add = (x: number, y: number, at: number): void => {
    // Grid coordinates are small non-negative integers: one number per cell.
    const key = x * 65536 + y;
    const known = nearest.get(key);
    if (!known || at < known.at) nearest.set(key, { x, y, at });
  };
  for (let i = 0; i < trail.length; i++) {
    add(trail[i].x, trail[i].y, i);
    if (i + 1 < trail.length) {
      const between = cellsBetween(trail[i], trail[i + 1]);
      between.forEach((cell, k) => add(cell.x, cell.y, i + (k + 1) / (between.length + 1)));
    }
  }
  return [...nearest.values()].sort((a, b) => b.at - a.at);
}

// ---------------------------------------------------------------------------
// The tail's length

/** The length of the polyline through the first `count` points of `path` (all of them when omitted). */
export function wispPathLength(path: ReadonlyArray<Readonly<WispPoint>>, count = path.length): number {
  let length = 0;
  const n = Math.min(count, path.length);
  for (let i = 1; i < n; i++) length += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
  return length;
}

/**
 * The tail's length this frame, along the recorded path (before rounding):
 * `target` is the length of the path's points on the current trail
 * (Wisp.getPathOnTrailCount()), `recorded` the whole path's. Never shorter
 * than the target — a longer target is taken at once — and a longer tail
 * moves WISP_TAIL_EASE of the way to it each frame, over the points of the
 * visit that last left the trail and never past the path's end.
 * `previous` is last frame's value, or null on a Wisp's first frame.
 */
export function wispTailLength(previous: number | null, target: number, recorded: number): number {
  const eased = previous === null || previous <= target ? target : previous - WISP_TAIL_EASE * (previous - target);
  return Math.min(eased, recorded);
}

// ---------------------------------------------------------------------------
// The curve

/**
 * The ribbon's curve: `path` (head first) cut `length` along it, refined so
 * no segment is longer than WISP_CURVE_MAX_SEGMENT_CELLS, then corner-cut
 * WISP_CURVE_SMOOTH_PASSES times with both ends kept. Always at least two
 * points: a path with no length gets a hair-thin second point so the round
 * caps still draw a dot.
 */
export function wispRibbonCurve(path: ReadonlyArray<Readonly<WispPoint>>, length: number, out: number[] = []): number[] {
  out.length = 0;
  if (path.length === 0) return out;
  out.push(path[0].x, path[0].y);
  let walked = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + d >= length) {
      const t = d > 0 ? (length - walked) / d : 0;
      out.push(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
      break;
    }
    walked += d;
    out.push(b.x, b.y);
  }
  return finishCurve(out);
}

/**
 * The curve when no path is recorded: the trail's cell centers joined up,
 * refined and corner-cut the same way as wispRibbonCurve().
 */
export function wispTrailCurve(trail: ReadonlyArray<Readonly<Point>>, out: number[] = []): number[] {
  out.length = 0;
  for (const p of trail) out.push(p.x, p.y);
  return finishCurve(out);
}

// Refines and corner-cuts `pts` in place.
function finishCurve(pts: number[]): number[] {
  if (pts.length === 0) return pts;
  if (pts.length === 2 || isPoint(pts)) {
    pts.length = 2;
    pts.push(pts[0] + 0.01, pts[1]);
    return pts;
  }
  refine(pts, WISP_CURVE_MAX_SEGMENT_CELLS);
  for (let pass = 0; pass < WISP_CURVE_SMOOTH_PASSES && pts.length > 4; pass++) cutCorners(pts);
  return pts;
}

function isPoint(pts: number[]): boolean {
  for (let i = 2; i < pts.length; i += 2) if (pts[i] !== pts[0] || pts[i + 1] !== pts[1]) return false;
  return true;
}

// A working copy for refine() and cutCorners(), reused across calls so a
// frame allocates no new array for it.
const scratch: number[] = [];

function copyToScratch(pts: number[]): number[] {
  scratch.length = pts.length;
  for (let i = 0; i < pts.length; i++) scratch[i] = pts[i];
  return scratch;
}

// Adds evenly spaced points inside every segment longer than `max`, in place.
function refine(pts: number[], max: number): void {
  const src = copyToScratch(pts);
  pts.length = 0;
  pts.push(src[0], src[1]);
  for (let i = 2; i < src.length; i += 2) {
    const ax = src[i - 2];
    const ay = src[i - 1];
    const bx = src[i];
    const by = src[i + 1];
    const pieces = Math.ceil(Math.hypot(bx - ax, by - ay) / max);
    for (let k = 1; k < pieces; k++) pts.push(ax + ((bx - ax) * k) / pieces, ay + ((by - ay) * k) / pieces);
    pts.push(bx, by);
  }
}

// One corner-cutting pass (each segment's 1/4 and 3/4 points), ends kept, in place.
function cutCorners(pts: number[]): void {
  const src = copyToScratch(pts);
  pts.length = 0;
  pts.push(src[0], src[1]);
  for (let i = 0; i + 3 < src.length; i += 2) {
    const ax = src[i];
    const ay = src[i + 1];
    const bx = src[i + 2];
    const by = src[i + 3];
    pts.push(ax * 0.75 + bx * 0.25, ay * 0.75 + by * 0.25, ax * 0.25 + bx * 0.75, ay * 0.25 + by * 0.75);
  }
  pts.push(src[src.length - 2], src[src.length - 1]);
}

/** The length of a flat curve. */
export function curveLength(curve: readonly number[]): number {
  let length = 0;
  for (let i = 2; i < curve.length; i += 2) length += Math.hypot(curve[i] - curve[i - 2], curve[i + 1] - curve[i - 1]);
  return length;
}

/** The distance from (x, y) to the nearest point of a flat curve. */
export function distanceToCurve(curve: readonly number[], x: number, y: number): number {
  if (curve.length < 2) return Number.POSITIVE_INFINITY;
  let best = Math.hypot(x - curve[0], y - curve[1]);
  for (let i = 2; i < curve.length; i += 2) {
    const ax = curve[i - 2];
    const ay = curve[i - 1];
    const dx = curve[i] - ax;
    const dy = curve[i + 1] - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + dx * t), y - (ay + dy * t)));
  }
  return best;
}

/** Points every `step` along a flat curve, both ends included. */
export function resampleCurve(curve: readonly number[], step: number, out: number[] = []): number[] {
  out.length = 0;
  if (curve.length < 2) return out;
  out.push(curve[0], curve[1]);
  let carry = 0;
  for (let i = 2; i < curve.length; i += 2) {
    const ax = curve[i - 2];
    const ay = curve[i - 1];
    const bx = curve[i];
    const by = curve[i + 1];
    const len = Math.hypot(bx - ax, by - ay);
    let d = step - carry;
    while (d <= len) {
      out.push(ax + ((bx - ax) * d) / len, ay + ((by - ay) * d) / len);
      d += step;
    }
    carry = len - (d - step);
  }
  const lastX = curve[curve.length - 2];
  const lastY = curve[curve.length - 1];
  if (out[out.length - 2] !== lastX || out[out.length - 1] !== lastY) out.push(lastX, lastY);
  return out;
}

// ---------------------------------------------------------------------------
// Randomness: no Math.random — a hash of a seed and the Wisp's own value, so
// the same frame and the same Wisp always give the same shape.

/**
 * A pseudo-random value in [0, 1) for `seed` and a Wisp's own value
 * (wispSeed()): fract(sin(seed * 12.9898 + wispValue) * 43758.5453).
 */
export function wispNoise(seed: number, wispValue: number): number {
  const v = Math.sin(seed * 12.9898 + wispValue) * 43758.5453;
  return v - Math.floor(v);
}

/** The own value of the `index`-th Wisp drawn, so Wisps flicker and ring apart. */
export function wispSeed(index: number): number {
  return (index + 1) * 78.233;
}

// ---------------------------------------------------------------------------
// The lightning

/**
 * The sideways push of the lightning's `i`-th point (0 at the head), in
 * [-1, 1] times the amplitude: one random shape every
 * WISP_BOLT_PERIOD_FRAMES frames, eased into the next with smoothstep. With
 * `reducedMotion` the shape holds still. The head's point never moves.
 */
export function wispBoltOffset(i: number, frame: number, wispValue: number, reducedMotion: boolean): number {
  if (i === 0) return 0;
  if (reducedMotion) return boltShape(0, i, wispValue);
  const period = WISP_BOLT_PERIOD_FRAMES;
  const shape = Math.floor(frame / period);
  const t = (frame - shape * period) / period;
  const e = t * t * (3 - 2 * t);
  const a = boltShape(shape, i, wispValue);
  const b = boltShape(shape + 1, i, wispValue);
  return a + (b - a) * e;
}

function boltShape(shape: number, i: number, wispValue: number): number {
  return wispNoise(shape * 131.7 + i * 1.618, wispValue) * 2 - 1;
}

/**
 * The lightning's zigzag: each of `points` (a resampled curve, head first)
 * pushed sideways (perpendicular to the curve there) by
 * wispBoltOffset() times `amplitude`.
 */
export function wispBolt(
  points: readonly number[],
  amplitude: number,
  frame: number,
  wispValue: number,
  reducedMotion: boolean,
  out: number[] = []
): number[] {
  out.length = 0;
  const n = points.length / 2;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = points[b * 2] - points[a * 2];
    const dy = points[b * 2 + 1] - points[a * 2 + 1];
    const len = Math.hypot(dx, dy) || 1;
    const k = wispBoltOffset(i, frame, wispValue, reducedMotion) * amplitude;
    out.push(points[i * 2] + (-dy / len) * k, points[i * 2 + 1] + (dx / len) * k);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The head

export interface WispTip {
  /** The white dot's radius (cells). */
  dotRadius: number;
  /** The dot's blur (cells). */
  dotBlur: number;
  /** Whether the dot is flashing (the first WISP_FLASH_FRAMES of a ring's slot). */
  flash: boolean;
  /** The ring this frame, or null: radius (cells) and opacity. */
  ring: { radius: number; alpha: number } | null;
}

/**
 * The head's dot and ring on `frame` for the Wisp of `wispValue`
 * (wispSeed()). `surged` (surge level 1 or 2) raises the dot's blur, which
 * then takes the level's color. With `reducedMotion`: a dot of fixed
 * radius and blur, and no ring.
 */
export function wispTip(frame: number, wispValue: number, surged: boolean, reducedMotion: boolean): WispTip {
  const blurMin = surged ? WISP_TIP_SURGE_BLUR_MIN_CELLS : WISP_TIP_BLUR_MIN_CELLS;
  if (reducedMotion) {
    return { dotRadius: WISP_TIP_REDUCED_RADIUS_CELLS, dotBlur: blurMin + WISP_TIP_BLUR_RANGE_CELLS / 2, flash: false, ring: null };
  }
  const slot = Math.floor(frame / WISP_RING_SLOT_FRAMES);
  const age = frame - slot * WISP_RING_SLOT_FRAMES;
  const fires = wispNoise(slot * 2.7, wispValue) < WISP_RING_CHANCE;
  const ring = fires
    ? {
        radius:
          WISP_RING_FROM_RADIUS_CELLS +
          (age / WISP_RING_SLOT_FRAMES) * (WISP_RING_TO_RADIUS_CELLS - WISP_RING_FROM_RADIUS_CELLS),
        alpha: WISP_RING_ALPHA * (1 - age / WISP_RING_SLOT_FRAMES),
      }
    : null;
  if (fires && age < WISP_FLASH_FRAMES) {
    return { dotRadius: WISP_FLASH_RADIUS_CELLS - age * WISP_FLASH_SHRINK_CELLS, dotBlur: WISP_FLASH_BLUR_CELLS, flash: true, ring };
  }
  const flicker = Math.floor(frame / WISP_TIP_FLICKER_FRAMES);
  return {
    dotRadius: WISP_TIP_RADIUS_MIN_CELLS + wispNoise(flicker * 1.9, wispValue) * WISP_TIP_RADIUS_RANGE_CELLS,
    dotBlur: blurMin + wispNoise(flicker, wispValue) * WISP_TIP_BLUR_RANGE_CELLS,
    flash: false,
    ring,
  };
}

// ---------------------------------------------------------------------------
// Colors and widths

/**
 * The ribbon's core color for a Wisp at `speedMultiplier`: COLOR_WISP_HEAD
 * at x1 or slower, COLOR_WISP_TRAIL_FAST from WISP_TRAIL_FAST_AT_MULTIPLIER
 * up, mixed linearly between.
 */
export function wispTrailColor(speedMultiplier: number): string {
  const span = WISP_TRAIL_FAST_AT_MULTIPLIER - 1;
  const t = span > 0 ? Math.min(1, Math.max(0, (speedMultiplier - 1) / span)) : 1;
  const from = hexToRgb(COLOR_WISP_HEAD);
  const to = hexToRgb(COLOR_WISP_TRAIL_FAST);
  const mix = (a: number, b: number) => Math.round(a + (b - a) * t);
  return rgbToHex(mix(from.r, to.r), mix(from.g, to.g), mix(from.b, to.b));
}

/**
 * The Wisp's color at a surge level (core/wispSurge.ts): COLOR_WISP_HEAD on
 * level 0, COLOR_WISP_HEAD_SURGE_1 and _2 above it. The surge cue's rings
 * take the same color.
 */
export function wispHeadColor(level: WispSurgeLevel): string {
  return level === 2 ? COLOR_WISP_HEAD_SURGE_2 : level === 1 ? COLOR_WISP_HEAD_SURGE_1 : COLOR_WISP_HEAD;
}

export interface WispColors {
  /** The core's stroke: the speed's color (wispTrailColor()). */
  core: string;
  /** The outer glow: the speed's color on level 0, else the level's. */
  glow: string;
  /** The core's blur: the level's color (wispHeadColor()). */
  coreBlur: string;
  /** The head ring: COLOR_WISP_TRAIL_FAST on level 0, else the level's. */
  ring: string;
  /** The head dot's blur: white on level 0, else the level's. */
  tipBlur: string;
}

/** Which color each part of the ribbon takes. `core` is wispTrailColor(speedMultiplier), passed in so it can be cached. */
export function wispColors(core: string, level: WispSurgeLevel): WispColors {
  if (level === 0) return { core, glow: core, coreBlur: COLOR_WISP_HEAD, ring: COLOR_WISP_TRAIL_FAST, tipBlur: COLOR_WISP_TIP };
  const surge = wispHeadColor(level);
  return { core, glow: surge, coreBlur: surge, ring: surge, tipBlur: surge };
}

export interface WispBodyStyle {
  glowWidth: number;
  glowAlpha: number;
  coreBlur: number;
}

const BODY_STYLE: Readonly<WispBodyStyle> = { glowWidth: WISP_GLOW_WIDTH_CELLS, glowAlpha: WISP_GLOW_ALPHA, coreBlur: WISP_CORE_BLUR_CELLS };
const BODY_STYLE_SURGE: Readonly<WispBodyStyle> = {
  glowWidth: WISP_GLOW_SURGE_WIDTH_CELLS,
  glowAlpha: WISP_GLOW_SURGE_ALPHA,
  coreBlur: WISP_CORE_SURGE_BLUR_CELLS,
};

/**
 * A blur of `cells` as a ctx.shadowBlur value on a canvas scaled by `dpr`
 * (the device pixel ratio): shadowBlur is in device pixels and ignores the
 * canvas transform, so it is scaled here to keep the blur the same size
 * relative to the shapes the transform does scale.
 */
export function wispBlurPx(cells: number, dpr: number): number {
  return cells * RENDER_SCALE * dpr;
}

/** The outer glow's width (cells) and opacity, and the core's blur (cells), at a surge level. */
export function wispBodyStyle(level: WispSurgeLevel): Readonly<WispBodyStyle> {
  return level === 0 ? BODY_STYLE : BODY_STYLE_SURGE;
}

// The cells strictly between `a` and `b` on the Bresenham line from `a` to
// `b` (endpoints excluded) — the same walk, step for step, as
// src/core/collision.ts's scanBetween(). None for identical or adjacent
// (diagonal included) points.
function cellsBetween(a: Readonly<Point>, b: Readonly<Point>): Point[] {
  const cells: Point[] = [];
  let x = a.x;
  let y = a.y;
  const dx = Math.abs(b.x - a.x);
  const dy = -Math.abs(b.y - a.y);
  const sx = a.x < b.x ? 1 : -1;
  const sy = a.y < b.y ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    if (x === b.x && y === b.y) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
    if (x === b.x && y === b.y) break;
    cells.push({ x, y });
  }
  return cells;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const value = parseInt(hex.slice(1), 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}
