import QRCode from 'qrcode';
import { fitBox } from '$lib/domain/strokeGeometry';
import { emBoxOpticalStrokeScale, projectStrokesToEmBox, resolveGlyphEmBox } from '$lib/domain/glyphBox';
import { adaptiveStrokeWidth, traceSmoothStroke } from '$lib/domain/strokePath';
import { ORIGIN_BY_ID } from '$lib/constants';
import { t, type Dict } from '$lib/i18n';
import type { RegionId, ReplayItem } from '$lib/types';

function strokeColor(idx: number, total: number): string {
  if (total <= 1) return '#161614';
  const ratio = idx / (total - 1);
  return `rgb(${Math.round(22 + 162 * ratio)}, ${Math.round(22 + 33 * ratio)}, ${Math.round(20 + 24 * ratio)})`;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function formatShortShareLabel(shareUrl?: string): { url: string | null; label: string } {
  const raw = String(shareUrl || '').trim();
  if (raw && !raw.includes('#replay=')) {
    try {
      const parsed = new URL(raw);
      if (/^\/r\/[a-z0-9]{6,16}$/i.test(parsed.pathname)) {
        return { url: parsed.toString(), label: `${parsed.host}${parsed.pathname}` };
      }
    } catch { /* ignore invalid URL */ }
  }
  const host = typeof window !== 'undefined' ? window.location.host : 'sinosphere-sans.com';
  return { url: null, label: host };
}

function drawQrModules(ctx: CanvasRenderingContext2D, url: string, x: number, y: number, size: number): void {
  try {
    const qr = QRCode.create(url, { errorCorrectionLevel: 'M' });
    const count = qr.modules.size;
    if (count <= 0) return;
    const quiet = 6;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, x, y, size, size, 12);
    ctx.fill();
    const inner = size - quiet * 2;
    const cell = inner / count;
    ctx.fillStyle = '#161614';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.modules.get(r, c)) {
          ctx.fillRect(x + quiet + c * cell, y + quiet + r * cell, Math.ceil(cell), Math.ceil(cell));
        }
      }
    }
  } catch { /* fallback to URL text only */ }
}

export async function renderSessionCardBlob({
  originId = 'other',
  nickname = '',
  items = [],
  dict,
  shareUrl,
}: {
  originId?: RegionId;
  nickname?: string;
  items: ReplayItem[];
  dict: Dict;
  shareUrl?: string;
}): Promise<Blob | null> {
  const W = 1080, H = 1350;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const uiFont = 'Inter, -apple-system, "PingFang TC", "Hiragino Sans", "Apple SD Gothic Neo", "SinosphereExt", sans-serif';

  ctx.fillStyle = '#f7f5f0';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, 112);
  ctx.fillStyle = '#e4dfd4';
  ctx.fillRect(0, 112, W, 2);

  ctx.fillStyle = '#161614';
  ctx.font = '600 34px "Songti TC", "Hiragino Mincho ProN", Georgia, serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(t(dict, 'brandNative'), 56, 57);

  const origin = ORIGIN_BY_ID[originId] || ORIGIN_BY_ID.other;
  const badgeText = `${origin.flag} ${t(dict, `region_${origin.id}`)}`;
  ctx.font = `600 24px ${uiFont}`;
  const bw = ctx.measureText(badgeText).width + 40;
  ctx.fillStyle = '#f1ede4';
  ctx.strokeStyle = '#d4cdc0';
  ctx.lineWidth = 2;
  roundRect(ctx, W - 56 - bw, 33, bw, 46, 23);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#161614';
  ctx.textAlign = 'center';
  ctx.fillText(badgeText, W - 56 - bw / 2, 57);

  const cleanNick = String(nickname || '').trim().slice(0, 32);
  ctx.fillStyle = '#161614';
  ctx.font = `700 40px ${uiFont}`;
  ctx.fillText(cleanNick ? t(dict, 'whoseTenHands', { name: cleanNick }) : t(dict, 'myTenHands'), W / 2, 186);
  ctx.fillStyle = '#6f6a60';
  ctx.font = `400 21px ${uiFont}`;
  ctx.fillText(t(dict, 'replaySubtitle'), W / 2, 232);

  const rows = [items.slice(0, 4), items.slice(4, 8), items.slice(8, 10)];
  const cellW = 224, cellH = 272, gapX = 22, gapY = 22, startY = 278;

  rows.forEach((rowItems, rIdx) => {
    if (rowItems.length === 0) return;
    const startX = (W - (rowItems.length * cellW + (rowItems.length - 1) * gapX)) / 2;
    const y = startY + rIdx * (cellH + gapY);
    rowItems.forEach((item, cIdx) => {
      const x = startX + cIdx * (cellW + gapX);
      const emBox = resolveGlyphEmBox(item.glyphId);
      const strokes = projectStrokesToEmBox(fitBox(item.strokes || []), emBox);
      ctx.fillStyle = '#ffffff';
      ctx.strokeStyle = '#dfd9cd';
      ctx.lineWidth = 2;
      roundRect(ctx, x, y, cellW, cellH, 16);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#161614';
      ctx.font = '400 18px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.meta?.flags || '', x + cellW / 2, y + 26);

      const boxPad = 24, gSize = cellW - boxPad * 2, gx = x + boxPad, gy = y + 46;
      ctx.save();
      ctx.strokeStyle = '#efece4';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.moveTo(gx + gSize / 2, gy);
      ctx.lineTo(gx + gSize / 2, gy + gSize);
      ctx.moveTo(gx, gy + gSize / 2);
      ctx.lineTo(gx + gSize, gy + gSize / 2);
      ctx.stroke();
      ctx.restore();

      const lw = adaptiveStrokeWidth(9.8, strokes.length) * emBoxOpticalStrokeScale(emBox);
      strokes.forEach((pts, sIdx) => {
        if (!pts?.length) return;
        const col = strokeColor(sIdx, strokes.length);
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = lw;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        if (pts.length === 1) {
          ctx.beginPath();
          ctx.arc(gx + (pts[0][0] / 1000) * gSize, gy + (pts[0][1] / 1000) * gSize, lw / 2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          traceSmoothStroke(ctx, pts, (px) => gx + (px / 1000) * gSize, (py) => gy + (py / 1000) * gSize);
          ctx.stroke();
        }
      });

      const refChar = String(item.meta?.char || '');
      const strokesTxt = t(dict, 'strokesUnit', { n: strokes.length });
      ctx.fillStyle = '#161614';
      ctx.font = `700 20px ${uiFont}`;
      ctx.fillText(refChar ? `${refChar}  ${strokesTxt}` : strokesTxt, x + cellW / 2, y + cellH - 22);
    });
  });

  const footer = formatShortShareLabel(shareUrl);
  if (footer.url) {
    const pillX = 110, pillY = 1196, pillW = W - 220, pillH = 104;
    ctx.fillStyle = '#161614';
    roundRect(ctx, pillX, pillY, pillW, pillH, 24);
    ctx.fill();
    const qrSize = 84;
    drawQrModules(ctx, footer.url, pillX + pillW - qrSize - 12, pillY + (pillH - qrSize) / 2, qrSize);
    ctx.textAlign = 'left';
    const maxTextW = pillW - qrSize - 64;
    ctx.fillStyle = '#d4cdc0';
    ctx.font = `400 19px ${uiFont}`;
    ctx.fillText(t(dict, 'drawYourOwnTen'), pillX + 32, pillY + 34, maxTextW);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 23px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(footer.label, pillX + 32, pillY + 69, maxTextW);
  } else {
    ctx.fillStyle = '#161614';
    roundRect(ctx, 170, 1210, W - 340, 82, 41);
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#d4cdc0';
    ctx.font = `400 19px ${uiFont}`;
    ctx.fillText(t(dict, 'drawYourOwnTen'), W / 2, 1237);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 22px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(footer.label, W / 2, 1268);
  }

  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
}
