import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ALGO_VERSION, applyDrawingToGlyph, recomputeGlyphFromDrawings, type GlyphState, type RawDrawingRecord } from '$lib/domain/averaging';
import { decodeDrawingMeta, encodeDrawingMeta, type DrawingMeta } from '$lib/domain/drawingMetaCodec';
import {
  applyOpticalMetrics, buildTrueTypeFont, calcTableChecksum, createGlyphScratch, DEFAULT_HALF_WIDTH,
  encodeSimpleGlyph, expandGlyphStrokesForCodepoint, FONT_ASCENDER, type FontGlyphEntry,
} from '$lib/domain/fontBuilder';
import { ByteWriter } from '$lib/domain/sfntTables';
import { decodeStrokesPayload, encodeStrokesBlob } from '$lib/domain/strokeCodec';
import {
  applyDrawingToGlyphFast, buildTrueTypeFontFast, buildTrueTypeFontJsonWasm, decodeMetaK1Wasm, decodeStrokesS2Wasm,
  encodeMetaK1Wasm, encodeStreamingGlyphFast, encodeStrokesS2Wasm, isWasmCoreReady, recomputeGlyphFromDrawingsFast,
} from '$lib/server/wasmCore';
import type { Point, Stroke } from '$lib/types';

const REAL_GLYPH_DRAWINGS = JSON.parse(
  fs.readFileSync(new URL('./fixtures/realGlyphDrawings.json', import.meta.url), 'utf8')
) as Record<string, RawDrawingRecord[]>;

const makeArc = (cx: number, cy: number, rx: number, ry: number, a0: number, sweep: number, steps = 36): Stroke =>
  Array.from({ length: steps }, (_, i): Point => {
    const a = ((a0 + (sweep * i) / (steps - 1)) * Math.PI) / 180;
    return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry];
  });

const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));

function makeDenseGlyph(strokeCount: number, seed = 1): Stroke[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(strokeCount))), rows = Math.max(1, Math.ceil(strokeCount / cols));
  const cw = 740 / cols, ch = 740 / rows;
  return Array.from({ length: strokeCount }, (_, s) => {
    const x0 = 130 + (s % cols) * cw + 4, y0 = 130 + Math.floor(s / cols) * ch + 4, horiz = s % 2 === 0;
    return Array.from({ length: 12 }, (_, i): Point => {
      const t = i / 11, w = Math.sin(t * Math.PI + s * 0.37 + seed) * 6;
      return [Math.round((horiz ? x0 + t * (cw - 8) : x0 + cw * 0.5 + w) * 10) / 10, Math.round((horiz ? y0 + ch * 0.5 + w : y0 + t * (ch - 8)) * 10) / 10];
    });
  });
}

function maxStrokesError(a: ReadonlyArray<Stroke>, b: ReadonlyArray<Stroke>): number {
  expect(b.length).toBe(a.length);
  let err = 0;
  for (let s = 0; s < a.length; s++) {
    expect(b[s].length, `stroke ${s} len`).toBe(a[s].length);
    for (let i = 0; i < a[s].length; i++) err = Math.max(err, Math.abs(a[s][i][0] - b[s][i][0]), Math.abs(a[s][i][1] - b[s][i][1]));
  }
  return err;
}

const emptyState = (glyphId: string, char: string): GlyphState => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, dominantGroupKey: null, groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: null,
});

function parseSfntSummary(ttf: Uint8Array) {
  const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
  const numTables = dv.getUint16(4, false);
  const tables: Record<string, { offset: number; length: number; checksum: number; view: DataView }> = {};
  for (let i = 0; i < numTables; i++) {
    const p = 12 + i * 16;
    const tag = String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]);
    const checksum = dv.getUint32(p + 4, false), offset = dv.getUint32(p + 8, false), length = dv.getUint32(p + 12, false);
    tables[tag] = { offset, length, checksum, view: new DataView(ttf.buffer, ttf.byteOffset + offset, length) };
  }
  const numGlyphs = tables.maxp.view.getUint16(4, false);
  const contours: number[] = [];
  for (let g = 0; g < numGlyphs; g++) {
    const o0 = tables.loca.view.getUint32(g * 4, false), o1 = tables.loca.view.getUint32((g + 1) * 4, false);
    contours.push(o0 === o1 ? 0 : tables.glyf.view.getInt16(o0, false));
  }
  return { tags: Object.keys(tables).sort(), numGlyphs, contours, tables };
}

describe('Shared Rust WASM Core vs TypeScript bit-exact / 0.1px parity', () => {
  it('initializes static WebAssembly module cleanly and matches S2 & K1 codecs bit-for-bit', () => {
    expect(isWasmCoreReady()).toBe(true);
    const edgeStrokes: Stroke[] = [
      [], [[500.3, 420.7]], [[-49.9, -12.3], [1049.8, 999.9]], [[0, 0], [0.1, -0.1], [500, 500.5], [999.9, 1000]],
      ...makeDenseGlyph(13, 5),
    ];
    const tsS2 = encodeStrokesBlob(edgeStrokes), wasmS2 = encodeStrokesS2Wasm(edgeStrokes);
    expect(Buffer.from(wasmS2).equals(Buffer.from(tsS2))).toBe(true);
    expect(decodeStrokesS2Wasm(wasmS2)).toEqual(decodeStrokesPayload(tsS2));
    expect(decodeStrokesS2Wasm(new Uint8Array([0x53, 0x32, 0xff, 0xff]))).toEqual([]);

    const metas: DrawingMeta[] = [
      {
        pointerType: 'pen', surface: 'session', rawBbox: [112.4, 98.6, 887.5, 901.2],
        canvasCssW: 420, dpr10: 20, drawDurationMs: 2450, undoCount: 1, clearCount: 2,
        cfCountry: 'JP', uiLang: 'ja', osFamily: 'ipados',
        strokesTiming: [
          { gapMs: 0, dt: [0, 14, 16, 15, 18], pressure: [400, 520, 520, 520, 610], tiltX: [-12, -12, -10, -8, -8], tiltY: [35, 35, 35, 34, 30] },
          { gapMs: 210, dt: [0, 12, 11, 13], pressure: [450, 450, 580, 390], tiltX: [0, 2, 2, 0], tiltY: [40, 40, 40, 38] },
        ],
      },
      {
        pointerType: 'pen', surface: 'quick_draw', rawBbox: [100, 100, 900, 900],
        canvasCssW: 500, dpr10: 20, drawDurationMs: 400, undoCount: 0, clearCount: 0,
        cfCountry: 'KR', uiLang: 'ko', osFamily: 'android',
        strokesTiming: [{
          gapMs: 0, dt: Array.from({ length: 24 }, (_, i) => (i === 0 ? 0 : 16)),
          pressure: Array.from({ length: 24 }, (_, i) => 200 + i * 10),
          tiltX: Array.from({ length: 24 }, () => -15), tiltY: Array.from({ length: 24 }, () => 42),
        }],
      },
      {
        pointerType: 'mouse', surface: 'letter', rawBbox: null, canvasCssW: 0, dpr10: 0,
        drawDurationMs: 0, undoCount: 0, clearCount: 0, cfCountry: '', uiLang: 'zh-TW', osFamily: 'macos', strokesTiming: [],
      },
    ];
    for (const meta of metas) {
      const tsK1 = encodeDrawingMeta(meta), wasmK1 = encodeMetaK1Wasm(meta);
      expect(Buffer.from(wasmK1).equals(Buffer.from(tsK1))).toBe(true);
      expect(decodeMetaK1Wasm(wasmK1)).toEqual(decodeDrawingMeta(tsK1));
    }
    expect(decodeMetaK1Wasm(new Uint8Array([0x4b, 0x31, 0xff]))).toBeNull();
  });

  it('matches recomputeGlyphFromDrawings & applyDrawingToGlyph across ㅃ, 빨, 인, 영, ㅇ, 아, 愛, 𰻞, 𱁬 and real D1 fixtures', () => {
    const cleanBB: Stroke[] = [
      [[160, 200], [160, 780]], [[380, 200], [380, 780], [175, 780], [175, 490], [375, 490]],
      [[570, 200], [570, 780]], [[810, 200], [810, 780], [585, 780], [585, 490], [805, 490]],
    ];
    const cleanPpal: Stroke[] = [
      [[180, 165], [180, 455]], [[315, 175], [315, 460], [195, 460], [195, 325], [310, 325]],
      [[415, 165], [415, 455]], [[545, 175], [545, 460], [430, 460], [430, 325], [540, 325]],
      [[685, 140], [685, 490]], [[695, 315], [825, 315]],
      [[335, 585], [690, 585], [690, 710], [340, 710], [340, 850], [705, 850]],
    ];
    const yeongBase = (a0: number, sw: number): Stroke[] => [
      makeArc(310, 330, 120, 120, a0, sw, 32), [[520, 290], [660, 290]], [[520, 400], [660, 400]],
      [[710, 160], [710, 520]], makeArc(520, 720, 160, 130, -a0, -sw, 32),
    ];
    const ahBase = (a0: number, sw: number): Stroke[] => [
      makeArc(310, 490, 130, 150, a0, sw, 32), [[610, 160], [610, 840]], [[620, 490], [810, 490]],
    ];
    const aiBase = makeDenseGlyph(13, 2), biangBase = makeDenseGlyph(56, 3), taitoBase = makeDenseGlyph(84, 4);

    const cases: Array<{ id: string; char: string; drawings: RawDrawingRecord[] }> = [
      { id: 'U+3143', char: 'ㅃ', drawings: [{ strokes: [cleanBB[0], cleanBB[1], cleanBB[2], [[810, 250], [810, 775], [585, 775], [585, 470], [800, 410]]], region: 'kr', createdAt: '2026-12-25T00:00:00Z' }, ...Array.from({ length: 8 }, (_, i) => ({ strokes: jitter(cleanBB, (i % 3) * 10 - 10, (i % 2) * 12 - 6), region: 'kr', createdAt: `2026-12-25T00:0${i + 1}:00Z` }))] },
      { id: 'U+BE68', char: '빨', drawings: [{ strokes: [cleanPpal[0], [[315, 200], [315, 460], [195, 460], [195, 315], [308, 285]], ...cleanPpal.slice(2)], region: 'kr', createdAt: '2026-12-25T01:00:00Z' }, ...Array.from({ length: 6 }, (_, i) => ({ strokes: jitter(cleanPpal, (i % 3) * 8 - 8, (i % 2) * 8 - 4), region: 'kr', createdAt: `2026-12-25T01:0${i + 1}:00Z` }))] },
      { id: 'U+C778', char: '인', drawings: [makeArc(500, 500, 260, 220, 90, 325, 40), makeArc(500, 500, 260, 220, -90, -356, 40), makeArc(498, 502, 258, 222, -88, -358, 40), makeArc(502, 498, 262, 218, -92, -354, 40), makeArc(500, 500, 260, 220, -90, 355, 40)].map((s, i) => ({ strokes: [s], region: 'kr', createdAt: `2026-12-26T00:0${i}:00Z` })) },
      { id: 'U+C601', char: '영', drawings: [[90, 345], [-90, -355], [-85, -360], [-95, 352], [180, -354]].map(([a0, sw], i) => ({ strokes: jitter(yeongBase(a0, sw), i * 3 - 6, i * 2 - 4), region: 'kr', createdAt: `2026-12-26T01:0${i}:00Z` })) },
      { id: 'U+3147', char: 'ㅇ', drawings: [[90, 355], [-90, -352], [-85, -360], [-95, -375], [-90, 356], [180, -358]].map(([a0, sw], i) => ({ strokes: [makeArc(500 + i * 2 - 5, 500, 308, 308, a0, sw, 40)], region: 'kr', createdAt: `2026-12-25T02:0${i}:00Z` })) },
      { id: 'U+C544', char: '아', drawings: [[90, 350], [-90, -355], [-85, -358], [-90, 352]].map(([a0, sw], i) => ({ strokes: jitter(ahBase(a0, sw), i * 4 - 6, 0), region: 'kr', createdAt: `2026-12-26T02:0${i}:00Z` })) },
      { id: 'U+611B', char: '愛', drawings: Array.from({ length: 10 }, (_, i) => ({ strokes_json: i % 2 === 0 ? Array.from(encodeStrokesBlob(jitter(aiBase, (i % 3) * 6 - 6, (i % 2) * 6 - 3))) : encodeStrokesBlob(jitter(aiBase, (i % 3) * 6 - 6, (i % 2) * 6 - 3)), region: i % 2 === 0 ? 'tw' : 'jp', createdAt: `2026-12-26T03:${String(i).padStart(2, '0')}:00Z` })) },
      { id: 'U+30EDE', char: '𰻞', drawings: Array.from({ length: 4 }, (_, i) => ({ strokes: jitter(biangBase, i * 4 - 6, i * 3 - 4), region: 'cn', createdAt: `2026-12-26T04:0${i}:00Z` })) },
      { id: 'U+3106C', char: '𱁬', drawings: Array.from({ length: 3 }, (_, i) => ({ strokes: jitter(taitoBase, i * 3 - 3, i * 2 - 2), region: 'jp', createdAt: `2026-12-26T05:0${i}:00Z` })) },
      { id: 'U+D5E6', char: '헦', drawings: REAL_GLYPH_DRAWINGS['U+D5E6'] },
      { id: 'U+445E', char: '䑞', drawings: REAL_GLYPH_DRAWINGS['U+445E'] },
      { id: 'U+C488', char: '쒈', drawings: REAL_GLYPH_DRAWINGS['U+C488'] },
      { id: 'U+53C8', char: '又', drawings: REAL_GLYPH_DRAWINGS['U+53C8'] },
      {
        id: 'U+C5C4',
        char: '엄',
        drawings: [
          ...Array.from({ length: 12 }, (_, i) => ({
            ownerId: 'anon_spam_1',
            strokes: jitter(makeDenseGlyph(9, 7), i * 2 - 10, 0),
            region: 'kr',
            createdAt: `2026-12-26T07:00:${String(i).padStart(2, '0')}Z`,
          })),
          ...Array.from({ length: 5 }, (_, i) => ({
            ownerId: `anon_honest_${i}`,
            strokes: jitter(makeDenseGlyph(6, 2), i * 3 - 6, i * 2 - 4),
            region: 'kr',
            createdAt: `2026-12-25T07:00:${String(i).padStart(2, '0')}Z`,
          })),
        ],
      },
    ];

    for (const c of cases) {
      const tsOut = recomputeGlyphFromDrawings({ id: c.id, char: c.char }, c.drawings);
      const wasmOut = recomputeGlyphFromDrawingsFast({ id: c.id, char: c.char }, c.drawings);
      expect(wasmOut.algoVersion, c.char).toBe(tsOut.algoVersion);
      expect(wasmOut.strokeCount, c.char).toBe(tsOut.strokeCount);
      expect(wasmOut.dominantGroupKey, c.char).toBe(tsOut.dominantGroupKey);
      expect(wasmOut.consensusOrder, c.char).toEqual(tsOut.consensusOrder);
      expect(wasmOut.dominantShare, c.char).toBe(tsOut.dominantShare);
      expect(wasmOut.recomputeStats, c.char).toEqual(tsOut.recomputeStats);
      expect(Object.keys(wasmOut.orderVariants).sort(), c.char).toEqual(Object.keys(tsOut.orderVariants).sort());
      expect(wasmOut.orderTimeline, c.char).toEqual(tsOut.orderTimeline);
      expect(maxStrokesError(tsOut.meanStrokes, wasmOut.meanStrokes), `${c.char} meanStrokes`).toBeLessThanOrEqual(0.1);
    }

    let tsLive = emptyState('U+3143', 'ㅃ'), wasmLive = emptyState('U+3143', 'ㅃ');
    for (const d of cases[0].drawings) {
      const tsRes = applyDrawingToGlyph(tsLive, d.strokes, { region: d.region, nowIso: d.createdAt! });
      const wasmRes = applyDrawingToGlyphFast(wasmLive, d.strokes, { region: d.region, nowIso: d.createdAt! });
      expect(wasmRes.accepted).toBe(tsRes.accepted);
      if (wasmRes.accepted && tsRes.accepted) {
        expect([wasmRes.summary.matchedOrder, wasmRes.summary.consensusOrder, wasmRes.summary.avgDistance, wasmRes.summary.outlierSkippedFromMean])
          .toEqual([tsRes.summary.matchedOrder, tsRes.summary.consensusOrder, tsRes.summary.avgDistance, tsRes.summary.outlierSkippedFromMean]);
        expect(maxStrokesError(tsRes.state.meanStrokes, wasmRes.state.meanStrokes)).toBeLessThanOrEqual(0.1);
        tsLive = tsRes.state; wasmLive = wasmRes.state;
      }
    }
    const tsBad = applyDrawingToGlyph(tsLive, [], { nowIso: '2026-12-26T06:00:00Z' });
    const wasmBad = applyDrawingToGlyphFast(wasmLive, [], { nowIso: '2026-12-26T06:00:00Z' });
    expect(wasmBad.accepted).toBe(false);
    if (!tsBad.accepted && !wasmBad.accepted) expect(wasmBad.reason).toBe(tsBad.reason);
  });

  it('matches buildTrueTypeFont & streaming glyph encoder structurally and byte-for-byte across scripts & dense glyphs', () => {
    const loop = makeArc(500, 500, 260, 260, -90, 360, 17);
    loop[loop.length - 1] = [loop[0][0], loop[0][1]];
    const entries: FontGlyphEntry[] = [
      { char: '愛', strokes: makeDenseGlyph(13, 1) },
      { char: '一', strokes: [[[131, 498], [869, 504]]] },
      { char: '串', strokes: [[[200, 300], [800, 300]], [[500, 180], [500, 820]]] },
      { char: '來', strokes: [[[200, 250], [800, 250]], [[500, 140], [500, 860]], [[500, 350], [200, 750]], [[500, 350], [800, 750]]] },
      { char: 'っ', strokes: [[[132, 223], [865, 223], [865, 776]]] },
      { char: 'ょ', strokes: [[[188, 134], [802, 134], [802, 855], [188, 855]]] },
      { char: 'ˊ', strokes: [[[168, 847], [831, 154]]] },
      { char: 'ˋ', strokes: [[[148, 184], [852, 816]]] },
      { char: '。', strokes: [loop] },
      { char: '，', strokes: [[[520, 153], [480, 620], [364, 866]]], crowdRawBbox: [195, 720, 280, 905], k1Count: 12 },
      { char: '“', strokes: [[[220, 192], [148, 796]], [[853, 192], [720, 796]]] },
      { char: '”', strokes: [[[167, 195], [280, 830]], [[740, 195], [830, 830]]] },
      { char: 'ㅇ', strokes: [loop] },
      { char: '!', strokes: [[[250, 180], [250, 650]], [[250, 790]]] },
      { char: '𰻞', codepoint: 0x30ede, strokes: makeDenseGlyph(56, 2) },
      { char: '𱁬', codepoint: 0x3106c, strokes: makeDenseGlyph(84, 3) },
    ];
    const opts = { familyName: 'Sinosphere Sans', version: 'Version 1.42', timestamp: 1735689600000 };
    const tsTtf = buildTrueTypeFont(entries, opts), wasmTtf = buildTrueTypeFontFast(entries, opts);
    const wasmJsonTtf = buildTrueTypeFontJsonWasm(entries, opts);
    expect(Buffer.from(wasmJsonTtf).equals(Buffer.from(tsTtf))).toBe(true);

    expect(wasmTtf.byteLength % 4).toBe(0);
    expect(calcTableChecksum(wasmTtf)).toBe(0xb1b0afba);
    const tsInfo = parseSfntSummary(tsTtf), wasmInfo = parseSfntSummary(wasmTtf);
    expect(wasmInfo.tags).toEqual(tsInfo.tags);
    expect(wasmInfo.numGlyphs).toBe(tsInfo.numGlyphs);
    expect(wasmInfo.contours).toEqual(tsInfo.contours);
    expect(Buffer.from(wasmTtf).equals(Buffer.from(tsTtf))).toBe(true);

    for (const e of entries) {
      const cp = e.codepoint ?? e.char!.codePointAt(0)!;
      const strokes = e.strokes!;
      const raw = expandGlyphStrokesForCodepoint(cp, strokes, DEFAULT_HALF_WIDTH, {
        ascender: FONT_ASCENDER,
        crowdRawBbox: e.crowdRawBbox ?? null,
        k1Count: e.k1Count ?? 0,
      });
      const fitted = applyOpticalMetrics(raw, cp);
      const glyf = new ByteWriter(512);
      const info = encodeSimpleGlyph(glyf, fitted.contours, createGlyphScratch());
      const wasmEnc = encodeStreamingGlyphFast(cp, strokes, undefined, e.crowdRawBbox ?? null, e.k1Count ?? 0)!;
      expect(wasmEnc).not.toBeNull();
      expect([wasmEnc.empty, wasmEnc.advanceWidth, wasmEnc.xMin, wasmEnc.yMin, wasmEnc.xMax, wasmEnc.yMax, wasmEnc.numPoints, wasmEnc.numContours])
        .toEqual([info.empty, fitted.advanceWidth, info.xMin, info.yMin, info.xMax, info.yMax, info.numPoints, info.numContours]);
      expect(Buffer.from(wasmEnc.glyfBytes).equals(Buffer.from(glyf.toUint8Array()))).toBe(true);
    }

    // OpenType kern Format 0 byte-for-byte parity between TS, WASM-BIN, and WASM-JSON
    const kernOpts = {
      ...opts,
      kerningPairs: [
        { leftCp: '愛'.codePointAt(0)!, rightCp: '一'.codePointAt(0)!, value: -82.4 },
        { leftCp: 'っ'.codePointAt(0)!, rightCp: 'ょ'.codePointAt(0)!, value: -165.6 },
        { leftCp: 'っ'.codePointAt(0)!, rightCp: 'ょ'.codePointAt(0)!, value: -148.2 },
        { leftCp: '一'.codePointAt(0)!, rightCp: '串'.codePointAt(0)!, value: 36.5 },
        { leftCp: '。'.codePointAt(0)!, rightCp: '，'.codePointAt(0)!, value: 0.1 },
        { leftCp: 0x9999, rightCp: '愛'.codePointAt(0)!, value: -120 },
      ],
    };
    const tsKernTtf = buildTrueTypeFont(entries, kernOpts);
    const wasmKernBin = buildTrueTypeFontFast(entries, kernOpts);
    const wasmKernJson = buildTrueTypeFontJsonWasm(entries, kernOpts);
    expect(calcTableChecksum(wasmKernBin)).toBe(0xb1b0afba);
    expect(parseSfntSummary(wasmKernBin).tags).toContain('kern');
    expect(Buffer.from(wasmKernBin).equals(Buffer.from(tsKernTtf))).toBe(true);
    expect(Buffer.from(wasmKernJson).equals(Buffer.from(tsKernTtf))).toBe(true);
  });
});
