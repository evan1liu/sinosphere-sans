/**
 * Angle-aware smooth ink path rendering shared across SVG (GlyphSvg) and Canvas PNG cards.
 * - Gentle curves (turn angle < ~75°, cos >= 0.25) use midpoint quadratic Bézier smoothing
 *   so compact simplified curves (の, あ, 心, ㅇ, 愛) render smoothly without polygonal kinks.
 * - Deliberate sharp turns (like top-right corners of 日, 口, 国, ㄱ) preserve crisp corners.
 */

import type { Point, Stroke } from '$lib/types';

/** Canonical stroke weights on the 1000×1000 em-box (Option A: +15% thicker ink). */
export const STROKE_WIDTH = Object.freeze({
  STANDARD: 41, // Home grid, character modal hero, drawing pads, About specimen
  COMPACT: 48, // Write a Letter CJK glyphs & 10-hands results/replay grid
  SMALL: 51, // Write a Letter Latin glyphs & RunCard history thumbnails
});

const S_TAPER_NORM_10 = Math.pow(1 + Math.pow(10 / 40, 3.2), 0.42);

/**
 * Smooth single-continuum S-taper optical density-adaptive stroke width matching professional CJK typeface design:
 * - Single `C^\infty` curve `baseWidth * max(0.32, (32 / (k + 22))^0.24 * (1 + (k / 40)^3.2)^-0.42 * S_TAPER_NORM_10)`
 *   with zero piecewise cliff or kink at `k = 10`.
 * - Anchored at 10 strokes = 1.000x `baseWidth` so everyday 1–23 stroke glyphs stay flat and cohesive:
 *   一 1 -> 1.09x, 人 2 -> 1.08x, 內 4 -> 1.06x, 車 7 -> 1.03x, 氣 10 -> 1.00x,
 *   愛 13 -> 0.97x, 點 17 -> 0.93x, 鐘 20 -> 0.90x, 體 23 -> 0.87x.
 * - Ultra-dense complex characters taper cleanly so internal counters never collapse into solid ink blobs:
 *   鬱 29 -> 0.79x, 齉 36 -> 0.69x, 龘 48 -> 0.54x, 𰻞 56 -> 0.46x (58 -> 0.44x), 𪚥 64 -> 0.39x,
 *   reaching the `0.32x` floor at `k >= 74` (𱁬 84 -> 0.32x).
 */
export function adaptiveStrokeWidth(baseWidth: number, strokeCount: number): number {
  if (!Number.isFinite(baseWidth) || baseWidth <= 0) return baseWidth;
  if (!Number.isFinite(strokeCount) || strokeCount <= 0) return baseWidth;
  const k = Math.max(1, strokeCount);
  const gentle = Math.pow(32 / (k + 22), 0.24);
  const tail = Math.pow(1 + Math.pow(k / 40, 3.2), -0.42) * S_TAPER_NORM_10;
  return baseWidth * Math.max(0.32, gentle * tail);
}

export function isSmoothTurn(prev: Point, cur: Point, next: Point): boolean {
  const ax = cur[0] - prev[0];
  const ay = cur[1] - prev[1];
  const bx = next[0] - cur[0];
  const by = next[1] - cur[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-4 || lb < 1e-4) return false;
  return (ax * bx + ay * by) / (la * lb) >= 0.25;
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export function pointsToSmoothPath(pts: ReadonlyArray<Point> | null | undefined): string {
  if (!pts || pts.length === 0) return '';
  if (pts.length === 1) {
    const [x, y] = pts[0];
    return `M ${r1(x)} ${r1(y)} L ${r1(x + 1)} ${r1(y + 1)}`;
  }
  if (pts.length === 2) {
    return `M ${r1(pts[0][0])} ${r1(pts[0][1])} L ${r1(pts[1][0])} ${r1(pts[1][1])}`;
  }
  let d = `M ${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    if (isSmoothTurn(prev, cur, next)) {
      const mx = (cur[0] + next[0]) * 0.5;
      const my = (cur[1] + next[1]) * 0.5;
      d += ` Q ${r1(cur[0])} ${r1(cur[1])} ${r1(mx)} ${r1(my)}`;
    } else {
      d += ` L ${r1(cur[0])} ${r1(cur[1])}`;
    }
  }
  const last = pts[pts.length - 1];
  d += ` L ${r1(last[0])} ${r1(last[1])}`;
  return d;
}

export interface PathContext2D {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
}

export function traceSmoothStroke(
  ctx: PathContext2D,
  pts: Stroke | ReadonlyArray<Point> | null | undefined,
  mapX: (x: number) => number,
  mapY: (y: number) => number
): void {
  if (!pts || pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(mapX(pts[0][0]), mapY(pts[0][1]));
  if (pts.length === 2) {
    ctx.lineTo(mapX(pts[1][0]), mapY(pts[1][1]));
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
    const next = pts[i + 1];
    if (isSmoothTurn(prev, cur, next)) {
      ctx.quadraticCurveTo(
        mapX(cur[0]),
        mapY(cur[1]),
        mapX((cur[0] + next[0]) * 0.5),
        mapY((cur[1] + next[1]) * 0.5)
      );
    } else {
      ctx.lineTo(mapX(cur[0]), mapY(cur[1]));
    }
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(mapX(last[0]), mapY(last[1]));
}

export function orderStepColor(stepIdx: number, total: number, darkMode = false): string {
  if (total <= 1) return darkMode ? '#efe5d0' : '#161614';
  const ratio = stepIdx / (total - 1);
  if (darkMode) {
    const r = Math.round(239 + (227 - 239) * ratio);
    const g = Math.round(229 + (154 - 229) * ratio);
    const b = Math.round(208 + (84 - 208) * ratio);
    return `rgb(${r}, ${g}, ${b})`;
  }
  const r = Math.round(22 + (184 - 22) * ratio);
  const g = Math.round(22 + (55 - 22) * ratio);
  const b = Math.round(20 + (44 - 20) * ratio);
  return `rgb(${r}, ${g}, ${b})`;
}
