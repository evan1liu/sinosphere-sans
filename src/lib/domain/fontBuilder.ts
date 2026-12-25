/**
 * Zero-dependency OpenType / TrueType (.ttf) community font generator for Sinosphere Sans.
 */
import type { Stroke } from '$lib/types';
import {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours,
} from './strokeOutline';
import {
  ByteWriter, calcTableChecksum, buildCmapTable, buildNameTable, buildMetricTables, packSfnt,
  type FontNameOptions, type MappedGlyph,
} from './sfntTables';

export {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours, calcTableChecksum,
};

export interface FontGlyphEntry {
  char?: string;
  codepoint?: number;
  strokes?: Stroke[];
  contours?: Stroke[];
  advanceWidth?: number;
}

export interface FontBuildOptions extends FontNameOptions {
  unitsPerEm?: number;
  ascender?: number;
  descender?: number;
  halfWidth?: number;
  timestamp?: Date | number;
  maxGlyphsPerFont?: number;
}

export interface FontBundlePart { filename: string; familyName: string; bytes: Uint8Array; }

const isNarrowCodepoint = (cp: number): boolean =>
  cp === 0x0020 || cp === 0x00a0 || cp === 0x00b7 || (cp >= 0x0021 && cp <= 0x007e) || (cp >= 0xff61 && cp <= 0xffdc);
const defaultAdvanceWidth = (cp: number, upm: number): number => (isNarrowCodepoint(cp) ? Math.round(upm * 0.5) : upm);

function makeNotdefContours(upm: number, ascender: number, descender: number): Stroke[] {
  const sf = upm / 1000, x0 = Math.round(120 * sf), x1 = Math.round(880 * sf);
  const y0 = Math.round(descender + 100 * sf), y1 = Math.round(ascender - 100 * sf), t = Math.max(20, Math.round(60 * sf));
  return [[[x0, y0], [x0, y1], [x1, y1], [x1, y0]], [[x0 + t, y0 + t], [x1 - t, y0 + t], [x1 - t, y1 - t], [x0 + t, y1 - t]]];
}

interface GlyphScratch { flags: Uint8Array; xBytes: Uint8Array; yBytes: Uint8Array; }

function encodeSimpleGlyph(glyf: ByteWriter, contours: Stroke[], scratch: GlyphScratch) {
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

function recordUnicodeRange(cp: number, ur: number[], state: { cp1: number }): void {
  const set = (bit: number) => { ur[bit >>> 5] = (ur[bit >>> 5] | (1 << (bit & 31))) >>> 0; };
  if (cp <= 0x007f) set(0);
  else if (cp >= 0x1100 && cp <= 0x11ff) { set(28); state.cp1 |= 1 << 19; }
  else if (cp >= 0x3000 && cp <= 0x303f) set(48);
  else if (cp >= 0x3040 && cp <= 0x309f) { set(49); state.cp1 |= 1 << 17; }
  else if (cp >= 0x30a0 && cp <= 0x30ff) { set(50); state.cp1 |= 1 << 17; }
  else if ((cp >= 0x3100 && cp <= 0x312f) || (cp >= 0x31a0 && cp <= 0x31bf)) { set(51); state.cp1 |= 1 << 20; }
  else if (cp >= 0x3130 && cp <= 0x318f) { set(52); state.cp1 |= 1 << 19; }
  else if (cp >= 0xac00 && cp <= 0xd7af) { set(56); state.cp1 |= 1 << 19; }
  else if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0x20000 && cp <= 0x2ee5d) || (cp >= 0x30000 && cp <= 0x323af)) {
    set(59); if (cp > 0xffff) set(57); state.cp1 |= (1 << 17) | (1 << 18) | (1 << 20);
  }
  else if (cp >= 0xf900 && cp <= 0xfaff) set(61);
  else if (cp >= 0xff00 && cp <= 0xffef) set(68);
  else if (cp > 0xffff) set(57);
}

function extractValidCodepoint(entry: FontGlyphEntry | null | undefined): number {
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
  const scratch: GlyphScratch = { flags: new Uint8Array(1024), xBytes: new Uint8Array(2048), yBytes: new Uint8Array(2048) };
  let maxPoints = 0, maxContours = 0, anyNonEmpty = false;
  let xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
  let advanceWidthMax = 0, minLSB = 32767, minRSB = 32767, xMaxExtent = -32768, sumAdv = 0, cntAdv = 0;

  const emitGlyph = (contours: Stroke[], advIn: number): void => {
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
  for (let i = 0; i < sortedCodepoints.length; i++) {
    const cp = sortedCodepoints[i], entry = byCodepoint.get(cp)!;
    mappedGlyphs[i] = { cp, gid: i + 1 };
    recordUnicodeRange(cp, unicodeRange, cpState);
    const aw = typeof entry.advanceWidth === 'number' && Number.isFinite(entry.advanceWidth) && entry.advanceWidth >= 0
      ? entry.advanceWidth : defaultAdvanceWidth(cp, unitsPerEm);
    const contours = Array.isArray(entry.contours) ? entry.contours : expandStrokesToContours(entry.strokes, halfWidth, expandOpts);
    emitGlyph(contours, aw);
  }
  const gidByCp = new Map(mappedGlyphs.map((m) => [m.cp, m.gid]));
  for (let cp = 0xf900; cp <= 0xfad9; cp++) {
    if (gidByCp.has(cp)) continue;
    const canon = String.fromCodePoint(cp).normalize('NFC').codePointAt(0);
    const canonGid = canon && canon !== cp ? gidByCp.get(canon) : undefined;
    if (canonGid) { mappedGlyphs.push({ cp, gid: canonGid }); recordUnicodeRange(cp, unicodeRange, cpState); }
  }
  mappedGlyphs.sort((a, b) => a.cp - b.cp);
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

  return packSfnt([
    ['OS/2', fixed['OS/2']], ['cmap', buildCmapTable(mappedGlyphs)], ['glyf', glyf.toUint8Array()],
    ['head', fixed.head], ['hhea', fixed.hhea], ['hmtx', hmtx.toUint8Array()],
    ['loca', loca.toUint8Array()], ['maxp', fixed.maxp], ['name', buildNameTable(opts)], ['post', fixed.post],
  ]);
}

const DEFAULT_MAX_GLYPHS_PER_FONT = 65000;

export function buildFontBundle(glyphEntries: Iterable<FontGlyphEntry> = [], opts: FontBuildOptions = {}): FontBundlePart[] {
  const { maxGlyphsPerFont: rawMax, ...fontOpts } = opts || {};
  const maxGlyphsPerFont = typeof rawMax === 'number' && Number.isInteger(rawMax) ? Math.max(1, Math.min(65533, rawMax)) : DEFAULT_MAX_GLYPHS_PER_FONT;
  const baseFamily = String(fontOpts.familyName || 'Sinosphere Sans');
  const filePrefix = baseFamily.replace(/[^A-Za-z0-9]/g, '') || 'SinosphereSans';

  const uniqueByCp = new Map<number, FontGlyphEntry>();
  if (glyphEntries && typeof glyphEntries[Symbol.iterator] === 'function') {
    for (const entry of glyphEntries) {
      const cp = extractValidCodepoint(entry);
      if (cp >= 0) uniqueByCp.set(cp, entry);
    }
  }
  if (uniqueByCp.size <= maxGlyphsPerFont) {
    return [{ filename: `${filePrefix}-Regular.ttf`, familyName: baseFamily, bytes: buildTrueTypeFont(Array.from(uniqueByCp.values()), { ...fontOpts, familyName: baseFamily }) }];
  }
  const bmpEntries: FontGlyphEntry[] = [], extEntries: FontGlyphEntry[] = [];
  for (const [cp, entry] of uniqueByCp.entries()) { if (cp <= 0xffff) bmpEntries.push(entry); else extEntries.push(entry); }
  const ordered = [...bmpEntries, ...extEntries];
  const bundle: FontBundlePart[] = [];
  for (let start = 0, partIdx = 0; start < ordered.length; start += maxGlyphsPerFont, partIdx++) {
    const chunk = ordered.slice(start, start + maxGlyphsPerFont);
    const filename = partIdx === 0 ? `${filePrefix}-Regular.ttf` : partIdx === 1 ? `${filePrefix}-Ext.ttf` : `${filePrefix}-Ext${partIdx}.ttf`;
    const familyName = partIdx === 0 ? baseFamily : partIdx === 1 ? `${baseFamily} Ext` : `${baseFamily} Ext ${partIdx}`;
    bundle.push({ filename, familyName, bytes: buildTrueTypeFont(chunk, { ...fontOpts, familyName }) });
  }
  return bundle;
}
