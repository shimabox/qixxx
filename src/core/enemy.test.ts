import { describe, it, expect } from 'vitest';
import { Wisp } from './enemy';
import { CLAIMED_FAST, Field, LINE, Point, UNCLAIMED } from './field';
import { WISP_HISTORY_LENGTH, WISP_PATH_POINTS_PER_VISIT, WISP_SPEED, WISP_TURN_JITTER } from '../config';
import { parseField, markerAt } from './fieldFixture';

/**
 * Builds a wide-open field (only the outer BORDER ring, no obstacles) with a
 * single 'W' marker placed at (startX, startY), so a Wisp can travel many
 * cells in a straight line without ever reflecting off a wall.
 */
function openField(width: number, height: number, startX: number, startY: number) {
  const rows: string[] = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) {
      if (x === 0 || x === width - 1 || y === 0 || y === height - 1) {
        row += '#';
      } else if (x === startX && y === startY) {
        row += 'W';
      } else {
        row += '.';
      }
    }
    rows.push(row);
  }
  return parseField(rows.join('\n'));
}

/**
 * Reproduces the documented movement model (docs/plan.md §4.3 / enemy.ts
 * header): a continuous position that advances by WISP_SPEED per tick along
 * a fixed heading, snapped to the nearest grid cell. Computes the exact,
 * head-first sequence of *distinct* cells a straight-line (zero jitter, zero
 * vertical component) Wisp should have recorded after `ticks` updates,
 * independent of Wisp's own internal history bookkeeping.
 */
function expectedDistinctTrail(start: Point, ticks: number): Point[] {
  const distinct: Point[] = [{ ...start }];
  let x = start.x;
  for (let t = 0; t < ticks; t++) {
    x += WISP_SPEED;
    const cell = { x: Math.round(x), y: start.y };
    const last = distinct[distinct.length - 1];
    if (cell.x !== last.x || cell.y !== last.y) {
      distinct.push(cell);
    }
  }
  return distinct;
}

describe('Wisp', () => {
  it('never leaves UNCLAIMED territory, reflecting off walls with a deterministic rng', () => {
    const parsed = parseField(`
      ########
      #......#
      #......#
      #..W...#
      #......#
      ########
    `);
    const start = markerAt(parsed, 'W');
    // Deterministic rng: 0.5 => zero heading jitter ((0.5*2-1) * JITTER = 0),
    // so the only direction changes come from wall reflections. Heading
    // straight along +x (angle 0) drives it directly into the right wall.
    const rng = () => 0.5;
    const wisp = new Wisp(start, rng, 0);

    for (let tick = 0; tick < 500; tick++) {
      wisp.update(parsed.field);
      const pos = wisp.getPosition();
      expect(parsed.field.isInBounds(pos)).toBe(true);
      expect(parsed.field.get(pos)).toBe(UNCLAIMED);
    }
  });

  it('never leaves UNCLAIMED territory when jitter is applied every tick (deterministic rng sequence)', () => {
    const parsed = parseField(`
      ##########
      #........#
      #........#
      #....W...#
      #........#
      #........#
      ##########
    `);
    const start = markerAt(parsed, 'W');
    // A simple deterministic pseudo-random sequence (not Math.random) so the
    // test is reproducible while still exercising varied jitter each tick.
    let seed = 1;
    const rng = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const wisp = new Wisp(start, rng);

    for (let tick = 0; tick < 1000; tick++) {
      wisp.update(parsed.field);
      const pos = wisp.getPosition();
      expect(parsed.field.isInBounds(pos)).toBe(true);
      expect(parsed.field.get(pos)).toBe(UNCLAIMED);
    }
  });

  it('records only distinct cells (not per-tick samples), capped at WISP_HISTORY_LENGTH, once the head has crossed many cells', () => {
    const parsed = openField(40, 5, 2, 2);
    const start = markerAt(parsed, 'W');
    // Deterministic rng: 0.5 => zero heading jitter; heading straight along
    // +x (angle 0) makes the trail-cell sequence exactly predictable.
    const wisp = new Wisp(start, () => 0.5, 0);

    expect(wisp.getTrail()).toEqual([start]);

    const ticks = 60; // 60 * WISP_SPEED (0.3) = 18 cells travelled, well over the cap
    for (let tick = 0; tick < ticks; tick++) {
      wisp.update(parsed.field);
    }

    const allDistinct = expectedDistinctTrail(start, ticks);
    expect(allDistinct.length).toBeGreaterThan(WISP_HISTORY_LENGTH);
    const expectedTrail = allDistinct.slice(-WISP_HISTORY_LENGTH).reverse();

    const trail = wisp.getTrail();
    expect(trail.length).toBe(WISP_HISTORY_LENGTH);
    expect(trail).toEqual(expectedTrail);
    expect(trail[0]).toEqual(wisp.getPosition());
  });

  it('records exactly the distinct cells traversed so far when still under the history cap', () => {
    const parsed = openField(40, 5, 2, 2);
    const start = markerAt(parsed, 'W');
    const wisp = new Wisp(start, () => 0.5, 0);

    const ticks = 15; // 15 * WISP_SPEED (0.3) = 4.5 cells travelled, under the cap
    for (let tick = 0; tick < ticks; tick++) {
      wisp.update(parsed.field);
    }

    const expectedTrail = expectedDistinctTrail(start, ticks).reverse();
    expect(expectedTrail.length).toBeLessThan(WISP_HISTORY_LENGTH);

    const trail = wisp.getTrail();
    expect(trail).toEqual(expectedTrail);
    expect(trail[0]).toEqual(wisp.getPosition());
  });

  it('getTrailRef() returns the same content as getTrail() (a non-cloning reference)', () => {
    const parsed = openField(40, 5, 2, 2);
    const start = markerAt(parsed, 'W');
    const wisp = new Wisp(start, () => 0.5, 0);

    for (let tick = 0; tick < 15; tick++) {
      wisp.update(parsed.field);
    }

    expect(wisp.getTrailRef()).toEqual(wisp.getTrail());
    // It's a reference to the live internal history, not a fresh clone each
    // call: two calls in the same tick return the exact same array object.
    expect(wisp.getTrailRef()).toBe(wisp.getTrailRef());
  });

  it('does not tunnel through a one-cell-wide wall at the debug panel\'s max speed multiplier', () => {
    // Two chambers separated by a single-column wall at x=7. WISP_SPEED
    // (0.3) times a x15 multiplier (src/debug/panel.ts
    // RANGES.wispSpeedMultiplier.max) advances the head 4.5 cells in a
    // single tick — enough that a destination-only check (the pre-sweep
    // implementation) would land past the wall without ever sampling it:
    // round(5 + 4.5) = 10, deep in the right-hand chamber, while the wall
    // itself sits at x=7. tryStep's sweep must catch the wall among its
    // intermediate samples and reject the step, so the head can never
    // appear on the far side no matter how many ticks run.
    const parsed = parseField(`
      ##############
      #......#.....#
      #......#.....#
      #......#.....#
      #....W.#.....#
      #......#.....#
      #......#.....#
      #......#.....#
      ##############
    `);
    const start = markerAt(parsed, 'W');
    // Deterministic rng: 0.5 => zero heading jitter; heading straight along
    // +x (angle 0) drives it directly at the wall every tick it can.
    const rng = () => 0.5;
    const DEBUG_PANEL_MAX_SPEED_MULTIPLIER = 15; // src/debug/panel.ts RANGES.wispSpeedMultiplier.max
    const wisp = new Wisp(start, rng, 0, DEBUG_PANEL_MAX_SPEED_MULTIPLIER);

    for (let tick = 0; tick < 300; tick++) {
      wisp.update(parsed.field);
      const pos = wisp.getPosition();
      expect(parsed.field.get(pos)).toBe(UNCLAIMED);
      // Never crosses into the right-hand chamber (wall column is x=7).
      expect(pos.x).toBeLessThan(7);
    }
  });

  it('never leaves UNCLAIMED territory at the debug panel\'s max speed multiplier, with jitter applied every tick (deterministic rng sequence)', () => {
    // Same field/rng shape as the "jitter every tick" test above, but at
    // the debug panel's most extreme speed multiplier — the high-speed
    // analogue of that invariant, now backed by tryStep's swept move check
    // instead of a single destination-cell lookup.
    const parsed = parseField(`
      ##########
      #........#
      #........#
      #....W...#
      #........#
      #........#
      ##########
    `);
    const start = markerAt(parsed, 'W');
    let seed = 1;
    const rng = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const DEBUG_PANEL_MAX_SPEED_MULTIPLIER = 15; // src/debug/panel.ts RANGES.wispSpeedMultiplier.max
    const wisp = new Wisp(start, rng, undefined, DEBUG_PANEL_MAX_SPEED_MULTIPLIER);

    for (let tick = 0; tick < 1000; tick++) {
      wisp.update(parsed.field);
      const pos = wisp.getPosition();
      expect(parsed.field.isInBounds(pos)).toBe(true);
      expect(parsed.field.get(pos)).toBe(UNCLAIMED);
    }
  });

  it('does not treat an in-progress LINE cell as a wall: the head walks straight onto and across it', () => {
    const parsed = parseField(`
      ########
      #......#
      #.WLL..#
      #......#
      ########
    `);
    const start = markerAt(parsed, 'W');
    const wisp = new Wisp(start, () => 0.5, 0); // heading straight along +x

    for (let tick = 0; tick < 12; tick++) {
      wisp.update(parsed.field);
    }

    // With WISP_SPEED = 0.3, 12 ticks advance the head 3.6 cells to the
    // right, i.e. onto/through the two LINE cells without reflecting.
    expect(wisp.getPosition()).toEqual({ x: start.x + 4, y: start.y });
  });
});

// The movement as it was before the Wisp kept its exact path: the same
// heading jitter, swept step and reflections (enemy.ts's update()/tryStep()),
// tracking only `pos`, `angle` and the distinct-cell history. The record of
// the exact path must leave all of these as they were.
class ReferenceWisp {
  pos: { x: number; y: number };
  angle: number;
  history: Point[];
  constructor(
    start: Point,
    private readonly rng: () => number,
    initialAngle: number | undefined,
    private readonly speed: number
  ) {
    this.pos = { x: start.x, y: start.y };
    this.angle = initialAngle ?? rng() * Math.PI * 2;
    this.history = [{ x: Math.round(start.x), y: Math.round(start.y) }];
  }
  update(field: Field): void {
    this.angle += (this.rng() * 2 - 1) * WISP_TURN_JITTER;
    const dx = Math.cos(this.angle) * WISP_SPEED * this.speed;
    const dy = Math.sin(this.angle) * WISP_SPEED * this.speed;
    const step = this.tryStep(field, dx, dy) ?? this.tryStep(field, -dx, dy) ?? this.tryStep(field, dx, -dy) ?? this.tryStep(field, -dx, -dy);
    if (step) {
      this.pos = { x: step.x, y: step.y };
      this.angle = step.angle;
    }
    const cx = Math.round(this.pos.x);
    const cy = Math.round(this.pos.y);
    if (this.history[0].x !== cx || this.history[0].y !== cy) {
      this.history.unshift({ x: cx, y: cy });
      if (this.history.length > WISP_HISTORY_LENGTH) this.history.length = WISP_HISTORY_LENGTH;
    }
  }
  private tryStep(field: Field, dx: number, dy: number) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 0.5));
    for (let i = 1; i <= steps; i++) {
      const state = field.getAt(Math.round(this.pos.x + (dx * i) / steps), Math.round(this.pos.y + (dy * i) / steps));
      if (state !== UNCLAIMED && state !== LINE) return null;
    }
    return { x: this.pos.x + dx, y: this.pos.y + dy, angle: Math.atan2(dy, dx) };
  }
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

/** Every trail cell has a recorded point that rounds into it, within the points that belong to the trail. */
function expectEveryTrailCellHasAPoint(wisp: Wisp, label: string): void {
  const path = wisp.getPathRef();
  const onTrail = path.slice(0, wisp.getPathOnTrailCount());
  for (const cell of wisp.getTrail()) {
    const found = onTrail.some((p) => Math.round(p.x) === cell.x && Math.round(p.y) === cell.y);
    expect(found, `${label}: cell ${cell.x},${cell.y}`).toBe(true);
  }
}

describe('Wisp path record (getPathRef)', () => {
  const MAX_POINTS = (WISP_HISTORY_LENGTH + 1) * WISP_PATH_POINTS_PER_VISIT;

  const CASES = [
    { name: 'a wide field', field: () => boxField(80, 60, { x0: 1, y0: 1, x1: 78, y1: 58 }), start: { x: 40, y: 30 } },
    { name: 'a 12 x 6 pen', field: () => boxField(30, 20, { x0: 5, y0: 5, x1: 16, y1: 10 }), start: { x: 10, y: 7 } },
    { name: 'a one-cell-wide corridor', field: () => boxField(50, 9, { x0: 1, y0: 4, x1: 48, y1: 4 }), start: { x: 25, y: 4 } },
  ];
  const SPEEDS = [0.7, 1, 3, 3.9];

  for (const c of CASES) {
    for (const speed of SPEEDS) {
      it(`leaves the movement as it was, keeps a point in every trail cell and stays within its cap: ${c.name}, x${speed}`, () => {
        const field = c.field();
        const wisp = new Wisp(c.start, lcg(17), undefined, speed);
        const reference = new ReferenceWisp(c.start, lcg(17), undefined, speed);
        for (let tick = 0; tick < 2000; tick++) {
          wisp.update(field);
          reference.update(field);
          expect(wisp.getPosition()).toEqual({ x: Math.round(reference.pos.x), y: Math.round(reference.pos.y) });
          expect(wisp.getTrail()).toEqual(reference.history);
          const path = wisp.getPathRef();
          expect(path[0]).toEqual(reference.pos);
          expect(path.length).toBeLessThanOrEqual(MAX_POINTS);
          expect(wisp.getPathOnTrailCount()).toBeLessThanOrEqual(path.length);
          if (tick % 50 === 0) expectEveryTrailCellHasAPoint(wisp, `tick ${tick}`);
        }
        expectEveryTrailCellHasAPoint(wisp, 'end');
      });
    }
  }

  it('starts with the start position alone', () => {
    const wisp = new Wisp({ x: 20, y: 20 }, () => 0.5, 0);
    expect(wisp.getPathRef()).toEqual([{ x: 20, y: 20 }]);
    expect(wisp.getPathOnTrailCount()).toBe(1);
  });

  it('adds nothing on a tick that leaves the head where it was', () => {
    // At x0 every step lands where it started.
    const field = boxField(5, 5, { x0: 1, y0: 1, x1: 3, y1: 3 });
    const wisp = new Wisp({ x: 2, y: 2 }, lcg(3), undefined, 0);
    for (let tick = 0; tick < 20; tick++) wisp.update(field);
    expect(wisp.getPathRef()).toEqual([{ x: 2, y: 2 }]);
  });

  it('keeps each visit\'s entry point and its latest points, WISP_PATH_POINTS_PER_VISIT at most', () => {
    expect(WISP_PATH_POINTS_PER_VISIT).toBe(8);
    // Straight along +x at x0.1: 0.03 cells a tick, ~33 ticks per cell.
    const field = boxField(40, 9, { x0: 1, y0: 1, x1: 38, y1: 7 });
    const wisp = new Wisp({ x: 5, y: 4 }, () => 0.5, 0, 0.1);
    const xs: number[] = [5];
    for (let tick = 0; tick < 25; tick++) {
      wisp.update(field);
      xs.push(5 + (tick + 1) * 0.03);
    }
    // Ticks 1-16 are in cell 5 (x < 5.5), ticks 17-25 in cell 6.
    const inCell5 = xs.filter((x) => Math.round(x) === 5);
    const inCell6 = xs.filter((x) => Math.round(x) === 6);
    const path = wisp.getPathRef().map((p) => p.x);
    const want = [
      ...inCell6.slice(-7).reverse(),
      inCell6[0],
      ...inCell5.slice(-7).reverse(),
      inCell5[0],
    ];
    expect(path).toHaveLength(16);
    path.forEach((x, i) => expect(x).toBeCloseTo(want[i], 9));
    expect(wisp.getPathOnTrailCount()).toBe(16);
  });

  it('keeps the visit that last left the trail, beyond getPathOnTrailCount(), and drops older ones', () => {
    const field = boxField(80, 9, { x0: 1, y0: 1, x1: 78, y1: 7 });
    const wisp = new Wisp({ x: 5, y: 4 }, () => 0.5, 0);
    for (let tick = 0; tick < 60; tick++) wisp.update(field);
    const trail = wisp.getTrail();
    expect(trail).toHaveLength(WISP_HISTORY_LENGTH);
    const path = wisp.getPathRef();
    const onTrail = wisp.getPathOnTrailCount();
    expect(onTrail).toBeLessThan(path.length);
    const tailCell = trail[trail.length - 1];
    // The rest is the one cell just behind the trail's last cell.
    for (const p of path.slice(onTrail)) {
      expect(Math.round(p.x)).toBe(tailCell.x - 1);
      expect(Math.round(p.y)).toBe(tailCell.y);
    }
  });

  it('keeps a point in all 10 trail cells of a one-cell-wide corridor crossed at 0.03 cells a tick on EASY (x0.7)', () => {
    // Heading nearly straight across the corridor: cos(angle) * 0.3 * 0.7 = 0.03.
    const speed = 0.7;
    const angle = Math.acos(0.03 / (WISP_SPEED * speed));
    const field = boxField(60, 9, { x0: 1, y0: 4, x1: 58, y1: 4 });
    const wisp = new Wisp({ x: 3, y: 4 }, () => 0.5, angle, speed);
    for (let tick = 0; tick < 300; tick++) wisp.update(field);
    expect(wisp.getTrail()).toHaveLength(10);
    expectEveryTrailCellHasAPoint(wisp, 'corridor');
    expect(wisp.getPathRef().length).toBeLessThanOrEqual(MAX_POINTS);
  });
});
