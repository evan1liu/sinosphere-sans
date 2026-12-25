import { BOX_SIZE } from '$lib/domain/strokeGeometry';
import { adaptiveStrokeWidth, orderStepColor, traceSmoothStroke, STROKE_WIDTH } from '$lib/domain/strokePath';
import type { Stroke } from '$lib/types';

export function paintDrawingPad(
  canvas: HTMLCanvasElement | null,
  cssSize: number,
  ghostChar: string,
  committed: Stroke[],
  live: Stroke | null,
  expectedStrokeCount = 0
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
  ctx.fillStyle = '#fdfcf9';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = '#c8c0b1';
  ctx.lineWidth = Math.max(1, map(6));
  ctx.strokeRect(pad, pad, size - pad * 2, size - pad * 2);
  ctx.strokeStyle = '#d7d1c4';
  ctx.lineWidth = Math.max(1, map(4));
  ctx.setLineDash([Math.max(4, map(16)), Math.max(3.5, map(14))]);
  ctx.beginPath();
  ctx.moveTo(half, pad);
  ctx.lineTo(half, size - pad);
  ctx.moveTo(pad, half);
  ctx.lineTo(size - pad, half);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (ghostChar) {
    ctx.fillStyle = 'rgba(22, 22, 20, 0.085)';
    ctx.font = `400 ${Math.round(size * 0.74)}px "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "Microsoft JhengHei", "SinosphereExt", sans-serif`;
    ctx.fillText(ghostChar, half, size * 0.515);
  }

  const all = live ? [...committed, live] : committed;
  const densityCount = Math.max(
    all.length,
    Number.isFinite(expectedStrokeCount) && expectedStrokeCount > 0 ? expectedStrokeCount : 0
  );
  const lw = Math.max(2.5, map(adaptiveStrokeWidth(STROKE_WIDTH.STANDARD, densityCount)));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = lw;
  for (let i = 0; i < all.length; i++) {
    const pts = all[i];
    if (!pts?.length) continue;
    const col = orderStepColor(i, all.length);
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
