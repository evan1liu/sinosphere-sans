/**
 * Zero-dependency OpenType / TrueType (.ttf) community font generator for Sinosphere Sans.
 */
import type { Point, Stroke } from '../types';
import {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours,
} from './strokeOutline';
import { adaptiveStrokeWidth } from './strokePath';
import {
  emBoxOpticalStrokeScale, projectStrokesToEmBox, resolveGlyphEmBox, type EmBox,
} from './glyphBox';
import {
  ByteWriter, calcTableChecksum, buildCmapTable, buildKernTable, buildNameTable, buildMetricTables, packSfnt,
  type FontNameOptions, type GidKerningPair, type MappedGlyph,
} from './sfntTables';

import {
  FONT_PARTS, FONT_PART_BY_ID, FONT_PART_BY_FILENAME,
  buildFontFaceCss, classifyFontPart, getFontPartSpec,
  type FontPartId, type FontPartSpec,
} from './fontParts';

export {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours, calcTableChecksum,
  FONT_PARTS, FONT_PART_BY_ID, FONT_PART_BY_FILENAME,
  buildFontFaceCss, classifyFontPart, getFontPartSpec,
};
export type { FontPartId, FontPartSpec };

export const OPTICAL_METRICS_VERSION = 'tight-v2';

export function expandGlyphStrokes(
  strokes: ReadonlyArray<Stroke> | null | undefined,
  baseHalfWidth = DEFAULT_HALF_WIDTH,
  opts: { ascender?: number } = {}
): Stroke[] {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  let strokeCount = 0;
  for (let i = 0; i < strokes.length; i++) if (strokes[i]?.length) strokeCount++;
  if (strokeCount === 0) return [];
  return expandStrokesToContours(strokes, adaptiveStrokeWidth(baseHalfWidth, strokeCount), opts);
}

export function expandGlyphStrokesForCodepoint(
  cp: number,
  strokes: ReadonlyArray<Stroke> | null | undefined,
  baseHalfWidth = DEFAULT_HALF_WIDTH,
  opts: { ascender?: number; crowdRawBbox?: EmBox | null; k1Count?: number } = {}
): Stroke[] {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  const emBox = resolveGlyphEmBox(cp, opts.crowdRawBbox ?? null, opts.k1Count ?? 0);
  const strokesForFont = emBox ? projectStrokesToEmBox(strokes, emBox) : strokes;
  const effHalfWidth = baseHalfWidth * emBoxOpticalStrokeScale(emBox);
  return expandGlyphStrokes(strokesForFont, effHalfWidth, opts);
}

export interface FontGlyphEntry {
  char?: string;
  codepoint?: number;
  strokes?: Stroke[];
  contours?: Stroke[];
  advanceWidth?: number;
  crowdRawBbox?: EmBox | null;
  k1Count?: number;
}

export interface FontKerningPair {
  leftCp: number;
  rightCp: number;
  value: number;
}

export interface FontBuildOptions extends FontNameOptions {
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  halfWidth?: number;
  timestamp?: Date | number;
  maxGlyphsPerFont?: number;
  partId?: FontPartId;
  kerningPairs?: ReadonlyArray<FontKerningPair>;
}

export interface FontBundlePart {
  id: FontPartId;
  key: string;
  filename: string;
  familyName: string;
  unicodeRangeCss: string;
  glyphCount: number;
  bytes: Uint8Array;
}

export interface OpticalMetricsPolicy {
  sideBearing: number;
  minSideBearing: number;
  minAdvance: number;
  maxAdvance: number;
  targetScale: number;
}

export interface OpticalMetricsResult {
  contours: Stroke[];
  advanceWidth: number;
}

export interface GlyphScratch {
  flags: Uint8Array;
  xBytes: Uint8Array;
  yBytes: Uint8Array;
}

export interface EncodedGlyphInfo {
  empty: boolean;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  numPoints: number;
  numContours: number;
}

const isNarrowCodepoint = (cp: number): boolean =>
  cp === 0x0020 || cp === 0x00a0 || cp === 0x00b7 || (cp >= 0x0021 && cp <= 0x007e) || (cp >= 0xff61 && cp <= 0xffdc);

const isKanaCodepoint = (cp: number): boolean =>
  (cp >= 0x3040 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff);

const isCjkPunctCodepoint = (cp: number): boolean =>
  (cp >= 0x02c7 && cp <= 0x02d9) ||
  (cp >= 0x3001 && cp <= 0x303f && cp !== 0x3005 && cp !== 0x3006) ||
  (cp >= 0x2010 && cp <= 0x203f) ||
  (cp >= 0xff01 && cp <= 0xff60);

export function defaultAdvanceWidth(cp: number, upm: number): number {
  if (cp === 0x0020 || cp === 0x00a0) return Math.round(upm * 0.40);
  if (cp === 0x3000) return Math.round(upm * 0.84);
  return isNarrowCodepoint(cp) ? Math.round(upm * 0.5) : upm;
}

export function getOpticalMetricsPolicy(cp: number, upm: number): OpticalMetricsPolicy {
  const sf = upm / 1000;
  if (isNarrowCodepoint(cp)) {
    return {
      sideBearing: 46 * sf,
      minSideBearing: 34 * sf,
      minAdvance: 260 * sf,
      maxAdvance: 660 * sf,
      targetScale: 1.10,
    };
  }
  if (isCjkPunctCodepoint(cp)) {
    return {
      sideBearing: 54 * sf,
      minSideBearing: 40 * sf,
      minAdvance: 380 * sf,
      maxAdvance: 880 * sf,
      targetScale: 1.10,
    };
  }
  if (isKanaCodepoint(cp)) {
    return {
      sideBearing: 48 * sf,
      minSideBearing: 38 * sf,
      minAdvance: 500 * sf,
      maxAdvance: 880 * sf,
      targetScale: 1.11,
    };
  }
  return {
    sideBearing: 52 * sf,
    minSideBearing: 42 * sf,
    minAdvance: 620 * sf,
    maxAdvance: 920 * sf,
    targetScale: 1.11,
  };
}

/**
 * Scales contours isotropically around the optical canvas center (upm/2, ascender - upm/2),
 * clamps cleanly inside vertical ascender/descender bounds and horizontal maxAdvance margins,
 * and shifts contour x coordinates so glyf.xMin === targetLSB (preserving hmtx.lsb === glyf.xMin).
 */
export function applyOpticalMetrics(
  contours: ReadonlyArray<Stroke>,
  cp: number,
  opts: { unitsPerEm?: number; ascender?: number; descender?: number } = {}
): OpticalMetricsResult {
  const upm = typeof opts.unitsPerEm === 'number' && Number.isFinite(opts.unitsPerEm) ? Math.round(opts.unitsPerEm) : FONT_UNITS_PER_EM;
  const ascender = typeof opts.ascender === 'number' && Number.isFinite(opts.ascender) ? Math.round(opts.ascender) : FONT_ASCENDER;
  const descender = typeof opts.descender === 'number' && Number.isFinite(opts.descender) ? Math.round(opts.descender) : FONT_DESCENDER;

  if (!contours || contours.length === 0) {
    return { contours: [], advanceWidth: defaultAdvanceWidth(cp, upm) };
  }

  let rawXMin = Infinity, rawYMin = Infinity, rawXMax = -Infinity, rawYMax = -Infinity;
  let totalPts = 0;
  for (let c = 0; c < contours.length; c++) {
    const ct = contours[c];
    for (let i = 0; i < ct.length; i++) {
      const x = ct[i][0], y = ct[i][1];
      if (x < rawXMin) rawXMin = x;
      if (x > rawXMax) rawXMax = x;
      if (y < rawYMin) rawYMin = y;
      if (y > rawYMax) rawYMax = y;
      totalPts++;
    }
  }
  if (totalPts === 0 || !Number.isFinite(rawXMin)) {
    return { contours: [], advanceWidth: defaultAdvanceWidth(cp, upm) };
  }

  const sf = upm / 1000;
  const policy = getOpticalMetricsPolicy(cp, upm);
  const cy = ascender - upm * 0.5;
  const padY = Math.round(24 * sf);
  const maxY = ascender - padY;
  const minY = descender + padY;

  const scaleUp = rawYMax > cy ? (maxY - cy) / (rawYMax - cy) : Infinity;
  const scaleDn = rawYMin < cy ? (cy - minY) / (cy - rawYMin) : Infinity;
  const rawW = Math.max(0, rawXMax - rawXMin);
  const maxInkW = Math.max(1, policy.maxAdvance - 2 * policy.minSideBearing);
  const scaleX = rawW > 0 ? maxInkW / rawW : policy.targetScale;

  let effScale = Math.min(policy.targetScale, scaleUp, scaleDn, scaleX);
  if (!Number.isFinite(effScale) || effScale <= 0) effScale = 1;
  else if (effScale < 0.2) effScale = 0.2;

  const scaledW = rawW * effScale;
  // Thin single-stroke ideographs (e.g. 丨 U+4E28) center inside a balanced 520-unit box
  // rather than collapsing to 120 or forcing a full 620-unit gap.
  const effectiveMinAdv =
    rawW < 260 * sf && policy.minAdvance > 520 * sf ? Math.round(520 * sf) : Math.round(policy.minAdvance);
  const rawAdv = Math.round(scaledW + 2 * policy.sideBearing);
  const advanceWidth = Math.max(effectiveMinAdv, Math.min(Math.round(policy.maxAdvance), rawAdv));
  const targetLSB = Math.round((advanceWidth - scaledW) * 0.5);

  const transformed: Stroke[] = new Array(contours.length);
  for (let c = 0; c < contours.length; c++) {
    const ct = contours[c];
    const next: Stroke = new Array(ct.length);
    for (let i = 0; i < ct.length; i++) {
      const nx = Math.round((ct[i][0] - rawXMin) * effScale + targetLSB);
      const ny = Math.round(cy + (ct[i][1] - cy) * effScale);
      next[i] = [nx, ny] as Point;
    }
    transformed[c] = next;
  }

  return { contours: transformed, advanceWidth };
}

export function makeNotdefContours(upm: number, ascender: number, descender: number): Stroke[] {
  const sf = upm / 1000, x0 = Math.round(120 * sf), x1 = Math.round(880 * sf);
  const y0 = Math.round(descender + 100 * sf), y1 = Math.round(ascender - 100 * sf), t = Math.max(20, Math.round(60 * sf));
  return [[[x0, y0], [x0, y1], [x1, y1], [x1, y0]], [[x0 + t, y0 + t], [x1 - t, y0 + t], [x1 - t, y1 - t], [x0 + t, y1 - t]]];
}

export function createGlyphScratch(): GlyphScratch {
  return { flags: new Uint8Array(1024), xBytes: new Uint8Array(2048), yBytes: new Uint8Array(2048) };
}

export function encodeSimpleGlyph(glyf: ByteWriter, contours: ReadonlyArray<Stroke>, scratch: GlyphScratch): EncodedGlyphInfo {
  if (!contours || contours.length === 0) return { empty: true, xMin: 0, yMin: 0, xMax: 0, yMax: 0, numPoints: 0, numContours: 0 };
  let totalPoints = 0, xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
  for (let c = 0; c < contours.length; c++) {
    const ct = contours[c];
    for (let i = 0; i < ct.length; i++) {
      const x = ct[i][0], y = ct[i][1];
      if (x < xMin) xMin = x; if (x > xMax) xMax = x;
      if (y < yMin) yMin = y; if (y > yMax) yMax = y;
    }
    totalPoints += ct.length;
  }
  if (totalPoints === 0) return { empty: true, xMin: 0, yMin: 0, xMax: 0, yMax: 0, numPoints: 0, numContours: 0 };
  if (scratch.flags.length < totalPoints) {
    const cap = Math.max(totalPoints * 2, 1024);
    scratch.flags = new Uint8Array(cap); scratch.xBytes = new Uint8Array(cap * 2); scratch.yBytes = new Uint8Array(cap * 2);
  }
  const { flags, xBytes, yBytes } = scratch;
  let xLen = 0, yLen = 0, prevX = 0, prevY = 0, ptIdx = 0;
  for (let c = 0; c < contours.length; c++) {
    const ct = contours[c];
    for (let i = 0; i < ct.length; i++) {
      const dx = ct[i][0] - prevX, dy = ct[i][1] - prevY;
      prevX = ct[i][0]; prevY = ct[i][1];
      let flag = 0x01;
      if (dx === 0) flag |= 0x10;
      else if (dx >= -255 && dx <= 255) { flag |= dx > 0 ? 0x12 : 0x02; xBytes[xLen++] = dx > 0 ? dx : -dx; }
      else { xBytes[xLen++] = (dx >> 8) & 0xff; xBytes[xLen++] = dx & 0xff; }
      if (dy === 0) flag |= 0x20;
      else if (dy >= -255 && dy <= 255) { flag |= dy > 0 ? 0x24 : 0x04; yBytes[yLen++] = dy > 0 ? dy : -dy; }
      else { yBytes[yLen++] = (dy >> 8) & 0xff; yBytes[yLen++] = dy & 0xff; }
      flags[ptIdx++] = flag;
    }
  }
  const numContours = contours.length;
  glyf.ensure(12 + numContours * 2 + totalPoints + xLen + yLen + 4);
  glyf.u16s([numContours & 0xffff, xMin & 0xffff, yMin & 0xffff, xMax & 0xffff, yMax & 0xffff]);
  for (let c = 0, endPt = -1; c < numContours; c++) { endPt += contours[c].length; glyf.u16(endPt); }
  glyf.u16(0);
  for (let i = 0; i < totalPoints; ) {
    const f = flags[i]; let run = 1;
    while (i + run < totalPoints && flags[i + run] === f && run < 256) run++;
    if (run >= 3) { glyf.u8(f | 0x08); glyf.u8(run - 1); }
    else { for (let k = 0; k < run; k++) glyf.u8(f); }
    i += run;
  }
  glyf.bytes(xBytes.subarray(0, xLen));
  glyf.bytes(yBytes.subarray(0, yLen));
  glyf.pad4();
  return { empty: false, xMin, yMin, xMax, yMax, numPoints: totalPoints, numContours };
}

export function recordUnicodeRange(cp: number, ur: number[], state: { cp1: number }): void {
  const set = (bit: number) => { ur[bit >>> 5] = (ur[bit >>> 5] | (1 << (bit & 31))) >>> 0; };
  if (cp > 0xffff) set(57);
  if (cp <= 0x007f) set(0);
  else if (cp <= 0x00ff) set(1);
  else if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0xa960 && cp <= 0xa97f) || (cp >= 0xd7b0 && cp <= 0xd7ff)) {
    set(28); state.cp1 |= 1 << 19;
  }
  else if (cp >= 0x2000 && cp <= 0x206f) set(31);
  else if (cp >= 0x3000 && cp <= 0x303f) set(48);
  else if (cp >= 0x3040 && cp <= 0x309f) { set(49); state.cp1 |= 1 << 17; }
  else if ((cp >= 0x30a0 && cp <= 0x30ff) || (cp >= 0x31f0 && cp <= 0x31ff)) { set(50); state.cp1 |= 1 << 17; }
  else if ((cp >= 0x3100 && cp <= 0x312f) || (cp >= 0x31a0 && cp <= 0x31bf)) { set(51); state.cp1 |= 1 << 20; }
  else if (cp >= 0x3130 && cp <= 0x318f) { set(52); state.cp1 |= 1 << 19; }
  else if (cp >= 0xac00 && cp <= 0xd7af) { set(56); state.cp1 |= 1 << 19; }
  else if (
    (cp >= 0x2e80 && cp <= 0x2eff) || (cp >= 0x2f00 && cp <= 0x2fdf) || (cp >= 0x2ff0 && cp <= 0x2fff) ||
    (cp >= 0x3190 && cp <= 0x319f) || (cp >= 0x31c0 && cp <= 0x31ef) ||
    (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x20000 && cp <= 0x2f7ff) || (cp >= 0x30000 && cp <= 0x39fff) ||
    (cp >= 0x3d000 && cp <= 0x3fc3f)
  ) {
    set(59); state.cp1 |= (1 << 17) | (1 << 18) | (1 << 20);
  }
  else if ((cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x2f800 && cp <= 0x2fa1f)) {
    set(61); state.cp1 |= (1 << 17) | (1 << 18) | (1 << 20);
  }
  else if (cp >= 0xff00 && cp <= 0xffef) set(68);
  else if ((cp >= 0x4dc0 && cp <= 0x4dff) || (cp >= 0x1d300 && cp <= 0x1d35f)) set(98);
  else if (cp >= 0x1d360 && cp <= 0x1d37f) set(111);
  else if (cp >= 0x16fe0 && cp <= 0x16fff) set(48);
  else if (cp >= 0x1aff0 && cp <= 0x1b16f) { set(49); state.cp1 |= 1 << 17; }
}

export function addCjkCompatAliases(
  mappedGlyphs: MappedGlyph[],
  unicodeRange: number[],
  cpState: { cp1: number },
  partId?: FontPartId
): void {
  const ranges: ReadonlyArray<readonly [number, number]> =
    partId === 'regular' || partId === undefined
      ? [[0xf900, 0xfad9]]
      : partId === 'ext-a'
        ? [[0x2f800, 0x2fa1d]]
        : [];
  if (ranges.length === 0) return;
  const gidByCp = new Map(mappedGlyphs.map((m) => [m.cp, m.gid]));
  for (const [start, end] of ranges) {
    for (let cp = start; cp <= end; cp++) {
      if (gidByCp.has(cp)) continue;
      const canon = String.fromCodePoint(cp).normalize('NFC').codePointAt(0);
      const canonGid = canon && canon !== cp ? gidByCp.get(canon) : undefined;
      if (canonGid) {
        mappedGlyphs.push({ cp, gid: canonGid });
        recordUnicodeRange(cp, unicodeRange, cpState);
      }
    }
  }
  mappedGlyphs.sort((a, b) => a.cp - b.cp);
}

export function extractValidCodepoint(entry: FontGlyphEntry | null | undefined): number {
  if (!entry) return -1;
  const cp = typeof entry.codepoint === 'number' && Number.isInteger(entry.codepoint)
    ? entry.codepoint
    : typeof entry.char === 'string' && entry.char.length > 0 ? (entry.char.codePointAt(0) ?? -1) : -1;
  return cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xffff ? -1 : cp;
}

export function buildTrueTypeFont(glyphEntries: Iterable<FontGlyphEntry> = [], opts: FontBuildOptions = {}): Uint8Array {
  const unitsPerEm = typeof opts.unitsPerEm === 'number' && Number.isFinite(opts.unitsPerEm) ? Math.round(opts.unitsPerEm) : FONT_UNITS_PER_EM;
  const ascender = typeof opts.ascender === 'number' && Number.isFinite(opts.ascender) ? Math.round(opts.ascender) : FONT_ASCENDER;
  const descender = typeof opts.descender === 'number' && Number.isFinite(opts.descender) ? Math.round(opts.descender) : FONT_DESCENDER;
  const halfWidth = typeof opts.halfWidth === 'number' && Number.isFinite(opts.halfWidth) ? opts.halfWidth : DEFAULT_HALF_WIDTH;
  const timestampMs = opts.timestamp instanceof Date ? opts.timestamp.getTime() : typeof opts.timestamp === 'number' && Number.isFinite(opts.timestamp) ? opts.timestamp : Date.now();
  const vendorId = String(opts.vendorId || 'SINO').padEnd(4, ' ').slice(0, 4);

  const byCodepoint = new Map<number, FontGlyphEntry>();
  if (glyphEntries && typeof glyphEntries[Symbol.iterator] === 'function') {
    for (const entry of glyphEntries) {
      const cp = extractValidCodepoint(entry);
      if (cp >= 0) byCodepoint.set(cp, entry);
    }
  }
  if (!byCodepoint.has(0x0020)) {
    byCodepoint.set(0x0020, { char: ' ', codepoint: 0x0020, strokes: [], advanceWidth: defaultAdvanceWidth(0x0020, unitsPerEm) });
  }
  const sortedCodepoints = Array.from(byCodepoint.keys()).sort((a, b) => a - b);
  const numGlyphs = 1 + sortedCodepoints.length;
  if (numGlyphs > 65535) throw new RangeError(`TrueType SFNT supports at most 65,535 glyphs (received ${numGlyphs})`);

  const glyf = new ByteWriter(Math.max(4096, numGlyphs * 320)), loca = new ByteWriter((numGlyphs + 1) * 4), hmtx = new ByteWriter(numGlyphs * 4);
  const scratch = createGlyphScratch();
  let maxPoints = 0, maxContours = 0, anyNonEmpty = false;
  let xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
  let advanceWidthMax = 0, minLSB = 32767, minRSB = 32767, xMaxExtent = -32768, sumAdv = 0, cntAdv = 0;

  const emitGlyph = (contours: ReadonlyArray<Stroke>, advIn: number): void => {
    const aw = Math.max(0, Math.min(65535, Math.round(advIn)));
    if (aw > advanceWidthMax) advanceWidthMax = aw;
    if (aw > 0) { sumAdv += aw; cntAdv++; }
    loca.u32(glyf.len);
    const info = encodeSimpleGlyph(glyf, contours, scratch);
    const lsb = info.empty ? 0 : info.xMin;
    hmtx.u16(aw); hmtx.i16(lsb);
    if (!info.empty) {
      anyNonEmpty = true;
      if (info.numPoints > maxPoints) maxPoints = info.numPoints;
      if (info.numContours > maxContours) maxContours = info.numContours;
      if (info.xMin < xMin) xMin = info.xMin; if (info.yMin < yMin) yMin = info.yMin;
      if (info.xMax > xMax) xMax = info.xMax; if (info.yMax > yMax) yMax = info.yMax;
      const extent = lsb + (info.xMax - info.xMin), rsb = aw - extent;
      if (lsb < minLSB) minLSB = lsb; if (rsb < minRSB) minRSB = rsb; if (extent > xMaxExtent) xMaxExtent = extent;
    }
  };

  emitGlyph(makeNotdefContours(unitsPerEm, ascender, descender), unitsPerEm);
  const mappedGlyphs: MappedGlyph[] = new Array(sortedCodepoints.length);
  const unicodeRange = [0, 0, 0, 0], cpState = { cp1: 1 }, expandOpts = { ascender };
  const metricOpts = { unitsPerEm, ascender, descender };
  for (let i = 0; i < sortedCodepoints.length; i++) {
    const cp = sortedCodepoints[i], entry = byCodepoint.get(cp)!;
    mappedGlyphs[i] = { cp, gid: i + 1 };
    recordUnicodeRange(cp, unicodeRange, cpState);
    const rawContours = Array.isArray(entry.contours)
      ? entry.contours
      : expandGlyphStrokesForCodepoint(cp, entry.strokes, halfWidth, {
        ascender,
        crowdRawBbox: entry.crowdRawBbox ?? null,
        k1Count: entry.k1Count ?? 0,
      });
    const hasExplicitAdv = typeof entry.advanceWidth === 'number' && Number.isFinite(entry.advanceWidth) && entry.advanceWidth >= 0;
    if (hasExplicitAdv) {
      emitGlyph(rawContours, entry.advanceWidth!);
    } else {
      const fitted = applyOpticalMetrics(rawContours, cp, metricOpts);
      emitGlyph(fitted.contours, fitted.advanceWidth);
    }
  }
  addCjkCompatAliases(mappedGlyphs, unicodeRange, cpState, opts.partId);
  loca.u32(glyf.len);
  if (!anyNonEmpty) { xMin = yMin = xMax = yMax = minLSB = minRSB = xMaxExtent = 0; }

  const verMatch = String(opts.version || '1.000').match(/(\d+(?:\.\d+)?)/);
  const fontRevision = verMatch && Number(verMatch[1]) > 0 ? Math.round(Number(verMatch[1]) * 65536) : 0x00010000;
  const lastMappedCp = mappedGlyphs.length > 0 ? mappedGlyphs[mappedGlyphs.length - 1].cp : 0;
  const fixed = buildMetricTables({
    unitsPerEm, ascender, descender, timestampMs, fontRevision, vendorId, numGlyphs, maxPoints, maxContours,
    xMin, yMin, xMax, yMax, advanceWidthMax, minLSB, minRSB, xMaxExtent,
    avgCharWidth: cntAdv > 0 ? Math.round(sumAdv / cntAdv) : unitsPerEm,
    firstCharIndex: mappedGlyphs.length > 0 ? Math.min(mappedGlyphs[0].cp, 0xffff) : 0,
    lastCharIndex: Math.min(lastMappedCp, 0xffff), unicodeRange, codePage1: cpState.cp1,
  });

  const tables: Array<[string, Uint8Array]> = [
    ['OS/2', fixed['OS/2']], ['cmap', buildCmapTable(mappedGlyphs)], ['glyf', glyf.toUint8Array()],
    ['head', fixed.head], ['hhea', fixed.hhea], ['hmtx', hmtx.toUint8Array()],
    ['loca', loca.toUint8Array()], ['maxp', fixed.maxp], ['name', buildNameTable(opts)], ['post', fixed.post],
  ];
  if (Array.isArray(opts.kerningPairs) && opts.kerningPairs.length > 0) {
    const gidByCp = new Map<number, number>(mappedGlyphs.map((m) => [m.cp, m.gid]));
    const gidPairs: GidKerningPair[] = [];
    for (let i = 0; i < opts.kerningPairs.length; i++) {
      const p = opts.kerningPairs[i];
      if (!p) continue;
      const leftGid = gidByCp.get(p.leftCp);
      const rightGid = gidByCp.get(p.rightCp);
      if (leftGid !== undefined && rightGid !== undefined) {
        gidPairs.push({ leftGid, rightGid, value: p.value });
      }
    }
    const kernBytes = buildKernTable(gidPairs);
    if (kernBytes) tables.push(['kern', kernBytes]);
  }
  return packSfnt(tables);
}

export function buildFontBundle(glyphEntries: Iterable<FontGlyphEntry> = [], opts: FontBuildOptions = {}): FontBundlePart[] {
  const { maxGlyphsPerFont: _unusedMax, ...fontOpts } = opts || {};
  const baseFamily = String(fontOpts.familyName || 'Sinosphere Sans');
  const buckets: Record<FontPartId, Map<number, FontGlyphEntry>> = {
    regular: new Map(),
    'ext-a': new Map(),
    'ext-b': new Map(),
    historical: new Map(),
  };

  if (glyphEntries && typeof glyphEntries[Symbol.iterator] === 'function') {
    for (const entry of glyphEntries) {
      const cp = extractValidCodepoint(entry);
      if (cp >= 0) buckets[classifyFontPart(cp)].set(cp, entry);
    }
  }

  const bundle: FontBundlePart[] = [];
  for (const part of FONT_PARTS) {
    const map = buckets[part.id];
    if (map.size === 0) continue;
    const spec = getFontPartSpec(part.id, baseFamily);
    bundle.push({
      id: spec.id,
      key: spec.key,
      filename: spec.filename,
      familyName: spec.familyName,
      unicodeRangeCss: spec.unicodeRangeCss,
      glyphCount: map.size,
      bytes: buildTrueTypeFont(Array.from(map.values()), { ...fontOpts, familyName: spec.familyName, partId: spec.id }),
    });
  }

  if (bundle.length === 0) {
    const spec = getFontPartSpec('regular', baseFamily);
    bundle.push({
      id: spec.id,
      key: spec.key,
      filename: spec.filename,
      familyName: spec.familyName,
      unicodeRangeCss: spec.unicodeRangeCss,
      glyphCount: 0,
      bytes: buildTrueTypeFont([], { ...fontOpts, familyName: spec.familyName, partId: 'regular' }),
    });
  }
  return bundle;
}
