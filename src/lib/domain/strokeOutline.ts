/**
 * Angle-aware stroke smoothing and centerline-to-outline contour expansion
 * for TrueType (.ttf) glyph generation.
 */
import type { Point, Stroke } from '$lib/types';
import { isPeriodicSmooth, isSmoothTurn } from './strokePath';

export const FONT_UNITS_PER_EM = 1000;
export const FONT_ASCENDER = 880;
export const FONT_DESCENDER = -120;
export const DEFAULT_HALF_WIDTH = 25;

const S = Math.SQRT1_2;
const COORD_LIM = 10000;
const DOT_OCT: ReadonlyArray<[number, number]> = [
  [1, 0], [S, -S], [0, -1], [-S, -S], [-1, 0], [-S, S], [0, 1], [S, S],
];
const clampCoord = (v: number): number => (v < -COORD_LIM ? -COORD_LIM : v > COORD_LIM ? COORD_LIM : v);

export function smoothStrokePoints(rawPts: ReadonlyArray<Point> | null | undefined): Stroke {
  if (!Array.isArray(rawPts) || rawPts.length === 0) return [];
  const pts: Stroke = [];
  for (let i = 0; i < rawPts.length; i++) {
    const p = rawPts[i];
    if (!p || p.length < 2) continue;
    const x = Number(p[0]), y = Number(p[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const cx = clampCoord(x), cy = clampCoord(y);
    if (pts.length && Math.hypot(cx - pts[pts.length - 1][0], cy - pts[pts.length - 1][1]) < 0.25) continue;
    pts.push([cx, cy]);
  }
  if (pts.length <= 2) return pts;

  if (isPeriodicSmooth(pts)) {
    const m = pts.length - 1;
    const startX = (pts[m - 1][0] + pts[0][0]) * 0.5;
    const startY = (pts[m - 1][1] + pts[0][1]) * 0.5;
    const out: Stroke = [[startX, startY]];
    let cx = startX, cy = startY;
    for (let i = 0; i < m; i++) {
      const prev = i === 0 ? pts[m - 1] : pts[i - 1];
      const cur = pts[i];
      const next = i === m - 1 ? pts[0] : pts[i + 1];
      if (isSmoothTurn(prev, cur, next)) {
        const mx = (cur[0] + next[0]) * 0.5, my = (cur[1] + next[1]) * 0.5;
        const dev = Math.hypot(cur[0] - (cx + mx) * 0.5, cur[1] - (cy + my) * 0.5);
        const steps = dev < 1.5 ? 1 : Math.min(6, Math.max(2, Math.ceil(Math.sqrt(dev / 3))));
        for (let k = 1; k <= steps; k++) {
          const t = k / steps, mt = 1 - t;
          out.push([mt * mt * cx + 2 * mt * t * cur[0] + t * t * mx, mt * mt * cy + 2 * mt * t * cur[1] + t * t * my]);
        }
        cx = mx; cy = my;
      } else {
        out.push([cur[0], cur[1]]);
        cx = cur[0]; cy = cur[1];
      }
    }
    if (Math.hypot(startX - cx, startY - cy) >= 0.25) out.push([startX, startY]);
    return out;
  }

  const out: Stroke = [pts[0]];
  let cx = pts[0][0], cy = pts[0][1];
  for (let i = 1; i < pts.length - 1; i++) {
    const cur = pts[i], next = pts[i + 1];
    if (isSmoothTurn(pts[i - 1], cur, next)) {
      const mx = (cur[0] + next[0]) * 0.5, my = (cur[1] + next[1]) * 0.5;
      const dev = Math.hypot(cur[0] - (cx + mx) * 0.5, cur[1] - (cy + my) * 0.5);
      const steps = dev < 1.5 ? 1 : Math.min(6, Math.max(2, Math.ceil(Math.sqrt(dev / 3))));
      for (let k = 1; k <= steps; k++) {
        const t = k / steps, mt = 1 - t;
        out.push([mt * mt * cx + 2 * mt * t * cur[0] + t * t * mx, mt * mt * cy + 2 * mt * t * cur[1] + t * t * my]);
      }
      cx = mx; cy = my;
    } else {
      out.push([cur[0], cur[1]]);
      cx = cur[0]; cy = cur[1];
    }
  }
  const last = pts[pts.length - 1];
  if (Math.hypot(last[0] - cx, last[1] - cy) >= 0.25) out.push([last[0], last[1]]);
  return out;
}

function finalizeClockwise(flat: number[]): Stroke | null {
  const pts: Stroke = [];
  for (let i = 0; i < flat.length; i += 2) {
    const rx = Math.round(clampCoord(flat[i])), ry = Math.round(clampCoord(flat[i + 1]));
    if (pts.length && pts[pts.length - 1][0] === rx && pts[pts.length - 1][1] === ry) continue;
    pts.push([rx, ry]);
  }
  while (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
  if (pts.length < 3) return null;
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    area2 += a[0] * b[1] - b[0] * a[1];
  }
  if (area2 === 0) return null;
  if (area2 > 0) pts.reverse();
  return pts;
}

function pushSemicircle(arr: number[], cx: number, cy: number, nx: number, ny: number, dx: number, dy: number, r: number): void {
  arr.push(
    cx + (nx + dx) * S * r, cy + (ny + dy) * S * r,
    cx + dx * r, cy + dy * r,
    cx + (dx - nx) * S * r, cy + (dy - ny) * S * r
  );
}

export function expandStrokesToContours(
  strokes: ReadonlyArray<Stroke> | null | undefined,
  halfWidth = DEFAULT_HALF_WIDTH,
  opts: { ascender?: number } = {}
): Stroke[] {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  const r = Math.max(1, Number.isFinite(halfWidth) ? halfWidth : DEFAULT_HALF_WIDTH);
  const asc = typeof opts.ascender === 'number' && Number.isFinite(opts.ascender) ? opts.ascender : FONT_ASCENDER;
  const minSq = Math.min(1.0, r * 0.08) ** 2;
  const contours: Stroke[] = [];

  for (let si = 0; si < strokes.length; si++) {
    const sm = smoothStrokePoints(strokes[si]);
    if (!sm.length) continue;
    const px: number[] = [], py: number[] = [];
    for (let i = 0; i < sm.length; i++) {
      const tx = sm[i][0], ty = asc - sm[i][1];
      if (px.length && (tx - px[px.length - 1]) ** 2 + (ty - py[py.length - 1]) ** 2 < minSq) continue;
      px.push(tx); py.push(ty);
    }
    const m = px.length;
    if (m === 0) continue;
    if (m === 1) {
      const flat: number[] = [];
      for (let k = 0; k < 8; k++) flat.push(px[0] + DOT_OCT[k][0] * r, py[0] + DOT_OCT[k][1] * r);
      const dot = finalizeClockwise(flat);
      if (dot) contours.push(dot);
      continue;
    }

    const segN = m - 1, dX = new Float64Array(segN), dY = new Float64Array(segN), sLen = new Float64Array(segN);
    for (let i = 0; i < segN; i++) {
      const dx = px[i + 1] - px[i], dy = py[i + 1] - py[i], len = Math.hypot(dx, dy);
      sLen[i] = len; dX[i] = dx / len; dY[i] = dy / len;
    }

    const l0x = -dY[0], l0y = dX[0];
    const left: number[] = [px[0] + l0x * r, py[0] + l0y * r];
    const right: number[] = [px[0] - l0x * r, py[0] - l0y * r];

    for (let i = 1; i < m - 1; i++) {
      const cx = px[i], cy = py[i], d0x = dX[i - 1], d0y = dY[i - 1], d1x = dX[i], d1y = dY[i];
      const L0x = -d0y, L0y = d0x, L1x = -d1y, L1y = d1x;
      const dot = Math.max(-1, Math.min(1, d0x * d1x + d0y * d1y));
      const cross = d0x * d1y - d0y * d1x;
      if (dot > 0.996) {
        const nx = L0x + L1x, ny = L0y + L1y, nl = Math.hypot(nx, ny) || 1;
        left.push(cx + (nx / nl) * r, cy + (ny / nl) * r);
        right.push(cx - (nx / nl) * r, cy - (ny / nl) * r);
        continue;
      }
      const leftOut = cross < 0, out = leftOut ? left : right, inn = leftOut ? right : left;
      const O0x = leftOut ? L0x : -L0x, O0y = leftOut ? L0y : -L0y, O1x = leftOut ? L1x : -L1x, O1y = leftOut ? L1y : -L1y;
      if (dot < -0.995) {
        out.push(cx + O0x * r, cy + O0y * r);
        pushSemicircle(out, cx, cy, O0x, O0y, d0x, d0y, r);
        out.push(cx + O1x * r, cy + O1y * r);
        inn.push(cx, cy);
        continue;
      }
      const cosH = Math.sqrt((1 + dot) * 0.5), sinH = Math.sqrt((1 - dot) * 0.5);
      const bx = O0x + O1x, by = O0y + O1y, bl = Math.hypot(bx, by) || 1, mx = bx / bl, my = by / bl;
      if (dot > 0.9) {
        const mr = r / cosH;
        out.push(cx + mx * mr, cy + my * mr);
      } else if (dot >= -0.17) {
        out.push(cx + O0x * r, cy + O0y * r, cx + mx * r, cy + my * r, cx + O1x * r, cy + O1y * r);
      } else {
        const m1x = O0x + mx, m1y = O0y + my, m1l = Math.hypot(m1x, m1y) || 1;
        const m2x = mx + O1x, m2y = my + O1y, m2l = Math.hypot(m2x, m2y) || 1;
        out.push(
          cx + O0x * r, cy + O0y * r, cx + (m1x / m1l) * r, cy + (m1y / m1l) * r,
          cx + mx * r, cy + my * r, cx + (m2x / m2l) * r, cy + (m2y / m2l) * r, cx + O1x * r, cy + O1y * r
        );
      }
      const minAdj = Math.min(sLen[i - 1], sLen[i]);
      let inM = Math.min(r / cosH, r * 2.2);
      if (inM * sinH > 0.85 * minAdj) inM = (0.85 * minAdj) / Math.max(sinH, 1e-4);
      inn.push(cx - mx * inM, cy - my * inM);
    }

    const ls = segN - 1, dlx = dX[ls], dly = dY[ls], llx = -dly, lly = dlx, ex = px[m - 1], ey = py[m - 1];
    left.push(ex + llx * r, ey + lly * r);
    right.push(ex - llx * r, ey - lly * r);

    const flat = left.slice();
    pushSemicircle(flat, ex, ey, llx, lly, dlx, dly, r);
    for (let i = right.length - 2; i >= 0; i -= 2) flat.push(right[i], right[i + 1]);
    pushSemicircle(flat, px[0], py[0], -l0x, -l0y, -dX[0], -dY[0], r);
    const contour = finalizeClockwise(flat);
    if (contour) contours.push(contour);
  }
  return contours;
}
