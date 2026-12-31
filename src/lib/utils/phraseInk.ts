/** Compact calligraphy ink & SVG thumbnail renderer shared by PhraseDrawPad and My 10 Hands [R325]. */
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { isSmoothTurn } from '$lib/domain/strokePath';
import type { Point, Stroke } from '$lib/types';

const r1 = (n: number): number => Math.round(n * 10) / 10;

/**
 * Pen-adaptive fluid ink base width for multi-character PhraseDrawPad live preview.
 * Pure pointerType + canvas-size adaptation (zero device/script hacks [R268, R509]).
 */
export function computePhraseInkWidth(canvasW: number, canvasH: number, isPenInput: boolean): number {
  const shortSide = Math.min(canvasW, canvasH);
  return isPenInput
    ? Math.max(3.2, Math.min(5.2, shortSide * 0.0145))
    : Math.max(3.8, Math.min(6.0, shortSide * 0.0175));
}

export function strokeToMappedSvgPath(pts: ReadonlyArray<Point> | null | undefined, mapX: (x: number) => number, mapY: (y: number) => number): string {
  if (!pts?.length) return '';
  if (pts.length === 1) { const x = mapX(pts[0][0]), y = mapY(pts[0][1]); return `M ${r1(x)} ${r1(y)} L ${r1(x + 0.5)} ${r1(y + 0.5)}`; }
  if (pts.length === 2) return `M ${r1(mapX(pts[0][0]))} ${r1(mapY(pts[0][1]))} L ${r1(mapX(pts[1][0]))} ${r1(mapY(pts[1][1]))}`;
  let d = `M ${r1(mapX(pts[0][0]))} ${r1(mapY(pts[0][1]))}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
    d += isSmoothTurn(prev, cur, next) ? ` Q ${r1(mapX(cur[0]))} ${r1(mapY(cur[1]))} ${r1(mapX((cur[0] + next[0]) * 0.5))} ${r1(mapY((cur[1] + next[1]) * 0.5))}` : ` L ${r1(mapX(cur[0]))} ${r1(mapY(cur[1]))}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L ${r1(mapX(last[0]))} ${r1(mapY(last[1]))}`;
}

export function strokesBoundingBox(strokes: ReadonlyArray<Stroke>): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const st of strokes) for (const [x, y] of st) { if (x < minX) minX = x; if (y < minY) minY = y; if (x > maxX) maxX = x; if (y > maxY) maxY = y; }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 100, 100];
}

export function buildThumbnailSvg(captureStrokes: ReadonlyArray<Stroke>, width = 200, height = 64): { viewBox: string; paths: string[]; strokeWidth: number } {
  if (!captureStrokes.length) return { viewBox: `0 0 ${width} ${height}`, paths: [], strokeWidth: 2.2 };
  const [x0, y0, x1, y1] = strokesBoundingBox(captureStrokes);
  const sc = Math.min((width - 16) / Math.max(12, x1 - x0), (height - 16) / Math.max(12, y1 - y0));
  const ox = width * 0.5 - ((x0 + x1) * 0.5) * sc, oy = height * 0.5 - ((y0 + y1) * 0.5) * sc;
  return { viewBox: `0 0 ${width} ${height}`, paths: captureStrokes.map((st) => strokeToMappedSvgPath(st, (px) => ox + px * sc, (py) => oy + py * sc)), strokeWidth: r1(Math.max(1.8, Math.min(3.2, height * 0.036))) };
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
  let smoothW = baseWidth * 0.82;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0.5;
    let factor = 1.0;
    if (hasRealPressure && stroke.p) {
      // Concave perceptual pressure curve: typical Apple Pencil force (0.25–0.35) sits near 1.0x
      // instead of collapsing to hairline widths, while firm strokes still swell smoothly [R268].
      const pNorm = Math.max(0.12, Math.min(1.0, stroke.p[i] / 1000));
      factor = 0.72 + Math.pow(pNorm, 0.55) * 0.52;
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
    const target = Math.max(baseWidth * 0.58, Math.min(baseWidth * 1.28, baseWidth * factor));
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
 * Renders warm Xuan paper fiber texture with an always-on subtle directional flow guide
 * (horizontal left→right bottom baseline for 'h', vertical top→bottom left-aligned guide for 'v' [R567])
 * and zero ghost-character watermark so multi-character writers produce authentic natural spacing & kerning [R491].
 */
export function renderWashiBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  dir: 'h' | 'v',
  isDark = false
): void {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = isDark ? 'rgba(210, 194, 165, 0.06)' : 'rgba(155, 134, 98, 0.09)';
  for (let i = 0; i < 20; i++) {
    const fx = (((i * 197 + 41) % 98) / 100) * w;
    const fy = (((i * 131 + 29) % 92 + 4) / 100) * h;
    ctx.fillRect(fx, fy, 3.5, 1);
  }

  const pad = Math.max(8, Math.min(16, Math.round((dir === 'h' ? w : h) * 0.025)));
  const lineCol = isDark ? 'rgba(224, 112, 98, 0.34)' : 'rgba(184, 55, 44, 0.28)';
  const cueCol = isDark ? 'rgba(224, 112, 98, 0.52)' : 'rgba(184, 55, 44, 0.44)';
  const dotR = 2.3;
  const arrowLen = 5.5;
  const arrowHalf = 4.8;

  ctx.save();
  ctx.strokeStyle = lineCol;
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 6]);
  ctx.beginPath();
  if (dir === 'h') {
    const baseY = Math.round(h * 0.80) + 0.5;
    const startX = pad + 2;
    const endX = w - pad - 2;
    ctx.moveTo(Math.min(startX + 5, endX - 2), baseY);
    ctx.lineTo(endX - 2, baseY);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = cueCol;
    ctx.beginPath();
    ctx.arc(startX, baseY, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = cueCol;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(endX - arrowLen, baseY - arrowHalf);
    ctx.lineTo(endX, baseY);
    ctx.lineTo(endX - arrowLen, baseY + arrowHalf);
    ctx.stroke();
  } else {
    // Align vertical directional guide along the left margin so writers clearly write to its right [R567]
    const axisX = Math.max(18, Math.round(w * 0.14)) + 0.5;
    const startY = pad + 2;
    const endY = h - pad - 2;
    ctx.moveTo(axisX, Math.min(startY + 5, endY - 2));
    ctx.lineTo(axisX, endY - 2);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = cueCol;
    ctx.beginPath();
    ctx.arc(axisX, startY, dotR, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = cueCol;
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(axisX - arrowHalf, endY - arrowLen);
    ctx.lineTo(axisX, endY);
    ctx.lineTo(axisX + arrowHalf, endY - arrowLen);
    ctx.stroke();
  }
  ctx.restore();
}
