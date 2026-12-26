import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { analyzePhraseCapture, buildEmpiricalBayesKerning, getOpticalClass, shrinkEmpiricalKern } from '$lib/domain/phraseAnalysis';
import { lookupServerPhrase, sampleEverydayPhrases } from '$lib/server/phraseAtlas';
import {
  decodePhraseMetaBlob, decodePhraseStrokesBlob, encodePhraseMetaBlob, encodePhraseStrokesBlob,
  normalizePhraseStrokes, PHRASE_META_MAGIC_0, PHRASE_META_MAGIC_1,
  type PhraseMetaPayload, type PhraseStrokeInput,
} from '$lib/domain/phraseCodec';
import { buildTrueTypeFont, calcTableChecksum, type FontGlyphEntry, type FontKerningPair } from '$lib/domain/fontBuilder';
import { fetchEmpiricalKerning, fetchPhraseCounts, fetchPhrasesBySessionIds, fetchRecentPhrases, savePhraseDrawing } from '$lib/server/phraseStore';
import { buildReplayFromRun, mergeRuns } from '$lib/utils/feedHelpers';
import type { D1Database, D1PreparedStatement } from '$lib/server/api/d1Types';
import type { DrawingRun, Stroke } from '$lib/types';

function createPhraseD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(fs.readFileSync(new URL('../migrations/0009_phrase_drawings.sql', import.meta.url), 'utf8'));
  sqlite.exec(fs.readFileSync(new URL('../migrations/0010_phrase_session_idx.sql', import.meta.url), 'utf8'));
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return (r === undefined ? null : r) as T | null; },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  const db: D1Database & { sqlite: DatabaseSync } = {
    sqlite,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) {
        const sql = (s as D1PreparedStatement & { _sql: string })._sql;
        out.push(/^\s*SELECT\b/i.test(sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
  return db;
}

function makeHorizontalPhraseStrokes(): PhraseStrokeInput[] {
  // 3-char phrase "一點點": slim '一' (1 stroke), dense '點' (2 strokes), dense '點' (2 strokes)
  return [
    { pts: [[100, 250], [160, 250]], dt: [0, 12], p: [500, 520], tx: [10, 10], ty: [20, 20], gapMs: 0, pointerType: 'pen' },
    { pts: [[195, 190], [285, 190], [285, 290]], dt: [0, 10, 11], p: [450, 600, 550], tx: [12, 12, 11], ty: [22, 22, 22], gapMs: 360, pointerType: 'pen' },
    { pts: [[205, 240], [275, 240]], dt: [0, 11], p: [480, 480], tx: [12, 12], ty: [21, 21], gapMs: 85, pointerType: 'pen' },
    { pts: [[315, 192], [405, 192], [405, 292]], dt: [0, 10, 10], p: [440, 580, 520], tx: [11, 11, 10], ty: [20, 20, 20], gapMs: 390, pointerType: 'pen' },
    { pts: [[325, 242], [395, 242]], dt: [0, 10], p: [490, 490], tx: [11, 11], ty: [20, 20], gapMs: 92, pointerType: 'pen' },
  ];
}

function makeVerticalPhraseStrokes(): PhraseStrokeInput[] {
  // 3-char vertical phrase "大丈夫" (2 strokes each stacked top->bottom)
  return [
    { pts: [[200, 80], [280, 80]], dt: [0, 12], gapMs: 0, pointerType: 'touch' },
    { pts: [[240, 60], [240, 140]], dt: [0, 14], gapMs: 90, pointerType: 'touch' },
    { pts: [[200, 175], [280, 175]], dt: [0, 12], gapMs: 340, pointerType: 'touch' },
    { pts: [[240, 158], [240, 232]], dt: [0, 13], gapMs: 88, pointerType: 'touch' },
    { pts: [[202, 268], [282, 268]], dt: [0, 11], gapMs: 370, pointerType: 'touch' },
    { pts: [[242, 250], [242, 330]], dt: [0, 12], gapMs: 84, pointerType: 'touch' },
  ];
}

describe('Freehand Phrase Capture: K2/S2 codecs, clustering, kerning & catalog (#2870)', () => {
  it('round-trips K2 binary metadata and aspect-preserving S2 strokes losslessly & rejects corrupt data', () => {
    const raw: Stroke[] = [[[120, 180], [640, 180]], [[800, 100], [800, 420]]];
    const { strokes: norm, rawBbox } = normalizePhraseStrokes(raw, 1000, 500);
    expect(rawBbox).toEqual([120, 100, 800, 420]);
    // Aspect ratio preserved: dx=680, dy=240 -> scaled by 1000/max(1000,500) = 1.0
    expect(norm[0][0]).toEqual([120, 180]);
    expect(norm[1][1]).toEqual([800, 420]);

    const { strokes: normWide } = normalizePhraseStrokes(raw, 2000, 500);
    expect(normWide[0][0]).toEqual([60, 90]);
    expect(normWide[1][1]).toEqual([400, 210]);

    const s2 = encodePhraseStrokesBlob(normWide);
    expect(decodePhraseStrokesBlob(s2)).toEqual(normWide);
    expect(decodePhraseStrokesBlob(new Uint8Array([0x00, 0x01, 0x02]))).toBeNull();
    expect(decodePhraseStrokesBlob(new Uint8Array([0x53, 0x32, 0xff, 0xff]))).toBeNull();

    const metaFull: PhraseMetaPayload = {
      dir: 'v',
      pointerType: 'pen',
      canvasW: 1240,
      canvasH: 520,
      rawBbox: [101.4, 88.2, 1120.8, 412.6],
      strokeGapsMs: [0, 92, 345, 88],
      dt: [[0, 8, 9, 8], [0, 10, 10], [0, 7, 8, 8, 9], [0, 12]],
      pressure: [
        [400, 520, 520, 610],
        [],
        Array.from({ length: 22 }, (_, i) => 300 + i * 15), // exercises extended zero-delta2 RLE
        [500],
      ],
      tiltX: [[22, 22, 20, 18], [], Array.from({ length: 22 }, () => -14), [0]],
      tiltY: [[16, 16, 16, 14], [], Array.from({ length: 22 }, () => 38), [0]],
      undoCount: 2,
      clearCount: 1,
      durationMs: 4120,
      osFamily: 'ipados',
      uiLang: 'zh-TW',
      cfCountry: 'TW',
    };
    const k2 = encodePhraseMetaBlob(metaFull);
    expect([k2[0], k2[1]]).toEqual([PHRASE_META_MAGIC_0, PHRASE_META_MAGIC_1]);
    expect(decodePhraseMetaBlob(k2)).toEqual(metaFull);

    // Minimal horizontal metadata without optional arrays
    const metaMin: PhraseMetaPayload = {
      dir: 'h', pointerType: 'mouse', canvasW: 800, canvasH: 340,
      strokeGapsMs: [0, 140], undoCount: 0, clearCount: 0, durationMs: 0,
      osFamily: 'macos', uiLang: 'en', cfCountry: '',
    };
    expect(decodePhraseMetaBlob(encodePhraseMetaBlob(metaMin))).toEqual(metaMin);
    expect(decodePhraseMetaBlob(new Uint8Array([0x4b, 0x31, 0x00, 0x00]))).toBeNull();
    expect(decodePhraseMetaBlob(k2.subarray(0, 6))).toBeNull();
  });

  it('segments horizontal and vertical freehand captures accurately and applies Bayesian kerning shrinkage', () => {
    const h = analyzePhraseCapture('一點點', makeHorizontalPhraseStrokes(), 'h');
    expect(h.chars).toEqual(['一', '點', '點']);
    expect(h.breakIndices).toEqual([1, 3]);
    expect(h.clusters.map((c) => c.char)).toEqual(['一', '點', '點']);
    expect(h.kerningPairs).toHaveLength(2);
    expect(h.kerningPairs[0].pairKey).toBe('一|點');
    expect(h.kerningPairs[1].pairKey).toBe('點|點');
    expect(h.kerningPairs[0].kernEm).toBeLessThan(0); // slim '一' tucks tighter than 1.12x em
    expect(h.meanInterMs).toBeGreaterThan(h.meanIntraMs);
    expect(h.effectiveHz).toBeGreaterThan(50);

    const v = analyzePhraseCapture('大丈夫', makeVerticalPhraseStrokes(), 'v');
    expect(v.dir).toBe('v');
    expect(v.breakIndices).toEqual([2, 4]);
    expect(v.kerningPairs.map((p) => p.pairKey)).toEqual(['大|丈', '丈|夫']);
    expect(v.actualSpan).toBeGreaterThan(200);

    expect(analyzePhraseCapture('測試', [], 'h').clusters).toEqual([]);

    // Bayesian shrinkage: w = n / (n + priorWeight), clamped [-0.36, 0.16]
    expect(shrinkEmpiricalKern(-0.2, 0)).toBe(0);
    expect(shrinkEmpiricalKern(-0.2, 3, 3)).toBe(-0.1);
    expect(shrinkEmpiricalKern(-0.2, 9, 3)).toBe(-0.15);
    expect(shrinkEmpiricalKern(-0.9, 100, 3)).toBe(-0.36);
    expect(shrinkEmpiricalKern(0.9, 100, 3)).toBe(0.16);
  });

  it('classifies geometric optical classes and shrinks sparse kerning pairs toward class priors [R268, R492]', () => {
    expect([getOpticalClass('가'), getOpticalClass('간'), getOpticalClass('っ'), getOpticalClass('あ'), getOpticalClass('。'), getOpticalClass('亠'), getOpticalClass('亻')])
      .toEqual(['hangul_open', 'hangul_coda', 'kana_small', 'hira', 'punct_low', 'hanzi_flat', 'hanzi_slim']);
    const eb = buildEmpiricalBayesKerning([
      { leftChar: '一', rightChar: '個', dir: 'h', sampleCount: 30, sumKernEm: -6.0 },
      { leftChar: '一', rightChar: '定', dir: 'h', sampleCount: 1, sumKernEm: 0.0 },
    ], 4, 20);
    expect(eb.classPriors['hanzi_box|hanzi_box']?.meanEm).toBeLessThan(-0.1);
    expect(eb.pairs['一|定'].kernEm).toBeLessThan(-0.08);
    expect(lookupServerPhrase('時間', 'tw')?.region).toBe('tw');
    const round = sampleEverydayPhrases({ region: 'tw', count: 6, countsByPhrase: { 我們: 500 }, seenPhrases: ['時間'], rng: () => 0.1 });
    expect(round).toHaveLength(6);
    expect(round.some((p) => p.phrase === '時間' || p.phrase === '我們')).toBe(false);
  });

  it('encodes valid OpenType kern Format 0 binary table with sorted GID pairs and exact SFNT checksum', () => {
    const entries: FontGlyphEntry[] = [
      { char: '一', strokes: [[[140, 500], [860, 500]]] },
      { char: '點', strokes: [[[200, 200], [800, 200]], [[500, 200], [500, 800]]] },
      { char: '愛', strokes: [[[200, 300], [800, 300]], [[200, 700], [800, 700]]] },
    ];
    const pairs: FontKerningPair[] = [
      { leftCp: '點'.codePointAt(0)!, rightCp: '一'.codePointAt(0)!, value: -65.4 },
      { leftCp: '一'.codePointAt(0)!, rightCp: '點'.codePointAt(0)!, value: -140.2 },
      { leftCp: '一'.codePointAt(0)!, rightCp: '點'.codePointAt(0)!, value: -128.6 }, // duplicate overrides
      { leftCp: '一'.codePointAt(0)!, rightCp: '愛'.codePointAt(0)!, value: 42 },
      { leftCp: '愛'.codePointAt(0)!, rightCp: '點'.codePointAt(0)!, value: 0.2 }, // rounds to 0 -> omitted
      { leftCp: 0x9999, rightCp: '一'.codePointAt(0)!, value: -100 }, // unmapped -> omitted
    ];
    const ttf = buildTrueTypeFont(entries, { timestamp: 1735689600000, kerningPairs: pairs });
    expect(calcTableChecksum(ttf)).toBe(0xb1b0afba);

    const dv = new DataView(ttf.buffer, ttf.byteOffset, ttf.byteLength);
    const numTables = dv.getUint16(4, false);
    const tags: string[] = [];
    let kernOff = -1, kernLen = 0;
    for (let i = 0; i < numTables; i++) {
      const p = 12 + i * 16;
      const tag = String.fromCharCode(ttf[p], ttf[p + 1], ttf[p + 2], ttf[p + 3]);
      tags.push(tag);
      if (tag === 'kern') { kernOff = dv.getUint32(p + 8, false); kernLen = dv.getUint32(p + 12, false); }
    }
    expect(tags).toEqual(['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'kern', 'loca', 'maxp', 'name', 'post']);
    expect(kernOff).toBeGreaterThan(0);

    const kv = new DataView(ttf.buffer, ttf.byteOffset + kernOff, kernLen);
    expect([kv.getUint16(0, false), kv.getUint16(2, false)]).toEqual([0, 1]); // v0, 1 subtable
    expect([kv.getUint16(4, false), kv.getUint16(6, false), kv.getUint16(8, false)]).toEqual([0, 14 + 3 * 6, 0x0001]);
    // nPairs=3 -> maxPow2=2, searchRange=12, entrySelector=1, rangeShift=6
    expect([kv.getUint16(10, false), kv.getUint16(12, false), kv.getUint16(14, false), kv.getUint16(16, false)]).toEqual([3, 12, 1, 6]);

    const parsed: Array<{ key: number; val: number }> = [];
    for (let i = 0; i < 3; i++) {
      const off = 18 + i * 6;
      const l = kv.getUint16(off, false), r = kv.getUint16(off + 2, false), v = kv.getInt16(off + 4, false);
      parsed.push({ key: ((l << 16) | r) >>> 0, val: v });
    }
    expect(parsed[0].key).toBeLessThan(parsed[1].key);
    expect(parsed[1].key).toBeLessThan(parsed[2].key);
    expect(parsed.map((p) => p.val).sort((a, b) => a - b)).toEqual([-129, -65, 42]);
  });

  it('persists S2+K2 phrase drawings and aggregates empirical kerning atomically in isolated SQLite D1', async () => {
    const db = createPhraseD1();
    const s1 = await savePhraseDrawing(db, {
      phrase: '一點點', region: 'tw', dir: 'h', strokes: makeHorizontalPhraseStrokes(),
      canvasW: 800, canvasH: 400, ownerId: 'secret_owner_1', sessionId: 'secret_sess_1',
      displayName: 'Evan', osFamily: 'macos', uiLang: 'zh-TW', cfCountry: 'TW', durationMs: 2200,
    });
    const s2 = await savePhraseDrawing(db, {
      phrase: '一點點', region: 'tw', dir: 'h', strokes: makeHorizontalPhraseStrokes(),
      canvasW: 800, canvasH: 400, ownerId: 'secret_owner_2', sessionId: 'secret_sess_2',
      displayName: 'Mei', osFamily: 'ipados', uiLang: 'zh-TW', cfCountry: 'TW', durationMs: 1950,
    });
    expect(s1.id).not.toBe(s2.id);
    expect(s2.totalPhraseDrawings).toBe(2);

    const { counts, totalPhraseDrawings, kerningCount } = await fetchPhraseCounts(db);
    expect(counts['一點點']).toBe(2);
    expect(totalPhraseDrawings).toBe(2);
    expect(kerningCount).toBe(2);

    const { pairs } = await fetchEmpiricalKerning(db, 'h');
    expect(pairs['一|點']?.sampleCount).toBe(2);
    expect(pairs['一|點']?.kernEm).toBeLessThan(0);

    const recent = await fetchRecentPhrases(db, { phrase: '一點點', dir: 'h', limit: 10 });
    expect(recent).toHaveLength(2);
    expect(recent[0].strokes).toHaveLength(5);
    expect(recent[0].meta?.cfCountry).toBe('TW');
    expect(JSON.stringify(recent)).not.toContain('secret_owner_1');
    expect(JSON.stringify(recent)).not.toContain('secret_sess_1');
  });

  it('joins session phrases cleanly by session_id without leaking owner_id and forwards phrases into feed merge & replay', async () => {
    const db = createPhraseD1();
    await savePhraseDrawing(db, {
      phrase: '一點點', region: 'tw', dir: 'h', strokes: makeHorizontalPhraseStrokes(),
      canvasW: 800, canvasH: 400, ownerId: 'secret_owner_join', sessionId: 'sess_join_1',
    });
    await savePhraseDrawing(db, {
      phrase: '大丈夫', region: 'jp', dir: 'v', strokes: makeVerticalPhraseStrokes(),
      canvasW: 400, canvasH: 500, ownerId: 'secret_owner_join', sessionId: 'sess_join_1',
    });
    await savePhraseDrawing(db, {
      phrase: '我們', region: 'cn', dir: 'h', strokes: makeHorizontalPhraseStrokes(),
      canvasW: 800, canvasH: 400, ownerId: 'secret_owner_other', sessionId: 'sess_join_2',
    });

    const bySession = await fetchPhrasesBySessionIds(db, ['sess_join_1', 'sess_join_1', '', 'sess_missing', 'sess_join_2']);
    expect(bySession.size).toBe(2);
    expect(bySession.has('sess_missing')).toBe(false);

    const s1Phrases = bySession.get('sess_join_1')!;
    expect(s1Phrases.map((p) => p.phrase)).toEqual(['一點點', '大丈夫']);
    expect(s1Phrases.map((p) => p.dir)).toEqual(['h', 'v']);
    expect(s1Phrases.map((p) => p.flags)).toEqual(['🇹🇼', '🇯🇵']);
    expect(s1Phrases[0].strokes).toHaveLength(5);
    expect(s1Phrases[1].strokes).toHaveLength(6);
    expect(s1Phrases[0].strokes.every((st) => st.every(([x, y]) => Number.isInteger(x) && Number.isInteger(y)))).toBe(true);
    expect(JSON.stringify(Array.from(bySession.values()))).not.toContain('secret_owner_join');

    // Graceful fallback on null DB or missing phrase_drawings table
    expect((await fetchPhrasesBySessionIds(null, ['sess_join_1'])).size).toBe(0);
    const emptySqlite = new DatabaseSync(':memory:');
    const emptyStmt = (sql: string): D1PreparedStatement => ({
      bind: () => emptyStmt(sql),
      first: async () => null,
      all: async <T>() => ({ results: emptySqlite.prepare(sql).all() as T[], success: true }),
      run: async () => ({ success: true }),
    });
    const emptyDb: D1Database = {
      prepare: (sql: string) => emptyStmt(sql),
      batch: async () => [],
    };
    expect((await fetchPhrasesBySessionIds(emptyDb, ['sess_join_1'])).size).toBe(0);

    // Feed merge & replay forwarding preserve both single chars and phrases
    const baseRun: DrawingRun = {
      id: 'sess_join_1',
      sessionId: 'sess_join_1',
      region: 'tw',
      contributorName: 'Evan',
      charCount: 8,
      items: Array.from({ length: 8 }, (_, i) => ({
        id: `d_${i}`, glyphId: 'U+4E00', char: '一', strokes: [[[100, 500], [900, 500]]],
      })),
    };
    const merged = mergeRuns([baseRun], [{ ...baseRun, items: [], phrases: s1Phrases, charCount: 10 }]);
    expect(merged).toHaveLength(1);
    expect(merged[0].phrases?.map((p) => p.phrase)).toEqual(['一點點', '大丈夫']);
    expect(merged[0].charCount).toBe(10);

    const replay = buildReplayFromRun(merged[0], {});
    expect(replay?.items).toHaveLength(8);
    expect(replay?.phrases?.map((p) => p.phrase)).toEqual(['一點點', '大丈夫']);
  });
});
