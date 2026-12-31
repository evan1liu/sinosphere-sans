import { isIntricateHistoricalGlyph } from '$lib/domain/catalogRanges';
import { BOX_SIZE } from '$lib/domain/strokeGeometry';
import { adaptiveStrokeWidth, orderStepColor, traceSmoothStroke, STROKE_WIDTH } from '$lib/domain/strokePath';
import { measureGhostOpticalFit, resolveGhostFontFamily } from '$lib/utils/ghostOpticalFit';
import type { Stroke } from '$lib/types';

export const GHOST_FILL_LIGHT = 'rgba(22, 22, 20, 0.085)';
export const GHOST_FILL_DARK = 'rgba(241, 236, 226, 0.11)';
export const GHOST_FILL_HIGH_CONTRAST_LIGHT = 'rgba(22, 22, 20, 0.22)';
export const GHOST_FILL_HIGH_CONTRAST_DARK = 'rgba(241, 236, 226, 0.28)';

export function paintDrawingPad(
  canvas: HTMLCanvasElement | null,
  cssSize: number,
  ghostChar: string,
  committed: Stroke[],
  live: Stroke | null,
  expectedStrokeCount = 0,
  darkMode = false,
  showGhost = true,
  strokeBaseWidth: number = STROKE_WIDTH.STANDARD,
  showInnerFrame = false,
  highContrastGhost?: boolean
): void {
  const ctx = canvas?.getContext('2d');
  if (!canvas || !ctx) return;
  const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 3);
  const size = Math.max(120, cssSize || canvas.clientWidth || 340);
  const px = Math.round(size * dpr);
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px;
    canvas.height = px;
  }

  const map = (v: number) => (v / BOX_SIZE) * size;
  const pad = map(20);
  const half = size / 2;

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = darkMode ? '#141311' : '#fdfcf9';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = darkMode ? '#3f3b33' : '#c8c0b1';
  ctx.lineWidth = Math.max(1, map(6));
  ctx.strokeRect(pad, pad, size - pad * 2, size - pad * 2);
  ctx.strokeStyle = darkMode ? '#2e2b25' : '#d7d1c4';
  ctx.lineWidth = Math.max(1, map(4));
  ctx.setLineDash([Math.max(4, map(16)), Math.max(3.5, map(14))]);
  ctx.beginPath();
  ctx.moveTo(half, pad);
  ctx.lineTo(half, size - pad);
  ctx.moveTo(pad, half);
  ctx.lineTo(size - pad, half);
  ctx.stroke();
  ctx.setLineDash([]);

  if (showInnerFrame) {
    const innerPad = map(115);
    const innerSize = map(770);
    ctx.strokeStyle = darkMode ? 'rgba(241, 236, 226, 0.14)' : 'rgba(140, 125, 105, 0.22)';
    ctx.lineWidth = Math.max(0.75, map(2));
    ctx.strokeRect(innerPad, innerPad, innerSize, innerSize);
  }

  let ghostEstimatedStrokes = 0;
  if (ghostChar) {
    const fontFamily = resolveGhostFontFamily(ghostChar);
    const fit = measureGhostOpticalFit(ghostChar, fontFamily);
    ghostEstimatedStrokes = fit.estimatedStrokeCount;
    if (showGhost) {
      const useHighContrast = highContrastGhost ?? isIntricateHistoricalGlyph({ char: ghostChar });
      const fontPx = Math.max(12, Math.round(size * fit.fontSizeRatio * 10) / 10);
      ctx.textAlign = 'center';
      ctx.fillStyle = useHighContrast
        ? (darkMode ? GHOST_FILL_HIGH_CONTRAST_DARK : GHOST_FILL_HIGH_CONTRAST_LIGHT)
        : (darkMode ? GHOST_FILL_DARK : GHOST_FILL_LIGHT);
      ctx.textBaseline = fit.measured ? 'alphabetic' : 'middle';
      ctx.font = `400 ${fontPx}px ${fontFamily}`;
      ctx.fillText(ghostChar, fit.drawXRatio * size, fit.drawYRatio * size);
    }
  }

  const all = live ? [...committed, live] : committed;
  const densityCount = Math.max(
    all.length,
    Number.isFinite(expectedStrokeCount) && expectedStrokeCount > 0 ? expectedStrokeCount : 0,
    ghostEstimatedStrokes
  );
  const lw = Math.max(1.5, map(adaptiveStrokeWidth(strokeBaseWidth, densityCount)));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = lw;
  for (let i = 0; i < all.length; i++) {
    const pts = all[i];
    if (!pts?.length) continue;
    const col = orderStepColor(i, all.length, darkMode);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    if (pts.length === 1) {
      ctx.beginPath();
      ctx.arc(map(pts[0][0]), map(pts[0][1]), lw / 2, 0, Math.PI * 2);
      ctx.fill();
    } else {
      traceSmoothStroke(ctx, pts, map, map);
      ctx.stroke();
    }
  }
  ctx.restore();
}
