import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import {
  DEFAULT_HALF_WIDTH,
  FONT_ASCENDER,
  FONT_DESCENDER,
  FONT_UNITS_PER_EM,
  buildFontBundle,
  buildTrueTypeFont,
  classifyFontPart,
  expandStrokesToContours,
  recordUnicodeRange,
} from '$lib/domain/fontBuilder';
import { STROKE_WIDTH } from '$lib/domain/strokePath';
import type { Point, Stroke } from '$lib/types';

function readChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const full = bytes.length & ~3;
  for (let i = 0; i < full; i += 4) {
    sum = (sum + (((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0)) >>> 0;
  }
  if (full < bytes.length) {
    let tail = 0;
    for (let i = full; i < bytes.length; i++) tail |= bytes[i] << (24 - (i - full) * 8);
    sum = (sum + (tail >>> 0)) >>> 0;
  }
  return sum;
}

function parseSfnt(ttf: Uint8Array) {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const numTables = dv.getUint16(4, false);
  const directory: Array<{ tag: string; checksum: number; offset: number; length: number }> = [];
  const tables: Record<string, { data: Uint8Array; view: DataView; offset: number; length: number; checksum: number }> = {};
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    const tag = String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]);
    const checksum = dv.getUint32(p + 4, false), offset = dv.getUint32(p + 8, false), length = dv.getUint32(p + 12, false);
    directory.push({ tag, checksum, offset, length });
    tables[tag] = { data: ttf.subarray(offset, offset + length), view: new DataView(ttf.buffer, ttf.byteOffset + offset, length), offset, length, checksum };
  }
  return { sfntVersion: dv.getUint32(0, false), numTables, searchRange: dv.getUint16(6, false), entrySelector: dv.getUint16(8, false), rangeShift: dv.getUint16(10, false), directory, tables };
}

function parseCmap(cmapData: Uint8Array) {
  const dv = new DataView(cmapData.buffer, cmapData.byteOffset, cmapData.byteLength);
  let f4 = -1, f12 = -1;
  for (let i = 0; i < dv.getUint16(2, false); i++) {
    const off = dv.getUint32(8 + i * 8, false), fmt = dv.getUint16(off, false);
    if (fmt === 4 && f4 < 0) f4 = off;
    if (fmt === 12 && f12 < 0) f12 = off;
  }
  const lookup4 = (cp: number): number => {
    if (cp > 0xffff || f4 < 0) return 0;
    const sc = dv.getUint16(f4 + 6, false) >>> 1;
    const endB = f4 + 14, startB = endB + sc * 2 + 2, deltaB = startB + sc * 2, rangeB = deltaB + sc * 2;
    for (let i = 0; i < sc; i++) {
      if (cp > dv.getUint16(endB + i * 2, false)) continue;
      const start = dv.getUint16(startB + i * 2, false);
      if (cp < start) return 0;
      const delta = dv.getInt16(deltaB + i * 2, false), ro = dv.getUint16(rangeB + i * 2, false);
      if (ro === 0) return (cp + delta) & 0xffff;
      const gid = dv.getUint16(rangeB + i * 2 + ro + (cp - start) * 2, false);
      return gid === 0 ? 0 : (gid + delta) & 0xffff;
    }
    return 0;
  };
  const lookup12 = (cp: number): number => {
    if (f12 < 0) return 0;
    for (let i = 0, n = dv.getUint32(f12 + 12, false); i < n; i++) {
      const p = f12 + 16 + i * 12, s = dv.getUint32(p, false), e = dv.getUint32(p + 4, false);
      if (cp >= s && cp <= e) return dv.getUint32(p + 8, false) + (cp - s);
    }
    return 0;
  };
  return { lookup4, lookup12 };
}

const signedArea2 = (pts: ReadonlyArray<Point>) =>
  pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);

describe('fontBuilder CC0 .ttf export, CJK compat aliasing & multi-TTF splitting', () => {
  it('expands strokes with +15% Option A stroke widths into CW Y-flipped contours', () => {
    expect(DEFAULT_HALF_WIDTH).toBe(25);
    expect(STROKE_WIDTH).toEqual({ STANDARD: 41, COMPACT: 48, SMALL: 51, STYLUS_LIVE: 22 });

    const vertContour = expandStrokesToContours([[[500, 100], [500, 950]]])[0];
    expect(signedArea2(vertContour)).toBeLessThan(0);
    expect([Math.min(...vertContour.map((p) => p[0])), Math.max(...vertContour.map((p) => p[0]))]).toEqual([500 - DEFAULT_HALF_WIDTH, 500 + DEFAULT_HALF_WIDTH]);
    expect([Math.max(...vertContour.map((p) => p[1])), Math.min(...vertContour.map((p) => p[1]))]).toEqual([FONT_ASCENDER - 100 + DEFAULT_HALF_WIDTH, FONT_ASCENDER - 950 - DEFAULT_HALF_WIDTH]);

    const dot = expandStrokesToContours([[[500, 500]]]);
    expect(dot.length === 1 && dot[0].length === 8 && signedArea2(dot[0]) < 0).toBe(true);
    expect(expandStrokesToContours([])).toEqual([]);
    expect(expandStrokesToContours([[[100, 500], [600, 500], [100, 500]]]).length).toBe(1);
  });

  it('emits spec-compliant SFNT tables, checksums, cmap 4+12, CJK compat aliases, and multi-TTF bundles', () => {
    const sample: Stroke[] = [[[200, 300], [800, 300]], [[500, 180], [500, 820]]];
    const ttf = buildTrueTypeFont([
      { char: '愛', strokes: sample },
      { char: '串', strokes: sample },
      { char: '來', strokes: sample },
      { char: '!', strokes: [[[250, 180], [250, 650]], [[250, 790]]] },
      { char: '𠀀', codepoint: 0x20000, strokes: sample },
      { char: '𪚥', codepoint: 0x2a6a5, strokes: sample },
    ], { timestamp: 1735689600000 });

    expect(ttf.byteLength % 4).toBe(0);
    expect(readChecksum(ttf)).toBe(0xb1b0afba);
    const sfnt = parseSfnt(ttf);
    expect(sfnt.sfntVersion).toBe(0x00010000);
    expect(sfnt.directory.map((d) => d.tag)).toEqual(['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);
    expect(sfnt.tables.head.view.getUint16(18, false)).toBe(FONT_UNITS_PER_EM);
    expect(sfnt.tables.hhea.view.getInt16(4, false)).toBe(FONT_ASCENDER);
    expect(sfnt.tables.hhea.view.getInt16(6, false)).toBe(FONT_DESCENDER);

    const cmap = parseCmap(sfnt.tables.cmap.data);
    expect(cmap.lookup4(0x611b)).toBeGreaterThan(1);
    expect(cmap.lookup12(0x20000)).toBeGreaterThan(1);
    expect(cmap.lookup12(0x2a6a5)).toBeGreaterThan(1);
    // CJK Compatibility Ideograph aliasing
    expect(cmap.lookup4(0xf905)).toBe(cmap.lookup4('串'.codePointAt(0)!));
    expect(cmap.lookup4(0xf92d)).toBe(cmap.lookup4('來'.codePointAt(0)!));

    // Deterministic 4-part semantic bundle split (Regular, ExtA, ExtB, Historical)
    const splitEntries = [
      ...Array.from({ length: 10 }, (_, i) => ({ codepoint: 0x56c8 + i, strokes: sample })),
      { codepoint: 0xfa11, strokes: sample }, // Non-decomposing BMP unified ideograph 﨑
      { codepoint: 0x20000, strokes: sample }, // Ext B -> ext-a
      { codepoint: 0x2f800, strokes: sample }, // Compat Supp -> ext-a
      { codepoint: 0x2a700, strokes: sample }, { codepoint: 0x2b740, strokes: sample },
      { codepoint: 0x2b820, strokes: sample }, { codepoint: 0x2ceb0, strokes: sample },
      { codepoint: 0x2ee5d, strokes: sample }, { codepoint: 0x30ede, strokes: sample },
      { codepoint: 0x31350, strokes: sample }, { codepoint: 0x323b0, strokes: sample }, // Ext C-J -> ext-b
      { codepoint: 0x17000, strokes: sample }, // Tangut -> historical
      { codepoint: 0x18e00, strokes: sample }, // Jurchen -> historical
      { codepoint: 0x3d000, strokes: sample }, // Small Seal -> historical
    ];
    const bundle = buildFontBundle(splitEntries, { familyName: 'Sinosphere Sans', timestamp: 1735689600000 });
    expect(bundle.map((p) => p.id)).toEqual(['regular', 'ext-a', 'ext-b', 'historical']);
    expect(bundle.map((p) => p.filename)).toEqual([
      'SinosphereSans-Regular.ttf',
      'SinosphereSans-ExtA.ttf',
      'SinosphereSans-ExtB.ttf',
      'SinosphereSans-Historical.ttf',
    ]);
    expect(bundle.map((p) => p.familyName)).toEqual([
      'Sinosphere Sans',
      'Sinosphere Sans Ext A',
      'Sinosphere Sans Ext B',
      'Sinosphere Sans Historical',
    ]);
    for (const part of bundle) expect(readChecksum(part.bytes)).toBe(0xb1b0afba);
    const cmapReg = parseCmap(parseSfnt(bundle[0].bytes).tables.cmap.data);
    const cmapExtA = parseCmap(parseSfnt(bundle[1].bytes).tables.cmap.data);
    const cmapExtB = parseCmap(parseSfnt(bundle[2].bytes).tables.cmap.data);
    const cmapHist = parseCmap(parseSfnt(bundle[3].bytes).tables.cmap.data);
    expect(cmapReg.lookup4(0xfa11)).toBeGreaterThan(1);
    expect(cmapReg.lookup12(0x20000)).toBe(0);
    expect(cmapExtA.lookup12(0x20000)).toBeGreaterThan(1);
    expect(cmapExtA.lookup12(0x2f800)).toBeGreaterThan(1);
    expect(cmapExtA.lookup12(0x30ede)).toBe(0);
    expect(cmapExtB.lookup12(0x30ede)).toBeGreaterThan(1);
    expect(cmapExtB.lookup12(0x323b0)).toBeGreaterThan(1);
    expect(cmapExtB.lookup4(0x56cf)).toBe(0);
    expect(cmapHist.lookup12(0x17000)).toBeGreaterThan(1);
    expect(cmapHist.lookup12(0x18e00)).toBeGreaterThan(1);
    expect(cmapHist.lookup12(0x3d000)).toBeGreaterThan(1);
    expect(cmapHist.lookup12(0x323b0)).toBe(0);

    // Non-empty only: BMP-only input emits only Regular
    const bmpOnly = buildFontBundle([{ codepoint: 0x4e00, strokes: sample }], { timestamp: 1735689600000 });
    expect(bmpOnly.map((p) => p.id)).toEqual(['regular']);

    // 2,000-glyph speed benchmark
    const t0 = performance.now();
    const ttf2k = buildTrueTypeFont(Array.from({ length: 2000 }, (_, i) => ({ codepoint: 0x4e00 + i, strokes: sample })));
    expect(performance.now() - t0).toBeLessThan(800);
    expect(readChecksum(ttf2k)).toBe(0xb1b0afba);
  });

  it('routes all Sinosphere Unicode 18.0 scripts deterministically with classifyFontPart and sets OS/2 ulUnicodeRange bits', () => {
    // Core BMP -> regular
    for (const cp of [0x0020, 0x2e80, 0x2ff0, 0x3042, 0x3190, 0x31c0, 0x3400, 0x4e00, 0x9fff, 0xa960, 0xac00, 0xd7b0, 0xfa0e, 0xfa11, 0xfa29, 0xffff]) {
      expect(classifyFontPart(cp)).toBe('regular');
    }
    // Ext B + Compat Supp -> ext-a
    for (const cp of [0x20000, 0x25000, 0x2a6df, 0x2f800, 0x2fa1d]) {
      expect(classifyFontPart(cp)).toBe('ext-a');
    }
    // Ext C-J + Ext K headroom -> ext-b
    for (const cp of [0x2a700, 0x2b73f, 0x2b740, 0x2b81e, 0x2b820, 0x2cead, 0x2ceb0, 0x2ee5d, 0x30000, 0x31350, 0x323b0, 0x33479, 0x39fff]) {
      expect(classifyFontPart(cp)).toBe('ext-b');
    }
    // Tangut, Khitan, Jurchen, Hentaigana/Ext Kana, Nushu, Small Seal, Counting Rods, Ideog Sym -> historical
    for (const cp of [0x16fe0, 0x16ff6, 0x17000, 0x187ff, 0x18800, 0x18aff, 0x18b00, 0x18cff, 0x18d00, 0x18df2, 0x18e00, 0x191df, 0x1aff0, 0x1b000, 0x1b16f, 0x1b170, 0x1b2fb, 0x1d360, 0x1d378, 0x3d000, 0x3fc3f]) {
      expect(classifyFontPart(cp)).toBe('historical');
    }

    // Verify exact ceiling counts across all standardized Sinosphere blocks stay safely < 65,535 per part
    const ceilingCounts: Record<string, number> = { regular: 0, 'ext-a': 0, 'ext-b': 0, historical: 0 };
    const ranges: ReadonlyArray<readonly [number, number]> = [
      [0x1100, 0x11ff], [0x2e80, 0x2eff], [0x2ff0, 0x2fff], [0x3000, 0x31ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff],
      [0xa960, 0xa97c], [0xac00, 0xd7a3], [0xd7b0, 0xd7fb], [0xfa0e, 0xfa29],
      [0x20000, 0x2a6df], [0x2f800, 0x2fa1d],
      [0x2a700, 0x2b73f], [0x2b740, 0x2b81e], [0x2b820, 0x2cead], [0x2ceb0, 0x2ebe0], [0x2ebf0, 0x2ee5d],
      [0x30000, 0x3134a], [0x31350, 0x323af], [0x323b0, 0x33479],
      [0x16fe0, 0x16ff6], [0x17000, 0x18aff], [0x18b00, 0x18cff], [0x18d00, 0x18df2], [0x18e00, 0x191df],
      [0x1aff0, 0x1b16f], [0x1b170, 0x1b2fb], [0x1d360, 0x1d378], [0x3d000, 0x3fc3f],
    ];
    for (const [lo, hi] of ranges) {
      ceilingCounts[classifyFontPart(lo)] += hi - lo + 1;
      expect(classifyFontPart(lo)).toBe(classifyFontPart(hi));
    }
    for (const [part, count] of Object.entries(ceilingCounts)) {
      expect(count, `part ${part} exceeds 65,535 OpenType ceiling`).toBeLessThan(50000);
    }

    // Verify OS/2 ulUnicodeRange bits via recordUnicodeRange
    const hasBit = (ur: number[], bit: number) => Boolean((ur[bit >>> 5] >>> (bit & 31)) & 1);
    const checkBits = (cp: number, expectedBits: number[], expectedCp1Mask = 0) => {
      const ur = [0, 0, 0, 0];
      const st = { cp1: 1 };
      recordUnicodeRange(cp, ur, st);
      for (const b of expectedBits) expect(hasBit(ur, b), `U+${cp.toString(16)} missing bit ${b}`).toBe(true);
      if (expectedCp1Mask) expect(st.cp1 & expectedCp1Mask).toBe(expectedCp1Mask);
    };

    checkBits(0x323b0, [57, 59]); // Ext J start
    checkBits(0x33479, [57, 59]); // Ext J end
    checkBits(0x3d000, [57, 59]); // Small Seal start
    checkBits(0x3fc3f, [57, 59]); // Small Seal end
    checkBits(0xa960, [28], 1 << 19); // Old Hangul Ext-A
    checkBits(0xd7b0, [28], 1 << 19); // Old Hangul Ext-B
    checkBits(0x17000, [57]); // Tangut
    checkBits(0x18b00, [57]); // Khitan Small
    checkBits(0x18e00, [57]); // Jurchen
    checkBits(0x1b170, [57]); // Nushu
    checkBits(0x1b000, [57, 49], 1 << 17); // Hentaigana
    checkBits(0x1aff0, [57, 49], 1 << 17); // Kana Ext-B
    checkBits(0x1d360, [57, 111]); // Counting Rods
    checkBits(0x16fe0, [57, 48]); // Ideographic Symbols & Punctuation
    checkBits(0x2e80, [59]); // CJK Radicals Supplement
    checkBits(0x2f00, [59]); // Kangxi Radicals
    checkBits(0x2ff0, [59]); // IDC
    checkBits(0x3190, [59]); // Kanbun
    checkBits(0x31c0, [59]); // CJK Strokes
    checkBits(0x31f0, [50], 1 << 17); // Katakana Phonetic Extensions
    checkBits(0x2f800, [57, 61]); // CJK Compat Supp
  });

  it('applies tight optical ink-bounded spacing with hmtx.lsb === glyf.xMin and balanced thin/narrow glyphs', () => {
    const ttf = buildTrueTypeFont([
      // Typical CJK (raw ink ~680 wide)
      { char: '漢', strokes: [[[170, 180], [800, 180]], [[170, 820], [800, 820]]] },
      // Wide single horizontal stroke 一
      { char: '一', strokes: [[[130, 500], [870, 500]]] },
      // Ultra-thin vertical stroke 丨
      { char: '丨', strokes: [[[500, 130], [500, 870]]] },
      // Narrow kana り (~450 wide)
      { char: 'り', strokes: [[[290, 180], [290, 660]], [[690, 160], [690, 820]]] },
      // Narrow Hangul 녕 (~500 wide)
      { char: '녕', strokes: [[[250, 180], [250, 820]], [[730, 180], [730, 820]]] },
      // Fullwidth exclamation ！
      { char: '！', strokes: [[[500, 150], [500, 620]], [[500, 810]]] },
    ], { timestamp: 1735689600000 });

    expect(readChecksum(ttf)).toBe(0xb1b0afba);
    const sfnt = parseSfnt(ttf);
    const cmap = parseCmap(sfnt.tables.cmap.data);
    const numGlyphs = sfnt.tables.maxp.view.getUint16(4, false);
    const getMetrics = (cp: number) => {
      const gid = cmap.lookup4(cp);
      const aw = sfnt.tables.hmtx.view.getUint16(gid * 4, false);
      const lsb = sfnt.tables.hmtx.view.getInt16(gid * 4 + 2, false);
      const o0 = sfnt.tables.loca.view.getUint32(gid * 4, false);
      const o1 = sfnt.tables.loca.view.getUint32((gid + 1) * 4, false);
      if (o0 === o1) return { gid, aw, lsb, empty: true, xMin: 0, yMin: 0, xMax: 0, yMax: 0 };
      const g = sfnt.tables.glyf.view;
      return {
        gid, aw, lsb, empty: false,
        xMin: g.getInt16(o0 + 2, false), yMin: g.getInt16(o0 + 4, false),
        xMax: g.getInt16(o0 + 6, false), yMax: g.getInt16(o0 + 8, false),
      };
    };

    // Spec invariant: hmtx.lsb === glyf.xMin and vertical bounds within [descender, ascender] for ALL glyphs
    for (let gid = 0; gid < numGlyphs; gid++) {
      const lsb = sfnt.tables.hmtx.view.getInt16(gid * 4 + 2, false);
      const o0 = sfnt.tables.loca.view.getUint32(gid * 4, false);
      const o1 = sfnt.tables.loca.view.getUint32((gid + 1) * 4, false);
      if (o0 < o1) {
        const xMin = sfnt.tables.glyf.view.getInt16(o0 + 2, false);
        const yMin = sfnt.tables.glyf.view.getInt16(o0 + 4, false);
        const yMax = sfnt.tables.glyf.view.getInt16(o0 + 8, false);
        expect(lsb).toBe(xMin);
        expect(yMin).toBeGreaterThanOrEqual(FONT_DESCENDER);
        expect(yMax).toBeLessThanOrEqual(FONT_ASCENDER);
      }
    }

    const space = getMetrics(0x0020);
    expect(space.aw).toBeGreaterThanOrEqual(380);
    expect(space.aw).toBeLessThanOrEqual(420);

    const han = getMetrics('漢'.codePointAt(0)!);
    expect(han.aw).toBeLessThanOrEqual(920);
    expect(han.aw - (han.xMax - han.xMin)).toBeGreaterThanOrEqual(84);
    expect(han.aw - (han.xMax - han.xMin)).toBeLessThanOrEqual(116);

    const yi = getMetrics('一'.codePointAt(0)!);
    expect(yi.aw).toBeLessThanOrEqual(920);
    expect(yi.lsb).toBeGreaterThanOrEqual(40);
    expect(yi.aw - yi.xMax).toBeGreaterThanOrEqual(40);

    const gun = getMetrics('丨'.codePointAt(0)!);
    expect(gun.aw).toBe(520);
    expect(Math.abs(gun.lsb - (gun.aw - gun.xMax))).toBeLessThanOrEqual(2);

    const ri = getMetrics('り'.codePointAt(0)!);
    expect(ri.aw).toBeGreaterThanOrEqual(500);
    expect(ri.aw).toBeLessThan(700);
    expect(ri.aw - (ri.xMax - ri.xMin)).toBeLessThanOrEqual(105);

    const nyeong = getMetrics('녕'.codePointAt(0)!);
    expect(nyeong.aw).toBeGreaterThanOrEqual(620);
    expect(nyeong.aw).toBeLessThan(800);

    const bang = getMetrics('！'.codePointAt(0)!);
    expect(bang.aw).toBe(380);
    expect(Math.abs(bang.lsb - (bang.aw - bang.xMax))).toBeLessThanOrEqual(2);
  });
});
