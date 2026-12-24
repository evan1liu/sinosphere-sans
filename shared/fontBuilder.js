/**
 * Zero-dependency OpenType / TrueType (.ttf) community font generator for Sinosphere Sans.
 * Works identically in Browser and Node.js; produces valid installable CC0 `.ttf` files
 * for macOS Font Book, Windows, Linux, iOS, and CSS `@font-face`.
 */

import {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours,
} from './strokeOutline.js';
import {
  ByteWriter, calcTableChecksum, buildCmapTable, buildNameTable, buildMetricTables, packSfnt,
} from './sfntTables.js';

export {
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
  smoothStrokePoints, expandStrokesToContours, calcTableChecksum,
};

const isNarrowCodepoint = (cp) =>
  cp === 0x0020 || cp === 0x00a0 || cp === 0x00b7 ||
  (cp >= 0x0021 && cp <= 0x007e) || (cp >= 0xff61 && cp <= 0xffdc);

const defaultAdvanceWidth = (cp, upm) => (isNarrowCodepoint(cp) ? Math.round(upm * 0.5) : upm);

function makeNotdefContours(upm, ascender, descender) {
  const sf = upm / 1000;
  const x0 = Math.round(120 * sf), x1 = Math.round(880 * sf);
  const y0 = Math.round(descender + 100 * sf), y1 = Math.round(ascender - 100 * sf);
  const t = Math.max(20, Math.round(60 * sf));
  // Outer rectangle CW + inner cutout CCW in Y-up TrueType space -> crisp hollow tofu box
  return [
    [[x0, y0], [x0, y1], [x1, y1], [x1, y0]],
    [[x0 + t, y0 + t], [x1 - t, y0 + t], [x1 - t, y1 - t], [x0 + t, y1 - t]],
  ];
}

function encodeSimpleGlyph(glyf, contours, scratch) {
  if (!contours || contours.length === 0) {
    return { empty: true, xMin: 0, yMin: 0, xMax: 0, yMax: 0, numPoints: 0, numContours: 0 };
  }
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
    scratch.flags = new Uint8Array(cap);
    scratch.xBytes = new Uint8Array(cap * 2);
    scratch.yBytes = new Uint8Array(cap * 2);
  }
  const { flags, xBytes, yBytes } = scratch;
  let xLen = 0, yLen = 0, prevX = 0, prevY = 0, ptIdx = 0;
  for (let c = 0; c < contours.length; c++) {
    const ct = contours[c];
    for (let i = 0; i < ct.length; i++) {
      const dx = ct[i][0] - prevX, dy = ct[i][1] - prevY;
      prevX = ct[i][0]; prevY = ct[i][1];
      let flag = 0x01; // ON_CURVE_POINT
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
  glyf.u16(0); // instructionLength = 0

  for (let i = 0; i < totalPoints; ) {
    const f = flags[i];
    let run = 1;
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

function recordUnicodeRange(cp, ur, state) {
  const set = (bit) => { ur[bit >>> 5] = (ur[bit >>> 5] | (1 << (bit & 31))) >>> 0; };
  if (cp <= 0x007f) set(0);
  else if (cp >= 0x1100 && cp <= 0x11ff) { set(28); state.cp1 |= 1 << 19; }
  else if (cp >= 0x3000 && cp <= 0x303f) set(48);
  else if (cp >= 0x3040 && cp <= 0x309f) { set(49); state.cp1 |= 1 << 17; }
  else if (cp >= 0x30a0 && cp <= 0x30ff) { set(50); state.cp1 |= 1 << 17; }
  else if ((cp >= 0x3100 && cp <= 0x312f) || (cp >= 0x31a0 && cp <= 0x31bf)) { set(51); state.cp1 |= 1 << 20; }
  else if (cp >= 0x3130 && cp <= 0x318f) { set(52); state.cp1 |= 1 << 19; }
  else if (cp >= 0xac00 && cp <= 0xd7af) { set(56); state.cp1 |= 1 << 19; }
  else if (
    (cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2ee5d) || (cp >= 0x30000 && cp <= 0x323af)
  ) { set(59); if (cp > 0xffff) set(57); state.cp1 |= (1 << 17) | (1 << 18) | (1 << 20); }
  else if (cp >= 0xf900 && cp <= 0xfaff) set(61);
  else if (cp >= 0xff00 && cp <= 0xffef) set(68);
  else if (cp > 0xffff) set(57);
}

/**
 * Builds a complete, spec-compliant TrueType (`.ttf`) binary font from glyph entries.
 * Automatically inserts `.notdef` (GID 0) and space `U+0020`.
 */
export function buildTrueTypeFont(glyphEntries = [], opts = {}) {
  const unitsPerEm = Number.isFinite(opts.unitsPerEm) ? Math.round(opts.unitsPerEm) : FONT_UNITS_PER_EM;
  const ascender = Number.isFinite(opts.ascender) ? Math.round(opts.ascender) : FONT_ASCENDER;
  const descender = Number.isFinite(opts.descender) ? Math.round(opts.descender) : FONT_DESCENDER;
  const halfWidth = Number.isFinite(opts.halfWidth) ? opts.halfWidth : DEFAULT_HALF_WIDTH;
  const timestampMs = opts.timestamp instanceof Date
    ? opts.timestamp.getTime() : Number.isFinite(opts.timestamp) ? opts.timestamp : Date.now();
  const vendorId = String(opts.vendorId || 'SINO').padEnd(4, ' ').slice(0, 4);

  const byCodepoint = new Map();
  if (glyphEntries && typeof glyphEntries[Symbol.iterator] === 'function') {
    for (const entry of glyphEntries) {
      if (!entry) continue;
      const cp = Number.isInteger(entry.codepoint)
        ? entry.codepoint
        : typeof entry.char === 'string' && entry.char.length > 0 ? entry.char.codePointAt(0) : -1;
      if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xffff) continue;
      byCodepoint.set(cp, entry);
    }
  }
  if (!byCodepoint.has(0x0020)) {
    byCodepoint.set(0x0020, { char: ' ', codepoint: 0x0020, strokes: [], advanceWidth: defaultAdvanceWidth(0x0020, unitsPerEm) });
  }

  const sortedCodepoints = Array.from(byCodepoint.keys()).sort((a, b) => a - b);
  const numGlyphs = 1 + sortedCodepoints.length;
  if (numGlyphs > 65535) throw new RangeError(`TrueType SFNT supports at most 65,535 glyphs (received ${numGlyphs})`);

  const glyf = new ByteWriter(Math.max(4096, numGlyphs * 320));
  const loca = new ByteWriter((numGlyphs + 1) * 4);
  const hmtx = new ByteWriter(numGlyphs * 4);
  const scratch = { flags: new Uint8Array(1024), xBytes: new Uint8Array(2048), yBytes: new Uint8Array(2048) };

  let maxPoints = 0, maxContours = 0, anyNonEmpty = false;
  let xMin = 32767, yMin = 32767, xMax = -32768, yMax = -32768;
  let advanceWidthMax = 0, minLSB = 32767, minRSB = 32767, xMaxExtent = -32768, sumAdv = 0, cntAdv = 0;

  const emitGlyph = (contours, advIn) => {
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

  // GID 0: .notdef
  emitGlyph(makeNotdefContours(unitsPerEm, ascender, descender), unitsPerEm);

  // GID 1..N-1: sorted Unicode glyphs
  const mappedGlyphs = new Array(sortedCodepoints.length);
  const unicodeRange = [0, 0, 0, 0], cpState = { cp1: 1 }, expandOpts = { ascender };
  for (let i = 0; i < sortedCodepoints.length; i++) {
    const cp = sortedCodepoints[i], entry = byCodepoint.get(cp);
    mappedGlyphs[i] = { cp, gid: i + 1 };
    recordUnicodeRange(cp, unicodeRange, cpState);
    const aw = Number.isFinite(entry.advanceWidth) && entry.advanceWidth >= 0
      ? entry.advanceWidth : defaultAdvanceWidth(cp, unitsPerEm);
    const contours = Array.isArray(entry.contours)
      ? entry.contours : expandStrokesToContours(entry.strokes, halfWidth, expandOpts);
    emitGlyph(contours, aw);
  }
  // Auto-alias Unicode CJK Compatibility Ideographs (U+F900..U+FAD9) to their canonical NFC glyph
  const gidByCp = new Map(mappedGlyphs.map((m) => [m.cp, m.gid]));
  for (let cp = 0xf900; cp <= 0xfad9; cp++) {
    if (gidByCp.has(cp)) continue;
    const canon = String.fromCodePoint(cp).normalize('NFC').codePointAt(0);
    const canonGid = canon && canon !== cp ? gidByCp.get(canon) : undefined;
    if (canonGid) {
      mappedGlyphs.push({ cp, gid: canonGid });
      recordUnicodeRange(cp, unicodeRange, cpState);
    }
  }
  mappedGlyphs.sort((a, b) => a.cp - b.cp);

  loca.u32(glyf.len);
  if (!anyNonEmpty) { xMin = yMin = xMax = yMax = minLSB = minRSB = xMaxExtent = 0; }

  const verMatch = String(opts.version || '1.000').match(/(\d+(?:\.\d+)?)/);
  const fontRevision = verMatch && Number(verMatch[1]) > 0 ? Math.round(Number(verMatch[1]) * 65536) : 0x00010000;
  const lastMappedCp = mappedGlyphs.length > 0 ? mappedGlyphs[mappedGlyphs.length - 1].cp : 0;
  const fixed = buildMetricTables({
    unitsPerEm, ascender, descender, timestampMs, fontRevision, vendorId,
    numGlyphs, maxPoints, maxContours, xMin, yMin, xMax, yMax,
    advanceWidthMax, minLSB, minRSB, xMaxExtent,
    avgCharWidth: cntAdv > 0 ? Math.round(sumAdv / cntAdv) : unitsPerEm,
    firstCharIndex: mappedGlyphs.length > 0 ? Math.min(mappedGlyphs[0].cp, 0xffff) : 0,
    lastCharIndex: Math.min(lastMappedCp, 0xffff),
    unicodeRange, codePage1: cpState.cp1,
  });

  return packSfnt([
    ['OS/2', fixed['OS/2']], ['cmap', buildCmapTable(mappedGlyphs)], ['glyf', glyf.toUint8Array()],
    ['head', fixed.head], ['hhea', fixed.hhea], ['hmtx', hmtx.toUint8Array()],
    ['loca', loca.toUint8Array()], ['maxp', fixed.maxp], ['name', buildNameTable(opts)], ['post', fixed.post],
  ]);
}

const DEFAULT_MAX_GLYPHS_PER_FONT = 65000;

function extractValidCodepoint(entry) {
  if (!entry) return -1;
  const cp = Number.isInteger(entry.codepoint)
    ? entry.codepoint
    : typeof entry.char === 'string' && entry.char.length > 0 ? entry.char.codePointAt(0) : -1;
  if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xffff) return -1;
  return cp;
}

/**
 * Builds one or more spec-compliant `.ttf` font files, automatically partitioning
 * when mapped glyphs exceed the OpenType `uint16` `maxp.numGlyphs` budget (`<= 65,000`
 * per font file, leaving headroom for `.notdef` and `U+0020`).
 *
 * - `<= maxGlyphsPerFont`: returns `[{ filename: 'SinosphereSans-Regular.ttf', bytes }]`.
 * - `> maxGlyphsPerFont`: keeps all BMP + top entries in `SinosphereSans-Regular.ttf`
 *   (family `'Sinosphere Sans'`) and remaining Extension glyphs in `SinosphereSans-Ext.ttf`
 *   (family `'Sinosphere Sans Ext'`, plus `-Ext2.ttf` etc. if ever > 2× budget).
 */
export function buildFontBundle(glyphEntries = [], opts = {}) {
  const { maxGlyphsPerFont: rawMax, ...fontOpts } = opts || {};
  const maxGlyphsPerFont = Number.isInteger(rawMax)
    ? Math.max(1, Math.min(65533, rawMax))
    : DEFAULT_MAX_GLYPHS_PER_FONT;
  const baseFamily = String(fontOpts.familyName || 'Sinosphere Sans');
  const filePrefix = baseFamily.replace(/[^A-Za-z0-9]/g, '') || 'SinosphereSans';

  const uniqueByCp = new Map();
  if (glyphEntries && typeof glyphEntries[Symbol.iterator] === 'function') {
    for (const entry of glyphEntries) {
      const cp = extractValidCodepoint(entry);
      if (cp < 0) continue;
      uniqueByCp.set(cp, entry);
    }
  }

  if (uniqueByCp.size <= maxGlyphsPerFont) {
    return [
      {
        filename: `${filePrefix}-Regular.ttf`,
        familyName: baseFamily,
        bytes: buildTrueTypeFont(Array.from(uniqueByCp.values()), { ...fontOpts, familyName: baseFamily }),
      },
    ];
  }

  // Partition with BMP first, then supplementary Extension entries preserving priority order
  const bmpEntries = [];
  const extEntries = [];
  for (const [cp, entry] of uniqueByCp.entries()) {
    if (cp <= 0xffff) bmpEntries.push(entry);
    else extEntries.push(entry);
  }
  const ordered = [...bmpEntries, ...extEntries];

  const bundle = [];
  for (let start = 0, partIdx = 0; start < ordered.length; start += maxGlyphsPerFont, partIdx++) {
    const chunk = ordered.slice(start, start + maxGlyphsPerFont);
    const filename =
      partIdx === 0
        ? `${filePrefix}-Regular.ttf`
        : partIdx === 1
          ? `${filePrefix}-Ext.ttf`
          : `${filePrefix}-Ext${partIdx}.ttf`;
    const familyName =
      partIdx === 0
        ? baseFamily
        : partIdx === 1
          ? `${baseFamily} Ext`
          : `${baseFamily} Ext ${partIdx}`;
    bundle.push({
      filename,
      familyName,
      bytes: buildTrueTypeFont(chunk, { ...fontOpts, familyName }),
    });
  }
  return bundle;
}
