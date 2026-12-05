import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COLOR_WISP_BOLT,
  COLOR_WISP_TIP,
  RENDER_SCALE,
  WISP_BOLT_ALPHA,
  WISP_BOLT_WIDTH_CELLS,
  WISP_CORE_ALPHA,
  WISP_CORE_WIDTH_CELLS,
  WISP_RING_WIDTH_CELLS,
} from '../config';
import type { WispSurgeLevel } from '../core/wispSurge';
import { Renderer, type WispDraw } from './renderer';
import { wispBodyStyle, wispColors, wispSeed, wispTip, wispTrailColor, wispTrailCurve } from './wispShape';

// drawWisp() as the canvas sees it: every stroke() and fill() with the
// state it was drawn in and the whole path it painted, recorded by a
// stand-in 2D context.

// One call that built the path, since the last beginPath().
type PathOp =
  | { op: 'moveTo' | 'lineTo'; x: number; y: number }
  | { op: 'arc'; x: number; y: number; r: number; start: number; end: number };

interface Paint {
  kind: 'stroke' | 'fill';
  style: string;
  alpha: number;
  lineWidth: number;
  // Everything added to the path since the last beginPath(), in order.
  path: PathOp[];
}

interface DrawState {
  globalAlpha: number;
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  shadowBlur: number;
  shadowColor: string;
}

class RecordingContext {
  readonly paints: Paint[] = [];
  readonly shadowBlurs: number[] = [];
  readonly shadowColors: string[] = [];
  private state: DrawState = {
    globalAlpha: 1,
    strokeStyle: '#000000',
    fillStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowBlur: 0,
    shadowColor: 'rgba(0, 0, 0, 0)',
  };
  private readonly stack: DrawState[] = [];
  private path: PathOp[] = [];

  get globalAlpha(): number { return this.state.globalAlpha; }
  set globalAlpha(v: number) { this.state.globalAlpha = v; }
  get strokeStyle(): string { return this.state.strokeStyle; }
  set strokeStyle(v: string) { this.state.strokeStyle = v; }
  get fillStyle(): string { return this.state.fillStyle; }
  set fillStyle(v: string) { this.state.fillStyle = v; }
  get lineWidth(): number { return this.state.lineWidth; }
  set lineWidth(v: number) { this.state.lineWidth = v; }
  get lineCap(): string { return this.state.lineCap; }
  set lineCap(v: string) { this.state.lineCap = v; }
  get lineJoin(): string { return this.state.lineJoin; }
  set lineJoin(v: string) { this.state.lineJoin = v; }
  get shadowBlur(): number { return this.state.shadowBlur; }
  set shadowBlur(v: number) {
    this.shadowBlurs.push(v);
    this.state.shadowBlur = v;
  }
  get shadowColor(): string { return this.state.shadowColor; }
  set shadowColor(v: string) {
    this.shadowColors.push(v);
    this.state.shadowColor = v;
  }

  save(): void { this.stack.push({ ...this.state }); }
  restore(): void { this.state = this.stack.pop() ?? this.state; }
  beginPath(): void { this.path = []; }
  moveTo(x: number, y: number): void { this.path.push({ op: 'moveTo', x, y }); }
  lineTo(x: number, y: number): void { this.path.push({ op: 'lineTo', x, y }); }
  arc(x: number, y: number, r: number, start: number, end: number): void {
    this.path.push({ op: 'arc', x, y, r, start, end });
  }
  stroke(): void { this.record('stroke', this.state.strokeStyle); }
  fill(): void { this.record('fill', this.state.fillStyle); }
  // Used only by the constructor (the DPR scale and the cached background).
  scale(): void {}
  fillRect(): void {}

  private record(kind: Paint['kind'], style: string): void {
    this.paints.push({
      kind,
      style,
      alpha: this.state.globalAlpha,
      lineWidth: this.state.lineWidth,
      path: this.path.map((op) => ({ ...op })),
    });
  }
}

function fakeCanvas(ctx: RecordingContext): HTMLCanvasElement {
  return { width: 0, height: 0, getContext: () => ctx } as unknown as HTMLCanvasElement;
}

// The private parts of the renderer this test drives directly.
interface RendererInternals {
  frameCount: number;
  drawWisp(wisp: WispDraw, index: number): void;
}

const S = RENDER_SCALE;
// The halos' numbers, inside out (not read from config.ts, so a changed
// constant fails here too).
const CORE_HALO = [
  { scale: 0.6, alpha: 0.22 },
  { scale: 1.2, alpha: 0.12 },
  { scale: 2.0, alpha: 0.06 },
];
const TIP_HALO = [
  { scale: 0.3, alpha: 0.22 },
  { scale: 0.6, alpha: 0.12 },
  { scale: 1.0, alpha: 0.06 },
];

// A short trail, head first; without a path the ribbon joins these cells'
// centers, so the head dot sits on the first one.
const TRAIL = [
  { x: 40, y: 30 },
  { x: 39, y: 30 },
  { x: 38, y: 31 },
  { x: 37, y: 31 },
  { x: 36, y: 32 },
];
const SPEED = 1.5;
const HEAD_X = (TRAIL[0].x + 0.5) * S;
const HEAD_Y = (TRAIL[0].y + 0.5) * S;

let ctx: RecordingContext;

beforeEach(() => {
  vi.stubGlobal('window', { devicePixelRatio: 2 });
  vi.stubGlobal('document', { createElement: () => fakeCanvas(new RecordingContext()) });
  ctx = new RecordingContext();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// Draws one Wisp (index 0) at `frame` and returns what drawWisp() painted.
function drawOne(level: WispSurgeLevel, frame: number): Paint[] {
  const renderer = new Renderer(fakeCanvas(ctx)) as unknown as RendererInternals;
  renderer.frameCount = frame;
  const before = ctx.paints.length;
  renderer.drawWisp({ trail: TRAIL, speedMultiplier: SPEED, surgeLevel: level }, 0);
  return ctx.paints.slice(before);
}

// The path a paint should cover:
// - 'ribbon': the ribbon's curve through TRAIL and nothing else;
// - 'line': one open polyline (the lightning, whose zigzag is not checked here);
// - a circle: that one full circle (center and radius in px) and nothing else.
type WantPath = 'ribbon' | 'line' | { x: number; y: number; r: number };

// One paint drawWisp() should make: a stroke's width and the path it covers.
interface Want {
  kind: Paint['kind'];
  style: string;
  alpha: number;
  lineWidth?: number;
  path: WantPath;
}

// What drawWisp() should paint at `level` and `frame`, in order.
function expected(level: WispSurgeLevel, frame: number): Want[] {
  const colors = wispColors(wispTrailColor(SPEED), level);
  const style = wispBodyStyle(level);
  const tip = wispTip(frame, wispSeed(0), level !== 0, false);
  const paints: Want[] = [
    { kind: 'stroke', style: colors.glow, alpha: style.glowAlpha, lineWidth: style.glowWidth * S, path: 'ribbon' },
    ...[...CORE_HALO].reverse().map((h) => ({
      kind: 'stroke' as const,
      style: colors.coreBlur,
      alpha: h.alpha,
      lineWidth: (WISP_CORE_WIDTH_CELLS + style.coreBlur * h.scale) * S,
      path: 'ribbon' as const,
    })),
    { kind: 'stroke', style: colors.core, alpha: WISP_CORE_ALPHA, lineWidth: WISP_CORE_WIDTH_CELLS * S, path: 'ribbon' },
    { kind: 'stroke', style: COLOR_WISP_BOLT, alpha: WISP_BOLT_ALPHA, lineWidth: WISP_BOLT_WIDTH_CELLS * S, path: 'line' },
  ];
  if (tip.ring) {
    paints.push({
      kind: 'stroke',
      style: colors.ring,
      alpha: tip.ring.alpha,
      lineWidth: WISP_RING_WIDTH_CELLS * S,
      path: { x: HEAD_X, y: HEAD_Y, r: tip.ring.radius * S },
    });
  }
  for (const h of [...TIP_HALO].reverse()) {
    paints.push({
      kind: 'fill',
      style: colors.tipBlur,
      alpha: h.alpha,
      path: { x: HEAD_X, y: HEAD_Y, r: (tip.dotRadius + tip.dotBlur * h.scale) * S },
    });
  }
  paints.push({
    kind: 'fill',
    style: COLOR_WISP_TIP,
    alpha: 1,
    path: { x: HEAD_X, y: HEAD_Y, r: tip.dotRadius * S },
  });
  return paints;
}

// The ribbon's path in px: a moveTo() to the curve's first point, then a
// lineTo() to each of the others (cell centers, as the renderer places them).
function ribbonPath(): Array<{ op: 'moveTo' | 'lineTo'; x: number; y: number }> {
  const curve = wispTrailCurve(TRAIL);
  const ops: Array<{ op: 'moveTo' | 'lineTo'; x: number; y: number }> = [];
  for (let i = 0; i < curve.length; i += 2) {
    ops.push({ op: i === 0 ? 'moveTo' : 'lineTo', x: (curve[i] + 0.5) * S, y: (curve[i + 1] + 0.5) * S });
  }
  return ops;
}

function expectPath(actual: PathOp[], want: WantPath, label: string): void {
  if (want === 'ribbon') {
    const ribbon = ribbonPath();
    expect(actual.map((op) => op.op), `${label}: the ribbon's calls`).toEqual(ribbon.map((op) => op.op));
    actual.forEach((op, j) => {
      expect(op.x, `${label}: point ${j}`).toBeCloseTo(ribbon[j].x, 10);
      expect(op.y, `${label}: point ${j}`).toBeCloseTo(ribbon[j].y, 10);
    });
  } else if (want === 'line') {
    const ops = actual.map((op) => op.op);
    expect(ops.length, `${label}: a line of two points or more`).toBeGreaterThanOrEqual(2);
    expect(ops, `${label}: one moveTo(), then lineTo()s only`).toEqual(['moveTo', ...ops.slice(1).map(() => 'lineTo')]);
  } else {
    expect(actual.map((op) => op.op), `${label}: one circle and nothing else`).toEqual(['arc']);
    const arc = actual[0] as Extract<PathOp, { op: 'arc' }>;
    expect(arc.x, `${label}: center x`).toBeCloseTo(want.x, 10);
    expect(arc.y, `${label}: center y`).toBeCloseTo(want.y, 10);
    expect(arc.r, `${label}: radius`).toBeCloseTo(want.r, 10);
    expect(arc.start, `${label}: a full circle`).toBe(0);
    expect(arc.end, `${label}: a full circle`).toBeCloseTo(Math.PI * 2, 10);
  }
}

function expectPaints(actual: Paint[], want: Want[]): void {
  expect(actual.map((p) => `${p.kind} ${p.style}`)).toEqual(want.map((p) => `${p.kind} ${p.style}`));
  actual.forEach((p, i) => {
    const w = want[i];
    expect(p.alpha, `paint ${i}'s opacity`).toBeCloseTo(w.alpha, 10);
    if (w.lineWidth !== undefined) expect(p.lineWidth, `paint ${i}'s width`).toBeCloseTo(w.lineWidth, 10);
    expectPath(p.path, w.path, `paint ${i}'s path`);
  });
}

// Frames of the head's usual flicker and of its flash, with and without a
// ring, for a level's tip (the ring and the flash come and go by frame).
function framesFor(level: WispSurgeLevel): number[] {
  const tips = Array.from({ length: 600 }, (_, frame) => ({ frame, tip: wispTip(frame, wispSeed(0), level !== 0, false) }));
  const pick = (ok: (t: (typeof tips)[number]['tip']) => boolean): number => {
    const found = tips.find((t) => ok(t.tip));
    expect(found, 'a frame for each case').toBeDefined();
    return found!.frame;
  };
  return [
    pick((t) => !t.flash && t.ring === null),
    pick((t) => !t.flash && t.ring !== null),
    pick((t) => t.flash),
  ];
}

describe('drawWisp() blurs without shadowBlur', () => {
  it('never sets a blur filter or its color', () => {
    for (const level of [0, 1, 2] as const) {
      for (const frame of framesFor(level)) drawOne(level, frame);
    }
    expect(ctx.paints.length).toBeGreaterThan(0);
    expect(ctx.shadowBlurs.filter((v) => v > 0)).toEqual([]);
    expect(ctx.shadowColors).toEqual([]);
  });

  for (const level of [0, 1, 2] as const) {
    it(`paints, at level ${level}, the glow, the core's blur in three strokes, the core, the lightning, the ring if any, the dot's blur in three circles and the dot`, () => {
      for (const frame of framesFor(level)) {
        expectPaints(drawOne(level, frame), expected(level, frame));
      }
    });
  }

  it("widens the core's blur with the level's blur", () => {
    const frame = framesFor(0)[0];
    const haloWidths = (level: WispSurgeLevel): number[] =>
      drawOne(level, frame)
        .slice(1, 4)
        .map((p) => p.lineWidth);
    const widths = [haloWidths(0), haloWidths(1), haloWidths(2)];
    for (const level of [0, 1, 2] as const) {
      const blur = wispBodyStyle(level).coreBlur;
      expect(widths[level]).toEqual([2.0, 1.2, 0.6].map((k) => expect.closeTo((WISP_CORE_WIDTH_CELLS + blur * k) * S, 10)));
    }
    expect(wispBodyStyle(1).coreBlur).toBeGreaterThan(wispBodyStyle(0).coreBlur);
    widths[0].forEach((w, i) => expect(widths[1][i]).toBeGreaterThan(w));
    expect(widths[2]).toEqual(widths[1]);
  });
});
