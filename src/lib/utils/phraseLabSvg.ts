/** Pure SVG thumbnail builder for completed freehand phrase cards in My 10 Hands. */
import { strokeToMappedSvgPath, strokesBoundingBox } from '$lib/utils/phraseInk';
import type { Stroke } from '$lib/types';

const r1 = (n: number): number => Math.round(n * 10) / 10;

export function buildThumbnailSvg(
  captureStrokes: ReadonlyArray<Stroke>,
  width = 200,
  height = 64
): { viewBox: string; paths: string[]; strokeWidth: number } {
  if (!captureStrokes.length) return { viewBox: `0 0 ${width} ${height}`, paths: [], strokeWidth: 2.2 };
  const [x0, y0, x1, y1] = strokesBoundingBox(captureStrokes);
  const bw = Math.max(12, x1 - x0), bh = Math.max(12, y1 - y0);
  const pad = 8;
  const sc = Math.min((width - pad * 2) / bw, (height - pad * 2) / bh);
  const ox = width * 0.5 - ((x0 + x1) * 0.5) * sc;
  const oy = height * 0.5 - ((y0 + y1) * 0.5) * sc;
  const paths = captureStrokes.map((st) => strokeToMappedSvgPath(st, (px) => ox + px * sc, (py) => oy + py * sc));
  return { viewBox: `0 0 ${width} ${height}`, paths, strokeWidth: r1(Math.max(1.8, Math.min(3.2, height * 0.036))) };
}
