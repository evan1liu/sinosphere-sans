/**
 * Angle-aware smooth ink path rendering shared across SVG (GlyphSvg) and Canvas PNG cards.
 * - Gentle curves (turn angle < ~75°, cos >= 0.25) use midpoint quadratic Bézier smoothing
 *   so compact simplified curves (の, あ, 心, ㅇ, 愛) render smoothly without polygonal kinks.
 * - Deliberate sharp turns (like top-right corners of 日, 口, 国, ㄱ) preserve crisp corners.
 */

/** Canonical stroke weights on the 1000×1000 em-box (Option A: +15% thicker ink). */
export const STROKE_WIDTH = Object.freeze({
  STANDARD: 41, // Home grid, character modal hero, drawing pads, About specimen
  COMPACT: 48,  // Write a Letter CJK glyphs & 10-hands results/replay grid
  SMALL: 51,    // Write a Letter Latin glyphs & RunCard history thumbnails
});

export function isSmoothTurn(prev, cur, next) {
  const ax = cur[0] - prev[0];
  const ay = cur[1] - prev[1];
  const bx = next[0] - cur[0];
  const by = next[1] - cur[1];
  const la = Math.hypot(ax, ay);
  const lb = Math.hypot(bx, by);
  if (la < 1e-4 || lb < 1e-4) return false;
  return (ax * bx + ay * by) / (la * lb) >= 0.25;
}

const r1 = (n) => Math.round(n * 10) / 10;

export function pointsToSmoothPath(pts) {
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

export function traceSmoothStroke(ctx, pts, mapX, mapY) {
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
