/**
 * Smooth pressure- and velocity-responsive calligraphy ink renderer shared by
 * PhraseDrawPad, PhraseSpecimenLab, and unified 10-character session summaries ([R325]).
 */
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { isSmoothTurn } from '$lib/domain/strokePath';
import type { Point, Stroke } from '$lib/types';

const r1 = (n: number): number => Math.round(n * 10) / 10;

export function strokeToMappedSvgPath(
  pts: ReadonlyArray<Point> | null | undefined,
  mapX: (x: number) => number,
  mapY: (y: number) => number
): string {
  if (!pts || pts.length === 0) return '';
  if (pts.length === 1) {
    const x = mapX(pts[0][0]), y = mapY(pts[0][1]);
    return `M ${r1(x)} ${r1(y)} L ${r1(x + 0.5)} ${r1(y + 0.5)}`;
  }
  if (pts.length === 2) {
    return `M ${r1(mapX(pts[0][0]))} ${r1(mapY(pts[0][1]))} L ${r1(mapX(pts[1][0]))} ${r1(mapY(pts[1][1]))}`;
  }
  let d = `M ${r1(mapX(pts[0][0]))} ${r1(mapY(pts[0][1]))}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
    if (isSmoothTurn(prev, cur, next)) {
      const mx = (cur[0] + next[0]) * 0.5;
      const my = (cur[1] + next[1]) * 0.5;
      d += ` Q ${r1(mapX(cur[0]))} ${r1(mapY(cur[1]))} ${r1(mapX(mx))} ${r1(mapY(my))}`;
    } else {
      d += ` L ${r1(mapX(cur[0]))} ${r1(mapY(cur[1]))}`;
    }
  }
  const last = pts[pts.length - 1];
  return `${d} L ${r1(mapX(last[0]))} ${r1(mapY(last[1]))}`;
}

export function strokesBoundingBox(strokes: ReadonlyArray<Stroke>): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const st of strokes) {
    for (const [x, y] of st) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 100, 100];
}

export function drawCalligraphyStroke(
  ctx: CanvasRenderingContext2D,
  stroke: PhraseStrokeInput,
  color: string,
  baseWidth: number,
  visiblePointLimit = Infinity
): void {
  const pts = stroke.pts;
  if (!pts || pts.length === 0) return;
  const n = Math.min(pts.length, visiblePointLimit);
  if (n <= 0) return;

  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (n === 1) {
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], baseWidth * 0.52, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  let hasRealPressure = false;
  if (stroke.p && stroke.p.length >= n) {
    let lo = 1000, hi = 0;
    for (let i = 0; i < n; i++) {
      const v = stroke.p[i];
      if (v > 0 && v < lo) lo = v;
      if (v > hi) hi = v;
    }
    hasRealPressure = hi - lo > 45;
  }

  const widths = new Float32Array(n);
  let smoothW = baseWidth * 0.74;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0.5;
    let factor = 1.0;
    if (hasRealPressure && stroke.p) {
      const pNorm = Math.max(0.15, Math.min(1.0, stroke.p[i] / 1000));
      factor = 0.55 + pNorm * 0.85;
    } else {
      let vel = 0.6;
      if (i > 0) {
        const dist = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        const dt = Math.max(4, (stroke.dt && stroke.dt[i]) || 12);
        vel = Math.min(2.6, dist / dt);
      }
      const velWeight = 1.16 - Math.min(0.42, vel * 0.22);
      const entryExit = t < 0.08 ? 0.72 + (t / 0.08) * 0.28 : t > 0.84 ? 1 - ((t - 0.84) / 0.16) * 0.42 : 1.0;
      factor = velWeight * entryExit;
    }
    const target = Math.max(baseWidth * 0.34, Math.min(baseWidth * 1.48, baseWidth * factor));
    smoothW = smoothW * 0.62 + target * 0.38;
    widths[i] = smoothW;
  }

  let prevMidX = pts[0][0], prevMidY = pts[0][1];
  for (let i = 1; i < n; i++) {
    const pPrev = pts[i - 1], pCur = pts[i];
    const smooth = i < n - 1 && isSmoothTurn(pPrev, pCur, pts[i + 1]);
    const midX = i < n - 1 ? (pCur[0] + pts[i + 1][0]) * 0.5 : pCur[0];
    const midY = i < n - 1 ? (pCur[1] + pts[i + 1][1]) * 0.5 : pCur[1];
    ctx.lineWidth = (widths[i - 1] + widths[i]) * 0.5;
    ctx.beginPath();
    ctx.moveTo(prevMidX, prevMidY);
    if (smooth) {
      ctx.quadraticCurveTo(pCur[0], pCur[1], midX, midY);
      prevMidX = midX;
      prevMidY = midY;
    } else {
      ctx.lineTo(pCur[0], pCur[1]);
      prevMidX = pCur[0];
      prevMidY = pCur[1];
    }
    ctx.stroke();
  }
}

/**
 * Renders warm Xuan paper fiber texture with an always-on subtle baseline guide
 * (horizontal baseline for 'h', vertical flow axis for 'v') plus optional ghost watermark.
 */
export function renderWashiBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dir: 'h' | 'v',
  watermarkPhrase: string,
  showWatermark: boolean
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(155, 134, 98, 0.09)';
  for (let i = 0; i < 20; i++) {
    const fx = (((i * 197 + 41) % 98) / 100) * w;
    const fy = (((i * 131 + 29) % 92 + 4) / 100) * h;
    ctx.fillRect(fx, fy, 3.5, 1);
  }

  // Always show a subtle baseline guide (no blank-paper toggle)
  ctx.save();
  ctx.strokeStyle = 'rgba(184, 55, 44, 0.24)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 6]);
  ctx.beginPath();
  if (dir === 'h') {
    const baseY = Math.round(h * 0.72) + 0.5;
    ctx.moveTo(28, baseY);
    ctx.lineTo(w - 28, baseY);
  } else {
    const axisX = Math.round(w * 0.52) + 0.5;
    ctx.moveTo(axisX, 28);
    ctx.lineTo(axisX, h - 28);
  }
  ctx.stroke();
  ctx.restore();

  if (showWatermark && watermarkPhrase) {
    ctx.save();
    ctx.fillStyle = 'rgba(22, 22, 20, 0.075)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const chars = Array.from(watermarkPhrase);
    if (dir === 'h') {
      const fs = Math.min(76, Math.max(28, Math.floor((w * 0.76) / Math.max(3.2, chars.length * 1.15))));
      ctx.font = `400 ${fs}px "Songti TC", "Hiragino Mincho ProN", "PingFang TC", "Apple SD Gothic Neo", serif`;
      ctx.fillText(watermarkPhrase, w * 0.5, h * 0.54);
    } else {
      const fs = Math.min(54, Math.max(26, Math.floor((h * 0.72) / Math.max(3.0, chars.length * 1.18))));
      ctx.font = `400 ${fs}px "Songti TC", "Hiragino Mincho ProN", "PingFang TC", "Apple SD Gothic Neo", serif`;
      const blockH = (chars.length - 1) * fs * 1.16;
      const startY = (h - blockH) * 0.5;
      chars.forEach((ch, idx) => ctx.fillText(ch, w * 0.52, startY + idx * fs * 1.16));
    }
    ctx.restore();
  }
}
