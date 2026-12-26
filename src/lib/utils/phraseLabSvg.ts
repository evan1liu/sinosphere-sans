/**
 * Pure SVG layout builders for Row A (stitched 1.00 em boxes from live crowd atlas),
 * Row B (continuous freehand phrase with calipers & cluster boxes), and gallery thumbnails.
 */
import type { PhraseAnalysis } from '$lib/domain/phraseAnalysis';
import { strokeToMappedSvgPath, strokesBoundingBox } from '$lib/utils/phraseInk';
import type { AtlasEntry, GlyphMeta, Stroke } from '$lib/types';

export interface RowACellSvg {
  idx: number;
  char: string;
  x: number;
  y: number;
  size: number;
  paths: string[];
  fromAtlas: boolean;
}

export interface RowALayout {
  viewBox: string;
  strokeWidth: number;
  cells: RowACellSvg[];
}

export interface RowBClusterSvg {
  idx: number;
  char: string;
  x: number;
  y: number;
  w: number;
  h: number;
  relScale: number;
  entryGapMs: number;
  strokeCount: number;
}

export interface RowBCaliperSvg {
  fromIdx: number;
  toIdx: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  mx: number;
  my: number;
  label: string;
  pairPct: number;
}

export interface RowBLayout {
  viewBox: string;
  strokeWidth: number;
  strokes: Array<{ idx: number; d: string; clusterIdx: number }>;
  clusters: RowBClusterSvg[];
  calipers: RowBCaliperSvg[];
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export function buildRowALayout(
  phrase: string,
  dir: 'h' | 'v',
  analysis: PhraseAnalysis | null,
  captureStrokes: ReadonlyArray<Stroke>,
  singleCharAtlas: Record<string, AtlasEntry>,
  singleCharMeta: Record<string, GlyphMeta>
): RowALayout {
  const chars = Array.from(String(phrase || '').trim()).filter((c) => !/\s/.test(c));
  const n = Math.max(1, chars.length);
  const isV = dir === 'v';
  const gap = 8;
  const W = isV ? 240 : 840;
  const cellSize = isV
    ? Math.max(46, Math.min(72, Math.floor(380 / n) - gap))
    : Math.max(54, Math.min(92, Math.floor((W - 48 - (n - 1) * gap) / n)));
  const totalMain = n * cellSize + (n - 1) * gap;
  const H = isV ? Math.max(220, totalMain + 40) : Math.max(126, cellSize + 44);
  const startX = isV ? (W - cellSize) * 0.5 : (W - totalMain) * 0.5;
  const startY = isV ? (H - totalMain) * 0.5 : (H - cellSize) * 0.5;
  const pad = cellSize * 0.1;
  const inner = cellSize - pad * 2;

  const cells: RowACellSvg[] = chars.map((ch, idx) => {
    const x = r1(isV ? startX : startX + idx * (cellSize + gap));
    const y = r1(isV ? startY + idx * (cellSize + gap) : startY);
    const meta = singleCharMeta[ch];
    const entry = meta ? singleCharAtlas[meta.id] : null;
    const paths: string[] = [];
    let fromAtlas = false;

    if (entry?.s && entry.s.length > 0) {
      fromAtlas = true;
      for (const st of entry.s) {
        paths.push(strokeToMappedSvgPath(st, (px) => x + pad + (px / 1000) * inner, (py) => y + pad + (py / 1000) * inner));
      }
    } else if (analysis?.clusters[idx]) {
      const c = analysis.clusters[idx];
      const slice = captureStrokes.slice(c.strokeStart, c.strokeEnd);
      const [bx0, by0, bx1, by1] = strokesBoundingBox(slice);
      const bw = Math.max(10, bx1 - bx0), bh = Math.max(10, by1 - by0);
      const sc = Math.min(inner / bw, inner / bh);
      const ox = x + cellSize * 0.5 - ((bx0 + bx1) * 0.5) * sc;
      const oy = y + cellSize * 0.5 - ((by0 + by1) * 0.5) * sc;
      for (const st of slice) paths.push(strokeToMappedSvgPath(st, (px) => ox + px * sc, (py) => oy + py * sc));
    }

    return { idx, char: ch, x, y, size: r1(cellSize), paths, fromAtlas };
  });

  return { viewBox: `0 0 ${W} ${Math.round(H)}`, strokeWidth: r1(Math.max(2.1, cellSize * 0.044)), cells };
}

export function buildRowBLayout(captureStrokes: ReadonlyArray<Stroke>, analysis: PhraseAnalysis | null): RowBLayout {
  const isV = analysis?.dir === 'v';
  const W = isV ? 240 : 840;
  const H = isV ? 420 : 168;
  if (!captureStrokes.length || !analysis) {
    return { viewBox: `0 0 ${W} ${H}`, strokeWidth: 3.4, strokes: [], clusters: [], calipers: [] };
  }
  const [x0, y0, x1, y1] = analysis.phraseBox;
  const bw = Math.max(16, x1 - x0), bh = Math.max(16, y1 - y0);
  const padX = isV ? 36 : 44, padTop = 34, padBottom = 30;
  const sc = Math.min((W - padX * 2) / bw, (H - padTop - padBottom) / bh);
  const ox = W * 0.5 - ((x0 + x1) * 0.5) * sc;
  const oy = padTop + (H - padTop - padBottom) * 0.5 - ((y0 + y1) * 0.5) * sc;
  const mx = (px: number) => ox + px * sc;
  const my = (py: number) => oy + py * sc;

  const clusterForStroke = new Int16Array(captureStrokes.length).fill(-1);
  analysis.clusters.forEach((c) => {
    for (let i = c.strokeStart; i < c.strokeEnd && i < captureStrokes.length; i++) clusterForStroke[i] = c.index;
  });

  const strokes = captureStrokes.map((pts, idx) => ({
    idx, d: strokeToMappedSvgPath(pts, mx, my), clusterIdx: clusterForStroke[idx] ?? 0,
  }));

  const clusters: RowBClusterSvg[] = analysis.clusters.map((c) => ({
    idx: c.index, char: c.char,
    x: r1(mx(c.bbox[0])), y: r1(my(c.bbox[1])),
    w: r1(Math.max(8, (c.bbox[2] - c.bbox[0]) * sc)),
    h: r1(Math.max(8, (c.bbox[3] - c.bbox[1]) * sc)),
    relScale: c.relScale, entryGapMs: c.entryGapMs, strokeCount: c.strokeEnd - c.strokeStart,
  }));

  const calipers: RowBCaliperSvg[] = analysis.kerningPairs.map((pair) => {
    const a = clusters[pair.fromIdx], b = clusters[pair.toIdx];
    const sign = pair.pairPct > 0 ? '+' : '';
    if (!a || !b) {
      return { fromIdx: pair.fromIdx, toIdx: pair.toIdx, x1: 0, y1: 0, x2: 0, y2: 0, mx: 0, my: 0, label: '', pairPct: pair.pairPct };
    }
    if (isV) {
      const y1p = r1(a.y + a.h), y2p = r1(b.y), xp = r1(Math.max(a.x + a.w, b.x + b.w) + 12);
      return {
        fromIdx: pair.fromIdx, toIdx: pair.toIdx, x1: xp, y1: y1p, x2: xp, y2: y2p,
        mx: r1(xp + 16), my: r1((y1p + y2p) * 0.5 + 4), label: `${sign}${pair.pairPct}%`, pairPct: pair.pairPct,
      };
    }
    const x1p = r1(a.x + a.w), x2p = r1(b.x), yp = r1(Math.min(a.y, b.y) - 10);
    return {
      fromIdx: pair.fromIdx, toIdx: pair.toIdx, x1: x1p, y1: yp, x2: x2p, y2: yp,
      mx: r1((x1p + x2p) * 0.5), my: r1(yp - 6), label: `${sign}${pair.pairPct}%`, pairPct: pair.pairPct,
    };
  });

  const emPx = Math.max(24, analysis.emSize * sc);
  return { viewBox: `0 0 ${W} ${H}`, strokeWidth: r1(Math.max(2.2, Math.min(4.8, emPx * 0.048))), strokes, clusters, calipers };
}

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
