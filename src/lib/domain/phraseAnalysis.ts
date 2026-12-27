/**
 * Principled Continuous Freehand Phrase Segmentation, Multi-Scale OCR Sub-sequences
 * & Empirical Kerning Engine.
 * Zero hardcoded character lists [R268]: uses adaptive 1D pen-lift thresholding combined with
 * continuous primary-axis spatial progression and Bayesian empirical kerning shrinkage.
 */
import { fitBox } from '$lib/domain/strokeGeometry';
import refEmBoxRaw from '$lib/domain/refEmBoxData.json';
import type { Stroke } from '$lib/types';
import type { PhraseStrokeInput } from './phraseCodec';

export type OpticalClassId =
  | 'punct_open' | 'punct_close' | 'punct_low' | 'punct_narrow'
  | 'kana_small' | 'kana_bar' | 'hira' | 'kata'
  | 'hangul_open' | 'hangul_coda' | 'hanzi_flat' | 'hanzi_slim' | 'hanzi_box' | 'other';

export interface PhraseCluster { index: number; char: string; strokeStart: number; strokeEnd: number; bbox: [number, number, number, number]; width: number; height: number; cx: number; cy: number; entryGapMs: number; relScale: number; }
export interface PhraseKerningPair { pairKey: string; leftChar: string; rightChar: string; fromIdx: number; toIdx: number; edgeGapPx: number; kernEm: number; pairPct: number; }
export interface PhraseOcrSubsequence { text: string; charStart: number; charEnd: number; charCount: number; strokeStart: number; strokeEnd: number; strokeCount: number; bbox: [number, number, number, number]; kerningPct: number; }
export interface PhraseAnalysis { phrase: string; chars: string[]; dir: 'h' | 'v'; clusters: PhraseCluster[]; breakIndices: number[]; kerningPairs: PhraseKerningPair[]; ocrSubsequences: PhraseOcrSubsequence[]; emSize: number; thresholdMs: number; kerningPct: number; baselineDeg: number; baselineRmsPx: number; meanInterMs: number; meanIntraMs: number; effectiveHz: number; actualSpan: number; stitchedSpan: number; phraseBox: [number, number, number, number]; }
export interface EmpiricalKerningEntry { pairKey: string; leftChar: string; rightChar: string; dir: 'h' | 'v'; sampleCount: number; rawKernEm: number; kernEm: number; kernUnits: number; classPairKey?: string; classPriorEm?: number; }
export interface KerningObservation { leftChar: string; rightChar: string; dir: 'h' | 'v'; sampleCount: number; sumKernEm: number; }
export interface SegmentedCharStroke { index: number; char: string; strokes: Stroke[]; rawStrokes: Stroke[]; bbox: [number, number, number, number]; }

const REF_EM_BOX = refEmBoxRaw as unknown as Record<string, [number, number, number, number]>;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** Pure geometric optical-class classifier from refEmBoxData + Unicode/Hangul structure [R268]. */
export function getOpticalClass(ch: string): OpticalClassId {
  const cp = ch.codePointAt(0) ?? 0;
  if (cp === 0x30fc) return 'kana_bar';
  if (cp >= 0xac00 && cp <= 0xd7a3) return (cp - 0xac00) % 28 === 0 ? 'hangul_open' : 'hangul_coda';
  const box = REF_EM_BOX[`U+${cp.toString(16).toUpperCase().padStart(4, '0')}`];
  if (box) {
    const w = box[2] - box[0], h = box[3] - box[1], cx = (box[0] + box[2]) * 0.5, cy = (box[1] + box[3]) * 0.5;
    if (cp >= 0x3041 && cp <= 0x30ff) return h < 580 || w < 560 ? 'kana_small' : cp < 0x30a0 ? 'hira' : 'kata';
    if (cp >= 0x3400 && cp <= 0x9fff) return h < 420 ? 'hanzi_flat' : w < 460 ? 'hanzi_slim' : 'hanzi_box';
    if (cy > 620 && h < 340) return 'punct_low';
    if (w < 340 && cx > 580) return 'punct_open';
    if (w < 340 && cx < 420) return 'punct_close';
    if (w < 420) return 'punct_narrow';
  }
  if (cp >= 0x3041 && cp <= 0x3096) return 'hira';
  if (cp >= 0x30a1 && cp <= 0x30fa) return 'kata';
  if ((cp >= 0x3400 && cp <= 0x9fff) || (cp >= 0x20000 && cp <= 0x3347f)) return 'hanzi_box';
  return 'other';
}

export const getOpticalClassPairKey = (left: string, right: string): string => `${getOpticalClass(left)}|${getOpticalClass(right)}`;

export function buildEmpiricalBayesKerning(rows: ReadonlyArray<KerningObservation>, tau = 4, classTau = 20) {
  const classAgg = new Map<string, { sum: number; n: number }>();
  for (const row of rows) {
    if (row.sampleCount <= 0) continue;
    const ck = getOpticalClassPairKey(row.leftChar, row.rightChar);
    const cur = classAgg.get(ck) ?? { sum: 0, n: 0 };
    cur.sum += row.sumKernEm; cur.n += row.sampleCount; classAgg.set(ck, cur);
  }
  const classPriors: Record<string, { meanEm: number; sampleCount: number }> = {};
  for (const [ck, agg] of classAgg.entries()) classPriors[ck] = { meanEm: shrinkEmpiricalKern(agg.sum / agg.n, agg.n, classTau, 0), sampleCount: agg.n };
  const list: EmpiricalKerningEntry[] = [], pairs: Record<string, EmpiricalKerningEntry> = {};
  for (const row of rows) {
    if (row.sampleCount <= 0) continue;
    const ck = getOpticalClassPairKey(row.leftChar, row.rightChar), agg = classAgg.get(ck), otherN = agg ? agg.n - row.sampleCount : 0;
    const looPriorEm = otherN > 0 && agg ? shrinkEmpiricalKern((agg.sum - row.sumKernEm) / otherN, otherN, classTau, 0) : 0;
    const rawKernEm = r4(row.sumKernEm / row.sampleCount);
    const kernEm = shrinkEmpiricalKern(rawKernEm, row.sampleCount, tau, looPriorEm);
    const pairKey = `${row.leftChar}|${row.rightChar}`;
    const entry: EmpiricalKerningEntry = { pairKey, leftChar: row.leftChar, rightChar: row.rightChar, dir: row.dir, sampleCount: row.sampleCount, rawKernEm, kernEm, kernUnits: Math.round(kernEm * 1000), classPairKey: ck, classPriorEm: classPriors[ck]?.meanEm ?? 0 };
    list.push(entry); pairs[pairKey] = entry;
  }
  return { list, pairs, classPriors };
}

function strokeBbox(pts: ReadonlyArray<[number, number]>): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const x = pts[i][0], y = pts[i][1];
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 0, 0];
}

function unionBbox(boxes: ReadonlyArray<[number, number, number, number]>): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    if (b[0] < minX) minX = b[0]; if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2]; if (b[3] > maxY) maxY = b[3];
  }
  return Number.isFinite(minX) ? [minX, minY, maxX, maxY] : [0, 0, 0, 0];
}

/** Empirical Bayes shrinkage toward learned optical-class prior `priorEm` (default `0`), clamped `[-0.36, 0.16]`. */
export function shrinkEmpiricalKern(rawKernEm: number, sampleCount: number, priorWeight = 3, priorEm = 0): number {
  const p = Number.isFinite(priorEm) ? priorEm : 0;
  if (!Number.isFinite(rawKernEm) || !Number.isFinite(sampleCount) || sampleCount <= 0) return r4(Math.max(-0.36, Math.min(0.16, p)));
  const pw = Number.isFinite(priorWeight) && priorWeight >= 0 ? priorWeight : 3;
  const w = sampleCount / (sampleCount + pw);
  return r4(Math.max(-0.36, Math.min(0.16, rawKernEm * w + p * (1 - w))));
}

/**
 * Generates every contiguous multi-character OCR sub-sequence (lengths 2..N) from
 * segmented character clusters — e.g. `早安你好` -> `早安`, `安你`, `你好`, `早安你`, `安你好`, `早安你好`.
 */
export function buildOcrSubsequences(
  clusters: ReadonlyArray<PhraseCluster>,
  dir: 'h' | 'v',
  emSize: number
): PhraseOcrSubsequence[] {
  const n = clusters.length;
  if (n < 2) return [];
  const isV = dir === 'v';
  const stitchedUnit = Math.max(16, emSize) * 1.12;
  const out: PhraseOcrSubsequence[] = [];
  for (let len = 2; len <= n; len++) {
    for (let start = 0; start + len <= n; start++) {
      const end = start + len;
      const slice = clusters.slice(start, end);
      const box = unionBbox(slice.map((c) => c.bbox));
      const actual = isV ? box[3] - box[1] : box[2] - box[0];
      const stitched = len * stitchedUnit;
      const kerningPct = stitched > 0 ? Math.round(((actual - stitched) / stitched) * 100) : 0;
      const strokeStart = slice[0].strokeStart;
      const strokeEnd = slice[slice.length - 1].strokeEnd;
      out.push({
        text: slice.map((c) => c.char).join(''),
        charStart: start,
        charEnd: end,
        charCount: len,
        strokeStart,
        strokeEnd,
        strokeCount: Math.max(0, strokeEnd - strokeStart),
        bbox: [r1(box[0]), r1(box[1]), r1(box[2]), r1(box[3])],
        kerningPct,
      });
    }
  }
  return out;
}

/**
 * Extracts per-character normalized `[0..1000]` strokes from a segmented freehand phrase
 * for results cards, shareable cards, and OCR character-level inspection.
 */
export function extractSegmentedGlyphStrokes(
  captureStrokes: ReadonlyArray<Stroke>,
  analysis: PhraseAnalysis | null | undefined
): SegmentedCharStroke[] {
  if (!analysis || !analysis.clusters.length || !captureStrokes.length) return [];
  const minSpan = Math.max(8, (analysis.emSize || 80) * 0.35);
  return analysis.clusters.map((c) => {
    const raw = captureStrokes.slice(c.strokeStart, c.strokeEnd);
    const normalized = raw.length > 0 ? fitBox(raw, minSpan) : [];
    return {
      index: c.index,
      char: c.char,
      strokes: normalized,
      rawStrokes: raw,
      bbox: c.bbox,
    };
  });
}

export function analyzePhraseCapture(
  phrase: string,
  strokes: ReadonlyArray<PhraseStrokeInput>,
  dir: 'h' | 'v'
): PhraseAnalysis {
  const cleanPhrase = String(phrase || '').trim();
  const chars = Array.from(cleanPhrase).filter((ch) => !/\s/.test(ch));
  const mode: 'h' | 'v' = dir === 'v' ? 'v' : 'h';
  const isV = mode === 'v';
  const valid = (Array.isArray(strokes) ? strokes : []).filter(
    (s): s is PhraseStrokeInput => Boolean(s && Array.isArray(s.pts) && s.pts.length > 0)
  );

  if (valid.length === 0) {
    return {
      phrase: cleanPhrase, chars, dir: mode, clusters: [], breakIndices: [], kerningPairs: [],
      ocrSubsequences: [], emSize: 0, thresholdMs: 210, kerningPct: 0, baselineDeg: 0, baselineRmsPx: 0,
      meanInterMs: 0, meanIntraMs: 0, effectiveHz: 0, actualSpan: 0, stitchedSpan: 0, phraseBox: [0, 0, 0, 0],
    };
  }

  const sBoxes = valid.map((s) => strokeBbox(s.pts as Stroke));
  const gaps = valid.map((s, i) => (i === 0 ? 0 : Math.max(0, Number(s.gapMs) || 0)));

  // Adaptive 1D gap split threshold (Otsu-inspired largest natural jump)
  const nonZeroGaps = gaps.slice(1).filter((g) => g > 0).sort((a, b) => a - b);
  let thresholdMs = 210;
  if (nonZeroGaps.length >= 3) {
    let bestJump = -1, bestMid = 210;
    for (let i = 0; i < nonZeroGaps.length - 1; i++) {
      const jump = nonZeroGaps[i + 1] - nonZeroGaps[i];
      if (jump > bestJump && nonZeroGaps[i] >= 55) {
        bestJump = jump;
        bestMid = Math.round((nonZeroGaps[i] + nonZeroGaps[i + 1]) * 0.5);
      }
    }
    if (bestJump >= 55) thresholdMs = Math.max(155, Math.min(340, bestMid));
  }

  // Principled continuous temporal + spatial primary-axis break scoring
  const breakSet = new Set<number>();
  const targetBreaks = Math.min(Math.max(0, chars.length - 1), valid.length - 1);
  if (targetBreaks > 0) {
    const spans = sBoxes.map((b) => Math.max(b[2] - b[0], b[3] - b[1])).sort((a, b) => a - b);
    const medianSpan = Math.max(12, spans[Math.floor(spans.length * 0.6)] || 40);
    const scored: Array<{ idx: number; score: number }> = [];
    for (let i = 1; i < valid.length; i++) {
      const prev = sBoxes[i - 1], cur = sBoxes[i];
      const prevMin = isV ? prev[1] : prev[0], prevMax = isV ? prev[3] : prev[2];
      const curMin = isV ? cur[1] : cur[0], curMax = isV ? cur[3] : cur[2];
      const axisAdvance = ((curMin + curMax) - (prevMin + prevMax)) * 0.5;
      const overlap = Math.min(prevMax, curMax) - Math.max(prevMin, curMin);
      const spatialScore = (axisAdvance / medianSpan) * 0.85 - (Math.max(0, overlap) / medianSpan) * 0.9;
      const temporalScore = gaps[i] / Math.max(120, thresholdMs);
      scored.push({ idx: i, score: temporalScore * 1.45 + Math.max(-0.5, spatialScore) });
    }
    scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
    for (const item of scored.slice(0, targetBreaks)) breakSet.add(item.idx);
  }

  const breakIndices = Array.from(breakSet).sort((a, b) => a - b);
  const boundaries = [...breakIndices, valid.length];
  const rawClusters: Array<Omit<PhraseCluster, 'relScale'>> = [];
  for (let ci = 0, start = 0; ci < boundaries.length; ci++) {
    const end = boundaries[ci], bbox = unionBbox(sBoxes.slice(start, end));
    const width = Math.max(4, bbox[2] - bbox[0]), height = Math.max(4, bbox[3] - bbox[1]);
    rawClusters.push({
      index: ci, char: chars[ci] || `#${ci + 1}`, strokeStart: start, strokeEnd: end,
      bbox: [r1(bbox[0]), r1(bbox[1]), r1(bbox[2]), r1(bbox[3])],
      width: r1(width), height: r1(height), cx: r1((bbox[0] + bbox[2]) * 0.5), cy: r1((bbox[1] + bbox[3]) * 0.5),
      entryGapMs: start === 0 ? 0 : Math.round(gaps[start]),
    });
    start = end;
  }

  const majorDims = rawClusters.map((c) => Math.max(c.width, c.height)).sort((a, b) => a - b);
  const emSize = r1(Math.max(16, majorDims[Math.floor(majorDims.length * 0.65)] || majorDims[0] || 60));
  const clusters: PhraseCluster[] = rawClusters.map((c) => ({ ...c, relScale: r3(Math.max(c.width, c.height) / emSize) }));

  const pb = unionBbox(sBoxes);
  const phraseBox: [number, number, number, number] = [r1(pb[0]), r1(pb[1]), r1(pb[2]), r1(pb[3])];
  const actualSpan = r1(isV ? pb[3] - pb[1] : pb[2] - pb[0]);
  const stitchedUnit = emSize * 1.12;
  const stitchedSpan = r1(clusters.length * stitchedUnit);
  const kerningPct = clusters.length > 1 && stitchedSpan > 0 ? Math.round(((actualSpan - stitchedSpan) / stitchedSpan) * 100) : 0;

  const kerningPairs: PhraseKerningPair[] = [];
  for (let i = 0; i < clusters.length - 1; i++) {
    const a = clusters[i], b = clusters[i + 1];
    const edgeGapPx = r1(isV ? b.bbox[1] - a.bbox[3] : b.bbox[0] - a.bbox[2]);
    const centerDist = isV ? b.cy - a.cy : b.cx - a.cx;
    const rawDelta = (centerDist - stitchedUnit) / stitchedUnit;
    kerningPairs.push({
      pairKey: `${a.char}|${b.char}`, leftChar: a.char, rightChar: b.char, fromIdx: i, toIdx: i + 1,
      edgeGapPx, kernEm: r4(Math.max(-0.45, Math.min(0.25, rawDelta))), pairPct: Math.round(rawDelta * 100),
    });
  }

  const ocrSubsequences = buildOcrSubsequences(clusters, mode, emSize);

  let baselineDeg = 0, baselineRmsPx = 0;
  if (clusters.length >= 2) {
    const xs = clusters.map((c) => (isV ? c.cy : c.cx)), ys = clusters.map((c) => (isV ? c.cx : c.cy));
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
    let num = 0, den = 0;
    for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
    const slope = den > 1 ? num / den : 0;
    baselineDeg = r1(Math.abs(Math.atan(slope) * (180 / Math.PI)));
    let sqSum = 0;
    for (let i = 0; i < xs.length; i++) sqSum += (ys[i] - (my + slope * (xs[i] - mx))) ** 2;
    baselineRmsPx = r1(Math.sqrt(sqSum / xs.length));
  }

  const interGaps: number[] = [], intraGaps: number[] = [];
  for (let i = 1; i < valid.length; i++) (breakSet.has(i) ? interGaps : intraGaps).push(gaps[i]);
  const avg = (arr: number[]) => (arr.length ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);

  let dtSum = 0, dtCount = 0;
  for (const s of valid) if (Array.isArray(s.dt)) {
    for (let i = 1; i < s.dt.length; i++) if (typeof s.dt[i] === 'number' && s.dt[i] > 0 && s.dt[i] < 250) { dtSum += s.dt[i]; dtCount++; }
  }
  const effectiveHz = dtCount > 0 ? Math.max(15, Math.min(480, Math.round(1000 / (dtSum / dtCount)))) : 0;

  return {
    phrase: cleanPhrase, chars, dir: mode, clusters, breakIndices, kerningPairs, ocrSubsequences,
    emSize, thresholdMs, kerningPct, baselineDeg, baselineRmsPx, meanInterMs: avg(interGaps),
    meanIntraMs: avg(intraGaps), effectiveHz, actualSpan, stitchedSpan, phraseBox,
  };
}
