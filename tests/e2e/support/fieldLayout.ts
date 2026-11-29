// The field's on-screen box checked against the space the page gives it,
// measured on the same page. The HUD row's height depends on the fonts the
// machine has, so a fixed box in px would only hold on one machine; the
// relations below hold on any.
//
// #game-root stacks #hud-row over the field with a flex `gap`, centered both
// ways. The field is the largest 4:3 box that fits in what is left of
// #game-root below the HUD row and the gap, its width and height each
// rounded down to whole px.
import { expect, type Page } from '@playwright/test';

/** The field's (#game-canvas) on-screen box, in CSS px. */
export interface FieldBox {
  width: number;
  height: number;
  left: number;
  top: number;
}

/** The field's aspect ratio by design (640x480 is 4:3). */
const FIELD_ASPECT_W = 4;
const FIELD_ASPECT_H = 3;
/** Rounding allowance: the size is rounded down, centering leaves half-px and offsetHeight is whole px. */
const ROUNDING_PX = 1;

/**
 * Checks that the field fills the space #game-root has below the HUD row as
 * the largest 4:3 box that fits and, with `position`, that it is centered in
 * #game-root (across; and down, as a group with the HUD row) with exactly the
 * gap between the HUD row and the field. Returns the field's box so a test
 * can compare it with the box at another moment or in another language.
 */
export async function expectFieldFitsGameRoot(page: Page, options: { position: boolean }): Promise<FieldBox> {
  const m = await page.evaluate(() => {
    const root = document.getElementById('game-root')!;
    const hudRow = document.getElementById('hud-row')!;
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    };
    return {
      root: { ...box(root), clientWidth: root.clientWidth, clientHeight: root.clientHeight, rowGap: parseFloat(getComputedStyle(root).rowGap) },
      hudRow: { ...box(hudRow), offsetHeight: hudRow.offsetHeight },
      field: box(document.getElementById('game-canvas')!),
    };
  });
  const gap = m.root.rowGap;
  expect(Number.isFinite(gap), 'the gap of #game-root').toBe(true);
  const availW = m.root.clientWidth;
  const availH = m.root.clientHeight - m.hudRow.offsetHeight - gap;
  const fitW = Math.min(availW, (availH * FIELD_ASPECT_W) / FIELD_ASPECT_H);
  const fitH = Math.min(availH, (availW * FIELD_ASPECT_H) / FIELD_ASPECT_W);
  const { width: w, height: h } = m.field;
  const sizes = `field ${w}x${h}, available ${availW}x${availH}, largest 4:3 fit ${fitW}x${fitH}`;
  expect(Math.abs(w - fitW), `width: ${sizes}`).toBeLessThanOrEqual(ROUNDING_PX);
  expect(Math.abs(h - fitH), `height: ${sizes}`).toBeLessThanOrEqual(ROUNDING_PX);
  expect(w, `width: ${sizes}`).toBeLessThanOrEqual(availW);
  expect(h, `height: ${sizes}`).toBeLessThanOrEqual(availH);
  if (options.position) {
    const leftSpace = m.field.left - m.root.left;
    const rightSpace = m.root.right - m.field.right;
    expect(Math.abs(leftSpace - rightSpace), `centered across: ${leftSpace} left, ${rightSpace} right`).toBeLessThanOrEqual(ROUNDING_PX);
    const topSpace = m.hudRow.top - m.root.top;
    const bottomSpace = m.root.bottom - m.field.bottom;
    expect(Math.abs(topSpace - bottomSpace), `centered down: ${topSpace} above the HUD row, ${bottomSpace} below the field`).toBeLessThanOrEqual(ROUNDING_PX);
    const between = m.field.top - m.hudRow.bottom;
    expect(Math.abs(between - gap), `${between} between the HUD row and the field, gap ${gap}`).toBeLessThanOrEqual(ROUNDING_PX);
  }
  return { width: m.field.width, height: m.field.height, left: m.field.left, top: m.field.top };
}
