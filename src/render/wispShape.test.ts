import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkCollision } from '../core/collision';
import { Wisp } from '../core/enemy';
import { CLAIMED_FAST, Field, LINE, Point, UNCLAIMED } from '../core/field';
import {
  COLOR_WISP_HEAD,
  COLOR_WISP_HEAD_SURGE_1,
  COLOR_WISP_HEAD_SURGE_2,
  COLOR_WISP_TRAIL_FAST,
  WISP_BOLT_PERIOD_FRAMES,
  WISP_CORE_HALO_ALPHA_1,
  WISP_CORE_HALO_ALPHA_2,
  WISP_CORE_HALO_ALPHA_3,
  WISP_CORE_HALO_SCALE_1,
  WISP_CORE_HALO_SCALE_2,
  WISP_CORE_HALO_SCALE_3,
  WISP_GLOW_WIDTH_CELLS,
  WISP_RING_CHANCE,
  WISP_TAIL_EASE,
  WISP_TIP_HALO_ALPHA_1,
  WISP_TIP_HALO_ALPHA_2,
  WISP_TIP_HALO_ALPHA_3,
  WISP_TIP_HALO_SCALE_1,
  WISP_TIP_HALO_SCALE_2,
  WISP_TIP_HALO_SCALE_3,
  WISP_TRAIL_FAST_AT_MULTIPLIER,
} from '../config';
import {
  curveLength,
  distanceToCurve,
  resampleCurve,
  wispBodyStyle,
  wispBolt,
  wispBoltOffset,
  wispColors,
  wispHeadColor,
  wispNoise,
  wispPathLength,
  wispRibbonCurve,
  wispSeed,
  wispTailLength,
  wispTip,
  wispTrailCells,
  wispTrailColor,
  wispTrailCurve,
  type WispPoint,
} from './wispShape';

const SIZE = 40;
// The marker sits on the border, where the Wisp is harmless: only LINE cells count.
const MARKER_ON_BORDER: Point = { x: 0, y: 0 };

/** Every cell that, holding the only LINE cell on the field, makes checkCollision() report a hit. */
function hittableCells(trail: readonly Point[], size = SIZE): Set<string> {
  const hits = new Set<string>();
  const field = new Field(size, size);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      field.set({ x, y }, LINE);
      if (checkCollision(field, trail, MARKER_ON_BORDER)) hits.add(`${x},${y}`);
      field.set({ x, y }, 0);
    }
  }
  return hits;
}

function keys(cells: readonly Point[]): Set<string> {
  return new Set(cells.map((c) => `${c.x},${c.y}`));
}

/** A deterministic rng (a fixed linear congruential sequence). */
function lcg(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

/** A field of `width` x `height` whose only open cells are the `open` rectangle (inclusive). */
function boxField(width: number, height: number, open: { x0: number; y0: number; x1: number; y1: number }): Field {
  const field = new Field(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const inside = x >= open.x0 && x <= open.x1 && y >= open.y0 && y <= open.y1;
      field.set({ x, y }, inside ? UNCLAIMED : CLAIMED_FAST);
    }
  }
  return field;
}

/** The path cut `length` along it (head first), before any refining or rounding. */
function cutPath(path: ReadonlyArray<Readonly<WispPoint>>, length: number): WispPoint[] {
  const out: WispPoint[] = [{ ...path[0] }];
  let walked = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const b = path[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + d >= length) {
      const t = d > 0 ? (length - walked) / d : 0;
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      return out;
    }
    walked += d;
    out.push({ ...b });
  }
  return out;
}

/**
 * The largest distance from a hit cell's center to `curve`, or, when none is
 * given, to the curve with the tail at its target length.
 */
function worstHitCellDistance(wisp: Wisp, curve?: readonly number[]): { distance: number; cell: Point | null } {
  if (!curve) {
    const path = wisp.getPathRef();
    curve = wispRibbonCurve(path, wispPathLength(path, wisp.getPathOnTrailCount()));
  }
  let worst = { distance: 0, cell: null as Point | null };
  for (const cell of wispTrailCells(wisp.getTrailRef())) {
    const d = distanceToCurve(curve, cell.x, cell.y);
    if (d > worst.distance) worst = { distance: d, cell: { x: cell.x, y: cell.y } };
  }
  return worst;
}

const TRAILS: Record<string, Point[]> = {
  'one point': [{ x: 20, y: 20 }],
  'adjacent points': [
    { x: 20, y: 20 },
    { x: 19, y: 20 },
    { x: 18, y: 20 },
    { x: 18, y: 21 },
  ],
  'diagonal neighbours': [
    { x: 20, y: 20 },
    { x: 19, y: 19 },
    { x: 18, y: 18 },
  ],
  '2 cells apart': [
    { x: 20, y: 20 },
    { x: 18, y: 20 },
    { x: 16, y: 20 },
  ],
  '3 to 5 cells apart, every direction': [
    { x: 20, y: 20 },
    { x: 23, y: 20 },
    { x: 23, y: 24 },
    { x: 18, y: 24 },
    { x: 18, y: 19 },
  ],
  'slanted steps': [
    { x: 20, y: 20 },
    { x: 22, y: 21 },
    { x: 25, y: 23 },
    { x: 26, y: 27 },
    { x: 21, y: 30 },
  ],
  'a bend back on itself': [
    { x: 20, y: 20 },
    { x: 22, y: 22 },
    { x: 24, y: 20 },
    { x: 22, y: 18 },
    { x: 20, y: 20 },
    { x: 17, y: 21 },
  ],
};

describe('wispTrailCells', () => {
  for (const [name, trail] of Object.entries(TRAILS)) {
    it(`covers exactly the cells the trail can hit: ${name}`, () => {
      const cells = wispTrailCells(trail);
      expect(keys(cells)).toEqual(hittableCells(trail));
      // Each cell once.
      expect(cells.length).toBe(keys(cells).size);
    });
  }

  it('covers exactly the hittable cells of many generated trails', () => {
    // A fixed linear congruential sequence: the same trails on every run.
    let state = 12345;
    const next = (n: number) => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state % n;
    };
    for (let run = 0; run < 40; run++) {
      const trail: Point[] = [{ x: 20, y: 20 }];
      for (let i = 1; i < 10; i++) {
        const prev = trail[i - 1];
        trail.push({
          x: Math.min(SIZE - 3, Math.max(2, prev.x + next(7) - 3)),
          y: Math.min(SIZE - 3, Math.max(2, prev.y + next(7) - 3)),
        });
      }
      expect(keys(wispTrailCells(trail)), JSON.stringify(trail)).toEqual(hittableCells(trail));
    }
  });

  it('orders the cells from the tail to the head, each at its place along the trail', () => {
    const trail = [
      { x: 20, y: 20 },
      { x: 23, y: 20 },
      { x: 23, y: 22 },
    ];
    const cells = wispTrailCells(trail);
    expect(cells.map((c) => [c.x, c.y, c.at])).toEqual([
      [23, 22, 2],
      [23, 21, 1.5],
      [23, 20, 1],
      [22, 20, 2 / 3],
      [21, 20, 1 / 3],
      [20, 20, 0],
    ]);
  });

  it('covers the cells between the trail points of a Wisp at speed x5', () => {
    const field = new Field(SIZE * 2, SIZE * 2);
    // x5: past every stage's own speed, but in the debug panel's range.
    const wisp = new Wisp({ x: SIZE, y: SIZE }, lcg(7), 0.3, 5);
    for (let i = 0; i < 40; i++) wisp.update(field);
    const trail = wisp.getTrail();
    expect(trail.length).toBe(10);
    // Fast enough that its trail points are 2 or more cells apart.
    const gaps = trail.slice(1).map((p, i) => Math.max(Math.abs(p.x - trail[i].x), Math.abs(p.y - trail[i].y)));
    expect(Math.max(...gaps)).toBeGreaterThanOrEqual(2);
    const cells = keys(wispTrailCells(trail));
    const points = keys(trail);
    expect([...cells].filter((k) => !points.has(k)).length).toBeGreaterThan(0);
    expect(cells).toEqual(hittableCells(trail, SIZE * 2));
  });
});

describe('the ribbon covers what hits', () => {
  // Every hit cell's center lies within 1.0 cell of the curve, inside the
  // outer glow (half its width, 1.3 cells), at every speed normal play
  // reaches (up to the fastest stage's x3 times the surge's x1.3).
  const LIMIT = 1.0;
  expect(WISP_GLOW_WIDTH_CELLS / 2).toBeGreaterThan(LIMIT);
  const CASES = [
    { name: 'a wide field', field: () => boxField(80, 60, { x0: 1, y0: 1, x1: 78, y1: 58 }), start: { x: 40, y: 30 } },
    { name: 'a 12 x 6 pen', field: () => boxField(30, 20, { x0: 5, y0: 5, x1: 16, y1: 10 }), start: { x: 10, y: 7 } },
    { name: 'a one-cell-wide corridor', field: () => boxField(60, 9, { x0: 1, y0: 4, x1: 58, y1: 4 }), start: { x: 30, y: 4 } },
  ];
  const SPEEDS = [0.7, 1, 3, 3.9];
  for (const c of CASES) {
    for (const speed of SPEEDS) {
      it(`keeps every hit cell's center within ${LIMIT} cell of the curve: ${c.name}, x${speed}`, () => {
        for (const seed of [1, 99]) {
          const field = c.field();
          const wisp = new Wisp(c.start, lcg(seed), undefined, speed);
          let worst = 0;
          for (let tick = 0; tick < 3000; tick++) {
            wisp.update(field);
            const { distance, cell } = worstHitCellDistance(wisp);
            worst = Math.max(worst, distance);
            if (distance > LIMIT) {
              expect.fail(`seed ${seed} tick ${tick}: cell ${cell?.x},${cell?.y} is ${distance.toFixed(3)} from the curve`);
            }
          }
          expect(worst).toBeLessThanOrEqual(LIMIT);        }
      });
    }
  }

  it('heading up and right at 45 degrees from (20, 20) at x1 for 12 ticks: a curve with length, over every trail cell', () => {
    const field = boxField(SIZE, SIZE, { x0: 1, y0: 1, x1: SIZE - 2, y1: SIZE - 2 });
    const wisp = new Wisp({ x: 20, y: 20 }, () => 0.5, -Math.PI / 4, 1);
    for (let tick = 0; tick < 12; tick++) wisp.update(field);
    const path = wisp.getPathRef();
    const curve = wispRibbonCurve(path, wispPathLength(path, wisp.getPathOnTrailCount()));
    expect(curveLength(curve)).toBeGreaterThan(0);
    for (const cell of [
      { x: 20, y: 20 },
      { x: 21, y: 19 },
      { x: 22, y: 18 },
      { x: 23, y: 17 },
    ]) {
      expect(keys(wisp.getTrail()).has(`${cell.x},${cell.y}`)).toBe(true);
      expect(distanceToCurve(curve, cell.x, cell.y), `${cell.x},${cell.y}`).toBeLessThanOrEqual(1);
    }
    expect(worstHitCellDistance(wisp).distance).toBeLessThanOrEqual(1);
  });
});

describe('the curve', () => {
  it('starts at the head and ends where the path is cut', () => {
    const path = [
      { x: 10, y: 10 },
      { x: 12, y: 10 },
      { x: 12, y: 13 },
    ];
    const curve = wispRibbonCurve(path, 4);
    expect([curve[0], curve[1]]).toEqual([10, 10]);
    expect(curve[curve.length - 2]).toBeCloseTo(12, 9);
    expect(curve[curve.length - 1]).toBeCloseTo(12, 9);
    // Rounded at the corner, so a little shorter than the 4 cells cut.
    expect(curveLength(curve)).toBeLessThan(4);
    expect(curveLength(curve)).toBeGreaterThan(3.5);
  });

  it('refines before rounding: a long straight segment keeps its length and no piece is over half a cell', () => {
    const curve = wispRibbonCurve(
      [
        { x: 0, y: 0 },
        { x: 5, y: 0 },
      ],
      5
    );
    expect(curveLength(curve)).toBeCloseTo(5, 9);
    for (let i = 2; i < curve.length; i += 2) {
      expect(Math.hypot(curve[i] - curve[i - 2], curve[i + 1] - curve[i - 1])).toBeLessThanOrEqual(0.5 + 1e-9);
    }
  });

  it('draws a dot for a path with no length', () => {
    const curve = wispRibbonCurve([{ x: 3, y: 4 }], 0);
    expect(curve.length).toBe(4);
    expect(curve[0]).toBe(3);
    expect(curveLength(curve)).toBeGreaterThan(0);
  });

  it('without a recorded path, joins the trail cell centers the same way', () => {
    const trail = TRAILS['slanted steps'];
    const curve = wispTrailCurve(trail);
    expect([curve[0], curve[1]]).toEqual([20, 20]);
    expect([curve[curve.length - 2], curve[curve.length - 1]]).toEqual([21, 30]);
    for (const cell of wispTrailCells(trail)) expect(distanceToCurve(curve, cell.x, cell.y)).toBeLessThanOrEqual(1);
  });

  it('reuses the array it is given', () => {
    const out: number[] = [99, 99, 99];
    const curve = wispRibbonCurve(
      [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
      ],
      1,
      out
    );
    expect(curve).toBe(out);
    expect(curve[0]).toBe(0);
  });

  it('resamples every step along the curve, both ends included', () => {
    const points = resampleCurve([0, 0, 2, 0], 0.8);
    expect(points.length / 2).toBe(4);
    expect(points[2]).toBeCloseTo(0.8, 9);
    expect(points[4]).toBeCloseTo(1.6, 9);
    expect(points[6]).toBe(2);
  });
});

describe('the tail', () => {
  it('takes a longer target at once and eases down to a shorter one, over the recorded path only', () => {
    expect(WISP_TAIL_EASE).toBe(0.2);
    expect(wispTailLength(null, 5, 8)).toBe(5);
    expect(wispTailLength(3, 5, 8)).toBe(5);
    expect(wispTailLength(7, 5, 8)).toBeCloseTo(6.6, 9);
    // Never past the recorded path's end.
    expect(wispTailLength(9, 5, 6)).toBe(6);
  });

  /**
   * Runs `wisp` frame by frame (one tick a frame), easing the tail, and
   * checks the curve's length against min(L - 0.2 (L - T), R) on every frame
   * a cell has just left the trail. Returns how many such frames there were.
   */
  function checkShrink(wisp: Wisp, field: Field, ticks: number): number {
    let tail: number | null = null;
    let leftFrames = 0;
    let lastTail = wisp.getTrail().at(-1);
    for (let tick = 0; tick < ticks; tick++) {
      wisp.update(field);
      const path = wisp.getPathRef();
      const target = wispPathLength(path, wisp.getPathOnTrailCount());
      const recorded = wispPathLength(path);
      const previous = tail;
      tail = wispTailLength(previous, target, recorded);
      const curve = wispRibbonCurve(path, tail);
      const trail = wisp.getTrail();
      const nowTail = trail.at(-1);
      const left = trail.length === 10 && (nowTail?.x !== lastTail?.x || nowTail?.y !== lastTail?.y);
      lastTail = nowTail;
      if (left && previous !== null) {
        leftFrames++;
        const want = Math.min(previous - 0.2 * (previous - target), recorded);
        expect(Math.abs(curveLength(curve) - want), `tick ${tick}`).toBeLessThanOrEqual(0.1);
      }
    }
    return leftFrames;
  }

  it('shrinks smoothly when a cell leaves the trail: straight right from (20, 20) at x1', () => {
    const field = boxField(80, SIZE, { x0: 1, y0: 1, x1: 78, y1: SIZE - 2 });
    const wisp = new Wisp({ x: 20, y: 20 }, () => 0.5, 0, 1);
    expect(checkShrink(wisp, field, 60)).toBeGreaterThan(0);
  });

  it('shrinks smoothly when cells leave the trail one after another: from (20, 20) at an angle of pi/5 at x1 for 32 ticks', () => {
    const field = boxField(80, 80, { x0: 1, y0: 1, x1: 78, y1: 78 });
    const wisp = new Wisp({ x: 20, y: 20 }, () => 0.5, Math.PI / 5, 1);
    expect(checkShrink(wisp, field, 32)).toBeGreaterThan(1);
  });

  it('turning back on itself: the curve still runs from the head to where the path is cut, over every hit cell', () => {
    // Along a one-cell-wide corridor into its end wall and back.
    const field = boxField(30, 9, { x0: 1, y0: 4, x1: 12, y1: 4 });
    const wisp = new Wisp({ x: 6, y: 4 }, () => 0.5, 0, 1);
    let tail: number | null = null;
    let turned = false;
    let shrinking = false;
    let worstDrawn = 0;
    for (let tick = 0; tick < 80; tick++) {
      wisp.update(field);
      const path = wisp.getPathRef();
      const target = wispPathLength(path, wisp.getPathOnTrailCount());
      tail = wispTailLength(tail, target, wispPathLength(path));
      const curve = wispRibbonCurve(path, tail);
      const cut = cutPath(path, tail);
      expect(curve[0]).toBeCloseTo(cut[0].x, 9);
      expect(curve[1]).toBeCloseTo(cut[0].y, 9);
      expect(curve[curve.length - 2]).toBeCloseTo(cut[cut.length - 1].x, 9);
      expect(curve[curve.length - 1]).toBeCloseTo(cut[cut.length - 1].y, 9);
      // With the tail at its target length, and with the curve as drawn: the
      // tail eases down to the target, so the two differ while it shrinks.
      expect(worstHitCellDistance(wisp).distance).toBeLessThanOrEqual(1);
      const drawn = worstHitCellDistance(wisp, curve);
      worstDrawn = Math.max(worstDrawn, drawn.distance);
      expect(drawn.distance, `tick ${tick}: cell ${drawn.cell?.x},${drawn.cell?.y}, tail ${tail.toFixed(3)} of ${target.toFixed(3)}`).toBeLessThanOrEqual(1);
      if (tail > target + 1e-9) shrinking = true;
      if (path.length > 1 && path[0].x < path[1].x) turned = true;
    }
    expect(turned).toBe(true);
    expect(shrinking).toBe(true);
    expect(worstDrawn).toBeLessThanOrEqual(1);
  });
});

describe('randomness', () => {
  it('is the same for the same frame and Wisp, and differs between Wisps', () => {
    expect(wispNoise(12, wispSeed(0))).toBe(wispNoise(12, wispSeed(0)));
    expect(wispNoise(12, wispSeed(0))).not.toBe(wispNoise(12, wispSeed(1)));
    for (let frame = 0; frame < 30; frame++) {
      expect(wispTip(frame, wispSeed(2), false, false)).toEqual(wispTip(frame, wispSeed(2), false, false));
      expect(wispBoltOffset(5, frame, wispSeed(2), false)).toBe(wispBoltOffset(5, frame, wispSeed(2), false));
    }
    const radii = (index: number) => Array.from({ length: 60 }, (_, f) => wispTip(f, wispSeed(index), false, false).dotRadius);
    expect(radii(0)).not.toEqual(radii(1));
    const rings = (index: number) => Array.from({ length: 90 }, (_, f) => wispTip(f, wispSeed(index), false, false).ring !== null);
    expect(rings(0)).not.toEqual(rings(1));
    const bolt = (index: number) => Array.from({ length: 10 }, (_, i) => wispBoltOffset(i, 7, wispSeed(index), false));
    expect(bolt(0)).not.toEqual(bolt(1));
  });

  it('never uses Math.random in the drawing code', () => {
    for (const file of ['./wispShape.ts', './renderer.ts']) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      // Calls only: the comments say it is not used.
      expect(source, file).not.toMatch(/Math\.random\s*\(|=\s*Math\.random\b/);
    }
  });
});

describe('the lightning', () => {
  it('leaves the head point where it is and pushes the others at most half a cell sideways', () => {
    const points = resampleCurve(wispRibbonCurve(cutPath([{ x: 0, y: 0 }, { x: 8, y: 0 }], 8), 8), 0.8);
    for (let frame = 0; frame < 40; frame++) {
      const bolt = wispBolt(points, 0.5, frame, wispSeed(0), false);
      expect([bolt[0], bolt[1]]).toEqual([points[0], points[1]]);
      for (let i = 0; i < bolt.length; i += 2) {
        // A straight curve along x: the push is along y only.
        expect(bolt[i]).toBeCloseTo(points[i], 9);
        expect(Math.abs(bolt[i + 1] - points[i + 1])).toBeLessThanOrEqual(0.5 + 1e-9);
      }
    }
  });

  it('eases from one shape to the next over WISP_BOLT_PERIOD_FRAMES frames', () => {
    expect(WISP_BOLT_PERIOD_FRAMES).toBe(6);
    const seed = wispSeed(0);
    const at = (frame: number) => wispBoltOffset(3, frame, seed, false);
    // On a period's first frame it is that period's shape; halfway it is the
    // midpoint (smoothstep(0.5) = 0.5) of that shape and the next.
    expect(at(12 + 3)).toBeCloseTo((at(12) + at(18)) / 2, 9);
    // smoothstep(1/6) = 0.0740...
    const t = 1 / 6;
    expect(at(13)).toBeCloseTo(at(12) + (at(18) - at(12)) * t * t * (3 - 2 * t), 9);
  });
});

describe('the head', () => {
  it('flickers its dot between 0.45 and 0.75 cells every 3 frames', () => {
    const seed = wispSeed(0);
    for (let frame = 0; frame < 300; frame++) {
      const tip = wispTip(frame, seed, false, false);
      if (tip.flash) continue;
      expect(tip.dotRadius).toBeGreaterThanOrEqual(0.45);
      expect(tip.dotRadius).toBeLessThanOrEqual(0.75);
      if (frame % 3 !== 0) {
        const before = wispTip(frame - 1, seed, false, false);
        if (!before.flash) expect(tip.dotRadius).toBe(before.dotRadius);
      }
    }
  });

  it('rings in about 38% of the 9-frame slots: from 0.7 to 2.2 cells, fading, with a 3-frame flash', () => {
    const seed = wispSeed(3);
    let slotsWithRing = 0;
    const slots = 2000;
    for (let slot = 0; slot < slots; slot++) {
      const first = wispTip(slot * 9, seed, false, false);
      if (!first.ring) {
        for (let age = 0; age < 9; age++) expect(wispTip(slot * 9 + age, seed, false, false).ring).toBeNull();
        continue;
      }
      slotsWithRing++;
      for (let age = 0; age < 9; age++) {
        const tip = wispTip(slot * 9 + age, seed, false, false);
        expect(tip.ring?.radius).toBeCloseTo(0.7 + (age / 9) * 1.5, 9);
        expect(tip.ring?.alpha).toBeCloseTo(0.95 * (1 - age / 9), 9);
        expect(tip.flash).toBe(age < 3);
        if (age < 3) expect(tip.dotRadius).toBeCloseTo(0.95 - age * 0.12, 9);
        if (age < 3) expect(tip.dotBlur).toBe(2.2);
      }
    }
    expect(WISP_RING_CHANCE).toBe(0.38);
    expect(slotsWithRing / slots).toBeGreaterThan(0.33);
    expect(slotsWithRing / slots).toBeLessThan(0.43);
  });
});

describe('reduced motion', () => {
  it('holds the lightning still, fixes the dot at 0.6 cells and shows no ring', () => {
    const seed = wispSeed(1);
    const first = Array.from({ length: 12 }, (_, i) => wispBoltOffset(i, 0, seed, true));
    expect(first.slice(1).some((v) => v !== 0)).toBe(true);
    for (let frame = 0; frame < 200; frame++) {
      expect(Array.from({ length: 12 }, (_, i) => wispBoltOffset(i, frame, seed, true))).toEqual(first);
      for (const surged of [false, true]) {
        const tip = wispTip(frame, seed, surged, true);
        expect(tip.dotRadius).toBe(0.6);
        expect(tip.ring).toBeNull();
        expect(tip.flash).toBe(false);
        expect(tip.dotBlur).toBe(wispTip(0, seed, surged, true).dotBlur);
      }
    }
  });
});

describe('colors', () => {
  it('colors the core by speed: purple at x1, a whitish pink from x3 (the fastest stage) up and halfway between at x2', () => {
    expect(WISP_TRAIL_FAST_AT_MULTIPLIER).toBe(3);
    expect(wispTrailColor(1)).toBe('#b967ff');
    expect(wispTrailColor(0.5)).toBe('#b967ff');
    expect(wispTrailColor(3)).toBe(COLOR_WISP_TRAIL_FAST);
    expect(COLOR_WISP_TRAIL_FAST).toBe('#ffd6f5');
    expect(wispTrailColor(8)).toBe('#ffd6f5');
    // (0xb9 + 0xff) / 2 = 0xdc, (0x67 + 0xd6) / 2 ≈ 0x9f, (0xff + 0xf5) / 2 = 0xfa
    expect(wispTrailColor(2)).toBe('#dc9ffa');
  });

  it('on level 0, glows in the core\'s color, blurs the core purple, rings whitish pink and blurs the dot white', () => {
    const core = wispTrailColor(2);
    expect(wispColors(core, 0)).toEqual({ core, glow: core, coreBlur: COLOR_WISP_HEAD, ring: COLOR_WISP_TRAIL_FAST, tipBlur: '#ffffff' });
    expect(wispBodyStyle(0)).toEqual({ glowWidth: 2.6, glowAlpha: 0.25, coreBlur: 1 });
  });

  it('on levels 1 and 2, glows, blurs and rings in the level\'s color, the core keeping the speed\'s', () => {
    const core = wispTrailColor(1.3);
    for (const [level, color] of [
      [1, COLOR_WISP_HEAD_SURGE_1],
      [2, COLOR_WISP_HEAD_SURGE_2],
    ] as const) {
      expect(wispHeadColor(level)).toBe(color);
      expect(wispColors(core, level)).toEqual({ core, glow: color, coreBlur: color, ring: color, tipBlur: color });
      expect(wispBodyStyle(level)).toEqual({ glowWidth: 3.0, glowAlpha: 0.4, coreBlur: 1.6 });
    }
    expect(wispHeadColor(0)).toBe(COLOR_WISP_HEAD);
  });
});

describe('blur without shadowBlur', () => {
  it('layers three halos for the core and for the dot, each wider and fainter than the one inside it', () => {
    for (const [scales, alphas] of [
      [
        [WISP_CORE_HALO_SCALE_1, WISP_CORE_HALO_SCALE_2, WISP_CORE_HALO_SCALE_3],
        [WISP_CORE_HALO_ALPHA_1, WISP_CORE_HALO_ALPHA_2, WISP_CORE_HALO_ALPHA_3],
      ],
      [
        [WISP_TIP_HALO_SCALE_1, WISP_TIP_HALO_SCALE_2, WISP_TIP_HALO_SCALE_3],
        [WISP_TIP_HALO_ALPHA_1, WISP_TIP_HALO_ALPHA_2, WISP_TIP_HALO_ALPHA_3],
      ],
    ]) {
      expect(scales[0]).toBeGreaterThan(0);
      expect(scales[1]).toBeGreaterThan(scales[0]);
      expect(scales[2]).toBeGreaterThan(scales[1]);
      expect(alphas[0]).toBeLessThanOrEqual(1);
      expect(alphas[1]).toBeLessThan(alphas[0]);
      expect(alphas[2]).toBeLessThan(alphas[1]);
      expect(alphas[2]).toBeGreaterThan(0);
    }
  });
  // How drawWisp() paints them is in wispDraw.test.ts.
});
