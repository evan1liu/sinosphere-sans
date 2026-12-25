import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expandStrokesToContours, buildTrueTypeFont, buildFontBundle,
  FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER, DEFAULT_HALF_WIDTH,
} from '../shared/fontBuilder.js';
import { STROKE_WIDTH } from '../shared/strokePath.js';
import { buildStarterSeedStates } from '../shared/starterSeeds.js';

function readChecksum(bytes) {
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

function parseSfnt(ttf) {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const numTables = dv.getUint16(4, false), directory = [], tables = {};
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    const tag = String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]);
    const checksum = dv.getUint32(p + 4, false), offset = dv.getUint32(p + 8, false), length = dv.getUint32(p + 12, false);
    directory.push({ tag, checksum, offset, length });
    tables[tag] = { data: ttf.subarray(offset, offset + length), view: new DataView(ttf.buffer, ttf.byteOffset + offset, length), offset, length, checksum };
  }
  return {
    sfntVersion: dv.getUint32(0, false), numTables,
    searchRange: dv.getUint16(6, false), entrySelector: dv.getUint16(8, false), rangeShift: dv.getUint16(10, false),
    directory, tables,
  };
}

function parseCmap(cmapData) {
  const dv = new DataView(cmapData.buffer, cmapData.byteOffset, cmapData.byteLength);
  let f4 = -1, f12 = -1;
  for (let i = 0; i < dv.getUint16(2, false); i++) {
    const off = dv.getUint32(8 + i * 8, false), fmt = dv.getUint16(off, false);
    if (fmt === 4 && f4 < 0) f4 = off;
    if (fmt === 12 && f12 < 0) f12 = off;
  }
  const lookup4 = (cp) => {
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
  const lookup12 = (cp) => {
    if (f12 < 0) return 0;
    for (let i = 0, n = dv.getUint32(f12 + 12, false); i < n; i++) {
      const p = f12 + 16 + i * 12, s = dv.getUint32(p, false), e = dv.getUint32(p + 4, false);
      if (cp >= s && cp <= e) return dv.getUint32(p + 8, false) + (cp - s);
    }
    return 0;
  };
  return { lookup4, lookup12 };
}

function decodeGlyph(glyfData, start, end) {
  if (start === end) return { empty: true, numContours: 0, points: [] };
  const dv = new DataView(glyfData.buffer, glyfData.byteOffset + start, end - start);
  const nc = dv.getInt16(0, false);
  const xMin = dv.getInt16(2, false), yMin = dv.getInt16(4, false), xMax = dv.getInt16(6, false), yMax = dv.getInt16(8, false);
  assert.ok(nc > 0);
  const numPts = dv.getUint16(10 + (nc - 1) * 2, false) + 1;
  let pos = 12 + nc * 2 + dv.getUint16(10 + nc * 2, false);
  const flags = [];
  while (flags.length < numPts) {
    const f = dv.getUint8(pos++);
    flags.push(f);
    if (f & 0x08) for (let r = dv.getUint8(pos++); r > 0; r--) flags.push(f);
  }
  assert.equal(flags.length, numPts);
  const xs = new Array(numPts), ys = new Array(numPts);
  for (let i = 0, x = 0; i < numPts; i++) {
    const f = flags[i];
    if (f & 0x02) x += (f & 0x10 ? 1 : -1) * dv.getUint8(pos++);
    else if (!(f & 0x10)) { x += dv.getInt16(pos, false); pos += 2; }
    xs[i] = x;
  }
  for (let i = 0, y = 0; i < numPts; i++) {
    const f = flags[i];
    if (f & 0x04) y += (f & 0x20 ? 1 : -1) * dv.getUint8(pos++);
    else if (!(f & 0x20)) { y += dv.getInt16(pos, false); pos += 2; }
    ys[i] = y;
  }
  return { empty: false, numContours: nc, xMin, yMin, xMax, yMax, points: xs.map((x, i) => [x, ys[i]]) };
}

const signedArea2 = (pts) => pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0);

test('expandStrokesToContours produces CW Y-flipped contours, smooth arcs, rounded dots, and survives edge cases', () => {
  assert.equal(DEFAULT_HALF_WIDTH, 25, 'Option A (+15%) default TTF contour radius is 25u (50u diameter)');
  assert.deepEqual(STROKE_WIDTH, { STANDARD: 41, COMPACT: 48, SMALL: 51 });
  const { states } = buildStarterSeedStates(new Date('2026-01-01T00:00:00Z'));
  const all = Object.values(states);
  assert.ok(all.length >= 20);
  for (const st of all) {
    const contours = expandStrokesToContours(st.meanStrokes);
    assert.equal(contours.length, st.meanStrokes.length, `contour count for ${st.char}`);
    for (const c of contours) {
      assert.ok(c.length >= 6 && signedArea2(c) < 0, `expected CW contour for ${st.char}`);
      for (const [x, y] of c) assert.ok(Number.isInteger(x) && Number.isInteger(y));
    }
  }
  const noSt = all.find((s) => s.char === 'の');
  assert.ok(expandStrokesToContours(noSt.meanStrokes)[0].length > noSt.meanStrokes[0].length * 3);

  const vertContour = expandStrokesToContours([[[500, 100], [500, 950]]])[0];
  const vertXs = vertContour.map((p) => p[0]);
  const vertYs = vertContour.map((p) => p[1]);
  assert.deepEqual([Math.min(...vertXs), Math.max(...vertXs)], [500 - DEFAULT_HALF_WIDTH, 500 + DEFAULT_HALF_WIDTH]);
  assert.deepEqual([Math.max(...vertYs), Math.min(...vertYs)], [FONT_ASCENDER - 100 + DEFAULT_HALF_WIDTH, FONT_ASCENDER - 950 - DEFAULT_HALF_WIDTH]);

  const dot = expandStrokesToContours([[[500, 500]]]);
  assert.ok(dot.length === 1 && dot[0].length === 8 && signedArea2(dot[0]) < 0);
  assert.deepEqual(
    [Math.max(...dot[0].map((p) => p[0])), Math.min(...dot[0].map((p) => p[1]))],
    [500 + DEFAULT_HALF_WIDTH, FONT_ASCENDER - 500 - DEFAULT_HALF_WIDTH]
  );

  assert.deepEqual(expandStrokesToContours([]), []);
  assert.deepEqual(expandStrokesToContours([[], [[NaN, 10]]]), []);
  const hairpin = expandStrokesToContours([[[100, 500], [600, 500], [100, 500]]]);
  assert.ok(hairpin.length === 1 && signedArea2(hairpin[0]) < 0);
});

test('buildTrueTypeFont emits spec-compliant SFNT tables, checksums, cmap 4+12, glyf/loca, metrics, and name records', () => {
  const { states } = buildStarterSeedStates(new Date('2026-01-01T00:00:00Z'));
  const entries = Object.values(states).map((s) => ({ char: s.char, strokes: s.meanStrokes }));
  entries.push({ char: '!', strokes: [[[250, 180], [250, 650]], [[250, 790]]] });
  entries.push({ char: '𠀀', codepoint: 0x20000, strokes: [[[200, 300], [800, 300]], [[500, 180], [500, 820]]] });
  entries.push({ char: '𪚥', codepoint: 0x2a6a5, strokes: [[[250, 250], [750, 250], [750, 750], [250, 750]]] });

  const ttf = buildTrueTypeFont(entries, { timestamp: 1735689600000 });
  assert.equal(ttf.byteLength % 4, 0);
  assert.equal(readChecksum(ttf), 0xb1b0afba, 'whole-font checkSumAdjustment must equal 0xB1B0AFBA');

  const sfnt = parseSfnt(ttf);
  assert.equal(sfnt.sfntVersion, 0x00010000);
  assert.deepEqual([sfnt.numTables, sfnt.searchRange, sfnt.entrySelector, sfnt.rangeShift], [10, 128, 3, 32]);
  assert.deepEqual(sfnt.directory.map((d) => d.tag), ['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);
  for (const d of sfnt.directory) {
    assert.equal(d.offset % 4, 0);
    const raw = d.tag === 'head' ? (() => { const c = new Uint8Array(sfnt.tables.head.data); c.fill(0, 8, 12); return c; })() : sfnt.tables[d.tag].data;
    assert.equal(readChecksum(raw), d.checksum, `table checksum for ${d.tag}`);
  }

  const head = sfnt.tables.head.view, maxp = sfnt.tables.maxp.view, hhea = sfnt.tables.hhea.view, os2 = sfnt.tables['OS/2'].view;
  const numGlyphs = maxp.getUint16(4, false);
  assert.deepEqual([head.getUint32(12, false), head.getUint16(18, false), head.getInt16(50, false)], [0x5f0f3cf5, FONT_UNITS_PER_EM, 1]);
  assert.deepEqual([maxp.getUint32(0, false), numGlyphs], [0x00010000, 2 + entries.length]);
  assert.deepEqual([hhea.getInt16(4, false), hhea.getInt16(6, false), hhea.getUint16(34, false)], [FONT_ASCENDER, FONT_DESCENDER, numGlyphs]);
  assert.deepEqual([sfnt.tables['OS/2'].length, os2.getUint16(0, false), os2.getUint16(8, false), os2.getUint16(62, false)], [96, 4, 0, 0x00c0]);
  assert.deepEqual([os2.getInt16(68, false), os2.getInt16(70, false)], [FONT_ASCENDER, FONT_DESCENDER]);
  assert.ok(os2.getUint16(74, false) >= FONT_ASCENDER && os2.getUint16(76, false) >= -FONT_DESCENDER);
  assert.deepEqual([sfnt.tables.post.view.getUint32(0, false), sfnt.tables.post.length], [0x00030000, 32]);

  const cmap = parseCmap(sfnt.tables.cmap.data), loca = sfnt.tables.loca.view, hmtx = sfnt.tables.hmtx.view;
  assert.equal(sfnt.tables.loca.length, (numGlyphs + 1) * 4);
  for (const ch of ['愛', '山', 'の', '한', 'ㄅ']) {
    const cp = ch.codePointAt(0), g4 = cmap.lookup4(cp), g12 = cmap.lookup12(cp);
    assert.ok(g4 > 1 && g4 === g12, `cmap4 & cmap12 agree for ${ch}`);
    const g = decodeGlyph(sfnt.tables.glyf.data, loca.getUint32(g4 * 4, false), loca.getUint32((g4 + 1) * 4, false));
    assert.equal(g.empty, false);
    assert.deepEqual([g.xMin, g.xMax, g.yMin, g.yMax], [
      Math.min(...g.points.map((p) => p[0])), Math.max(...g.points.map((p) => p[0])),
      Math.min(...g.points.map((p) => p[1])), Math.max(...g.points.map((p) => p[1])),
    ]);
    assert.deepEqual([hmtx.getUint16(g4 * 4, false), hmtx.getInt16(g4 * 4 + 2, false)], [1000, g.xMin]);
  }
  assert.deepEqual([cmap.lookup4(0x9999), cmap.lookup12(0x9999)], [0, 0]);
  for (const cp of [0x20000, 0x2a6a5]) {
    const gid = cmap.lookup12(cp);
    assert.ok(gid > 1 && !decodeGlyph(sfnt.tables.glyf.data, loca.getUint32(gid * 4, false), loca.getUint32((gid + 1) * 4, false)).empty);
  }
  const spGid = cmap.lookup4(0x20);
  assert.equal(loca.getUint32(spGid * 4, false), loca.getUint32((spGid + 1) * 4, false));
  assert.deepEqual([hmtx.getUint16(spGid * 4, false), hmtx.getUint16(cmap.lookup4(0x21) * 4, false)], [500, 500]);
  assert.equal(decodeGlyph(sfnt.tables.glyf.data, loca.getUint32(0, false), loca.getUint32(4, false)).numContours, 2);

  let maxPts = 0, maxC = 0;
  for (let gid = 0; gid < numGlyphs; gid++) {
    const g = decodeGlyph(sfnt.tables.glyf.data, loca.getUint32(gid * 4, false), loca.getUint32((gid + 1) * 4, false));
    if (g.points.length > maxPts) maxPts = g.points.length;
    if (g.numContours > maxC) maxC = g.numContours;
  }
  assert.deepEqual([maxp.getUint16(6, false), maxp.getUint16(8, false)], [maxPts, maxC]);

  const nv = sfnt.tables.name.view, nd = sfnt.tables.name.data, strOff = nv.getUint16(4, false), mac = {}, win = {};
  for (let i = 0; i < nv.getUint16(2, false); i++) {
    const p = 6 + i * 12, pid = nv.getUint16(p, false), nid = nv.getUint16(p + 6, false);
    const sl = nd.subarray(strOff + nv.getUint16(p + 10, false), strOff + nv.getUint16(p + 10, false) + nv.getUint16(p + 8, false));
    if (pid === 1) mac[nid] = String.fromCharCode(...sl);
    if (pid === 3) win[nid] = Array.from({ length: sl.length / 2 }, (_, j) => String.fromCharCode((sl[j * 2] << 8) | sl[j * 2 + 1])).join('');
  }
  for (const bag of [mac, win]) {
    assert.deepEqual([bag[1], bag[2], bag[4], bag[5], bag[11], bag[13]], [
      'Sinosphere Sans', 'Regular', 'Sinosphere Sans', 'Version 1.000',
      'https://sinosphere-sans.com', 'CC0 1.0 Universal (Public Domain)',
    ]);
  }
});

test('performance benchmark: 2,000 glyphs < 500ms and 15,000 glyphs < 3s with 32-bit loca', () => {
  const makeSynth = (count) => Array.from({ length: count }, (_, i) => {
    const k = i % 50;
    return {
      codepoint: i < 11000 ? 0x4e00 + i : 0x20000 + (i - 11000),
      strokes: [
        [[180 + k, 220], [500, 210 + k], [820 - k, 220]],
        [[500, 160], [490, 500], [505, 830]],
        [[240, 420], [420, 580], [600, 620], [780, 450]],
        [[220, 790], [500, 770], [790, 790]],
      ],
    };
  });
  const t0 = performance.now(), ttf2k = buildTrueTypeFont(makeSynth(2000)), ms2k = performance.now() - t0;
  assert.ok(ms2k < 500, `2,000 glyphs took ${ms2k.toFixed(1)}ms (limit 500ms)`);
  assert.equal(readChecksum(ttf2k), 0xb1b0afba);
  assert.ok(parseSfnt(ttf2k).tables.glyf.length > 65535);

  const t1 = performance.now(), ttf15k = buildTrueTypeFont(makeSynth(15000)), ms15k = performance.now() - t1;
  assert.ok(ms15k < 3000, `15,000 glyphs took ${ms15k.toFixed(1)}ms (limit 3000ms)`);
  assert.equal(readChecksum(ttf15k), 0xb1b0afba);
  const cmap15k = parseCmap(parseSfnt(ttf15k).tables.cmap.data);
  assert.ok(cmap15k.lookup4(0x4e00) > 0 && cmap15k.lookup12(0x20000 + 3999) > 14000);
});

test('buildTrueTypeFont auto-aliases Unicode CJK Compatibility Ideographs (U+F900..U+FAD9) to canonical NFC glyphs', () => {
  const sample = [[[200, 300], [800, 300]], [[500, 180], [500, 820]]];
  const ttf = buildTrueTypeFont([
    { char: '串', strokes: sample },
    { char: '來', strokes: sample },
  ]);
  const sfnt = parseSfnt(ttf);
  assert.equal(sfnt.tables.maxp.view.getUint16(4, false), 4, 'compat aliases share GIDs without increasing numGlyphs');
  const cmap = parseCmap(sfnt.tables.cmap.data);
  assert.equal(cmap.lookup4(0xf905), cmap.lookup4('串'.codePointAt(0)));
  assert.equal(cmap.lookup12(0xf905), cmap.lookup12('串'.codePointAt(0)));
  assert.equal(cmap.lookup4(0xf92d), cmap.lookup4('來'.codePointAt(0)));
  assert.equal(cmap.lookup12(0xf92d), cmap.lookup12('來'.codePointAt(0)));
});

test('buildFontBundle emits 1 file for <=maxGlyphsPerFont and splits cleanly into 2 valid .ttf files above limit', () => {
  const sample = [[[200, 300], [800, 300]], [[500, 180], [500, 820]]];
  const smallEntries = [
    { char: '愛', strokes: sample },
    { char: '囏', codepoint: 0x56cf, strokes: sample },
    { char: '𰻞', codepoint: 0x30ede, strokes: sample },
  ];

  // Single-font path (<= 65000 default)
  const single = buildFontBundle(smallEntries, { timestamp: 1735689600000 });
  assert.equal(single.length, 1);
  assert.equal(single[0].filename, 'SinosphereSans-Regular.ttf');
  assert.equal(readChecksum(single[0].bytes), 0xb1b0afba);
  const singleCmap = parseCmap(parseSfnt(single[0].bytes).tables.cmap.data);
  assert.ok(singleCmap.lookup4(0x56cf) > 1 && singleCmap.lookup12(0x30ede) > 1);

  // Multi-font split path via maxGlyphsPerFont (10 BMP + 10 Extension B–I, limit 12 -> 12 in Regular, 8 in Ext)
  const splitEntries = [
    ...Array.from({ length: 10 }, (_, i) => ({ codepoint: 0x56c8 + i, strokes: sample })), // includes U+56CF 囏
    { codepoint: 0x20000, strokes: sample }, // Ext B
    { codepoint: 0x2a700, strokes: sample }, // Ext C
    { codepoint: 0x2b740, strokes: sample }, // Ext D
    { codepoint: 0x2b820, strokes: sample }, // Ext E
    { codepoint: 0x2ceb0, strokes: sample }, // Ext F
    { codepoint: 0x2ee5d, strokes: sample }, // Ext I
    { codepoint: 0x30ede, strokes: sample }, // Ext G 𰻞
    { codepoint: 0x31350, strokes: sample }, // Ext H 𱍐
    { codepoint: 0x31351, strokes: sample }, // Ext H
    { codepoint: 0x323af, strokes: sample }, // Ext H end
  ];

  const bundle = buildFontBundle(splitEntries, {
    familyName: 'Sinosphere Sans',
    maxGlyphsPerFont: 12,
    timestamp: 1735689600000,
  });
  assert.equal(bundle.length, 2);
  assert.equal(bundle[0].filename, 'SinosphereSans-Regular.ttf');
  assert.equal(bundle[1].filename, 'SinosphereSans-Ext.ttf');

  const readWinFamily = (sfnt) => {
    const nv = sfnt.tables.name.view, nd = sfnt.tables.name.data, strOff = nv.getUint16(4, false);
    for (let i = 0; i < nv.getUint16(2, false); i++) {
      const p = 6 + i * 12;
      if (nv.getUint16(p, false) === 3 && nv.getUint16(p + 6, false) === 1) {
        const sl = nd.subarray(strOff + nv.getUint16(p + 10, false), strOff + nv.getUint16(p + 10, false) + nv.getUint16(p + 8, false));
        return Array.from({ length: sl.length / 2 }, (_, j) => String.fromCharCode((sl[j * 2] << 8) | sl[j * 2 + 1])).join('');
      }
    }
    return '';
  };

  const sfnt0 = parseSfnt(bundle[0].bytes);
  const sfnt1 = parseSfnt(bundle[1].bytes);
  assert.equal(readChecksum(bundle[0].bytes), 0xb1b0afba);
  assert.equal(readChecksum(bundle[1].bytes), 0xb1b0afba);
  assert.equal(readWinFamily(sfnt0), 'Sinosphere Sans');
  assert.equal(readWinFamily(sfnt1), 'Sinosphere Sans Ext');
  assert.equal(sfnt0.tables.maxp.view.getUint16(4, false), 14); // 12 + .notdef + space
  assert.equal(sfnt1.tables.maxp.view.getUint16(4, false), 10); // 8 + .notdef + space

  const cmap0 = parseCmap(sfnt0.tables.cmap.data);
  const cmap1 = parseCmap(sfnt1.tables.cmap.data);
  // All 10 BMP entries + first 2 Ext entries are in Part 0
  assert.ok(cmap0.lookup4(0x56cf) > 1 && cmap0.lookup12(0x20000) > 1 && cmap0.lookup12(0x2a700) > 1);
  assert.equal(cmap1.lookup4(0x56cf), 0);
  // Remaining 8 Ext entries (including Ext I, Ext G, Ext H) are in Part 1
  for (const cp of [0x2b740, 0x2b820, 0x2ceb0, 0x2ee5d, 0x30ede, 0x31350, 0x31351, 0x323af]) {
    assert.equal(cmap0.lookup12(cp), 0, `U+${cp.toString(16)} should only be in Ext font`);
    assert.ok(cmap1.lookup12(cp) > 1, `U+${cp.toString(16)} missing from Ext font`);
  }
  // OS/2 Unicode Range bit 59 (CJK) & bit 57 (Non-Plane 0) set in Ext font
  const ur1 = sfnt1.tables['OS/2'].view.getUint32(46, false);
  assert.ok((ur1 & (1 << (59 - 32))) !== 0, 'Ext font must set OS/2 CJK bit 59');
  assert.ok((ur1 & (1 << (57 - 32))) !== 0, 'Ext font must set OS/2 Non-Plane 0 bit 57');
});
