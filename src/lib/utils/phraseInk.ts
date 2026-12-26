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

const GHOST_FONT_FAMILY =
  '"Songti TC", "Hiragino Mincho ProN", "PingFang TC", "Apple SD Gothic Neo", serif';

const VERTICAL_PUNCT_MAP: Record<string, string> = {
  '「': '﹁',
  '」': '﹂',
  '『': '﹃',
  '』': '﹄',
  '（': '︵',
  '）': '︶',
  'ー': '丨',
  '—': '丨',
};

export interface GhostWatermarkLayout {
  fontSize: number;
  baseY: number;
  axisX: number;
  pad: number;
}

/**
 * Computes generous, uncapped ghost watermark sizing from real measured ink bounds
 * so characters fill the available width and height across portrait, landscape,
 * vertical, and desktop canvases without wasted side margins [R268].
 */
export function computeGhostWatermarkSize(
  w: number,
  h: number,
  dir: 'h' | 'v',
  charCount: number,
  measuredRefW?: number,
  measuredRefH?: number,
  refFs = 100
): GhostWatermarkLayout {
  const pad = Math.max(8, Math.min(16, Math.round((dir === 'h' ? w : h) * 0.025)));
  const baseY = Math.round(h * 0.80) + 0.5;
  const axisX = Math.round(w * 0.5) + 0.5;
  const n = Math.max(1, charCount);

  if (dir === 'h') {
    const availW = Math.max(40, w - pad * 2) * 0.96;
    const topPad = Math.max(8, Math.round(h * 0.06));
    const baselineGap = Math.max(4, Math.round(h * 0.03));
    const availH = Math.max(36, baseY - topPad - baselineGap);
    const refW = Math.max(measuredRefW && measuredRefW > 0 ? measuredRefW : n * refFs * 0.96, refFs * 0.8);
    const refH = Math.max(measuredRefH && measuredRefH > 0 ? measuredRefH : refFs * 0.9, refFs * 0.75);
    const fontSize = Math.max(28, Math.floor(refFs * Math.min(availW / refW, availH / refH)));
    return { fontSize, baseY, axisX, pad };
  }

  const availH = Math.max(40, h - pad * 2) * 0.94;
  const availW = Math.max(40, w * 0.78);
  const totalSpanEm = Math.max(1, (n - 1) * 1.06 + 1.0);
  const fontSize = Math.max(28, Math.floor(Math.min(availH / totalSpanEm, availW)));
  return { fontSize, baseY, axisX, pad };
}

/**
 * Renders warm Xuan paper fiber texture with an always-on subtle baseline guide
 * (horizontal baseline for 'h', vertical flow axis for 'v') plus optically sized ghost watermark.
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

  const chars = Array.from(watermarkPhrase || '');
  const pad = Math.max(8, Math.min(16, Math.round((dir === 'h' ? w : h) * 0.025)));
  const baseY = Math.round(h * 0.80) + 0.5;
  const axisX = Math.round(w * 0.5) + 0.5;

  // Always show a subtle edge-to-edge baseline guide (no blank-paper toggle)
  ctx.save();
  ctx.strokeStyle = 'rgba(184, 55, 44, 0.24)';
  ctx.lineWidth = 1;
  ctx.setLineDash([5, 6]);
  ctx.beginPath();
  if (dir === 'h') {
    ctx.moveTo(pad, baseY);
    ctx.lineTo(w - pad, baseY);
  } else {
    ctx.moveTo(axisX, pad);
    ctx.lineTo(axisX, h - pad);
  }
  ctx.stroke();
  ctx.restore();

  if (showWatermark && watermarkPhrase && chars.length > 0) {
    ctx.save();
    ctx.fillStyle = 'rgba(22, 22, 20, 0.095)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (dir === 'h') {
      const refFs = 100;
      ctx.font = `400 ${refFs}px ${GHOST_FONT_FAMILY}`;
      const refM = ctx.measureText(watermarkPhrase);
      const refInkW =
        (refM.actualBoundingBoxLeft ?? 0) + (refM.actualBoundingBoxRight ?? 0) > 0
          ? refM.actualBoundingBoxLeft + refM.actualBoundingBoxRight
          : refM.width;
      const refInkH =
        (refM.actualBoundingBoxAscent ?? 0) + (refM.actualBoundingBoxDescent ?? 0) > 0
          ? refM.actualBoundingBoxAscent + refM.actualBoundingBoxDescent
          : refFs * 0.9;
      const layout = computeGhostWatermarkSize(w, h, 'h', chars.length, refInkW, refInkH, refFs);
      const fs = layout.fontSize;
      ctx.font = `400 ${fs}px ${GHOST_FONT_FAMILY}`;

      const fm = ctx.measureText(watermarkPhrase);
      const hasBoxX = (fm.actualBoundingBoxLeft ?? 0) + (fm.actualBoundingBoxRight ?? 0) > 0;
      const drawX = hasBoxX
        ? w * 0.5 + (fm.actualBoundingBoxLeft - fm.actualBoundingBoxRight) * 0.5
        : w * 0.5;

      const topPad = Math.max(8, Math.round(h * 0.06));
      const baselineGap = Math.max(4, Math.round(h * 0.03));
      const hasBoxY = (fm.actualBoundingBoxAscent ?? 0) + (fm.actualBoundingBoxDescent ?? 0) > 0;
      let drawY: number;
      if (hasBoxY) {
        const inkH = fm.actualBoundingBoxAscent + fm.actualBoundingBoxDescent;
        const slack = Math.max(0, baseY - topPad - baselineGap - inkH);
        const targetBottom = baseY - baselineGap - Math.min(12, slack * 0.22);
        drawY = targetBottom - fm.actualBoundingBoxDescent;
        if (drawY - fm.actualBoundingBoxAscent < topPad) {
          drawY = topPad + fm.actualBoundingBoxAscent;
        }
      } else {
        drawY = baseY - baselineGap - fs * 0.48;
      }
      ctx.fillText(watermarkPhrase, drawX, drawY);
    } else {
      const layout = computeGhostWatermarkSize(w, h, 'v', chars.length);
      const fs = layout.fontSize;
      ctx.font = `400 ${fs}px ${GHOST_FONT_FAMILY}`;
      const step = fs * 1.06;
      const blockH = (chars.length - 1) * step;
      const startY = h * 0.5 - blockH * 0.5;
      chars.forEach((ch, idx) => {
        ctx.fillText(VERTICAL_PUNCT_MAP[ch] ?? ch, axisX, startY + idx * step);
      });
    }
    ctx.restore();
  }
}
