import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  ALGO_VERSION, dominantGroupKey, fitBox, lineUpWithOrder, parseOrderKey,
  recomputeGlyphFromDrawings, resample, shapeSimilarity,
} from '$lib/domain/averaging';
import { simplifySumToStrokes } from '$lib/domain/averagingGroups';
import { bucketCoherentSupport, evaluateCandidateBucket, type ValidBucketItem } from '$lib/domain/averagingMedoid';
import { MAX_ALT_STROKE_GROUPS, farDistFor, isTightStrokeMatch, maxStrokeFarFor, type RawDrawingRecord } from '$lib/domain/averagingTypes';
import { buildInkGridUnit, inkShareDiff, strokeTangentStats, validateAndNormalizeStrokes } from '$lib/domain/strokeGeometry';
import {
  STALE_MAJORITY_COOLDOWN_MS,
  markStaleMajorityChecked,
  resetWorkerCachesForTest,
  staleMajorityCheckAt,
} from '$lib/server/api/routerCache';
import { queryGlyphDetailFromDb } from '$lib/server/api/routerDrawings';
import { buildGlyphRowValues, toAtlasEntry, toPublicGlyph } from '$lib/server/api/storeCore';
import type { D1Database, D1PreparedStatement, ExecutionCtx } from '$lib/server/api/d1Types';
import type { Point, Stroke } from '$lib/types';

function createMockD1(): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql', '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return (r === undefined ? null : r) as T | null; },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  return {
    sqlite, prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
}

const handVary = (strokes: Stroke[], seed: number): Stroke[] => {
  const ox = ((seed * 29) % 19) - 9, oy = ((seed * 43) % 19) - 9;
  return strokes.map((s, si) => s.map(([x, y], pi): Point => [
    Math.round((x + ox + (((seed + 1) * 17 + si * 31 + pi * 13) % 13) - 6) * 10) / 10,
    Math.round((y + oy + (((seed + 1) * 23 + si * 37 + pi * 17) % 13) - 6) * 10) / 10,
  ]));
};

const toBucketItem = (strokes: Stroke[], idx: number): ValidBucketItem => {
  const checked = validateAndNormalizeStrokes(strokes);
  if (!checked.ok) throw new Error(checked.reason);
  const resampled = checked.normalized.map((s) => resample(s));
  return {
    idx, normalized: checked.normalized, resampled, grid: buildInkGridUnit(resampled, true),
    strokeCount: resampled.length, scribbleScore: checked.geom.scribbleScore, maxSharp: checked.geom.maxSharp,
    isScribble: false, refSim: null, region: 'kr', createdAt: `2026-12-25T00:${String(idx % 60).padStart(2, '0')}:00Z`,
  };
};

// Bimodal 4-stroke ㅃ allographs (incompatible stroke topologies: 凵+─ vs ┐+└) & unimodal 3-stroke ㅃ
const B4_A: Stroke[] = [
  [[160, 220], [160, 790], [440, 790], [440, 220]], [[165, 505], [435, 505]],
  [[560, 220], [560, 790], [840, 790], [840, 220]], [[565, 505], [835, 505]],
];
const B4_B: Stroke[] = [
  [[170, 220], [170, 505], [430, 505]], [[430, 220], [430, 790], [170, 790], [170, 510]],
  [[570, 220], [570, 505], [830, 505]], [[830, 220], [830, 790], [570, 790], [570, 510]],
];
const B3: Stroke[] = [[[170, 220], [170, 790], [830, 790], [830, 220]], [[450, 220], [450, 780]], [[180, 500], [820, 500]]];

// Multi-style 빠 (U+BE60) strokes across 6, 5, 10, 8, 7, 9, 4 strokes
const A_TAIL: Stroke[] = [[[760, 140], [760, 860]], [[760, 490], [890, 490]]];
const PPA_6: Stroke[] = [[[150, 220], [150, 760], [360, 760], [360, 220]], [[155, 490], [355, 490]], [[430, 220], [430, 760], [640, 760], [640, 220]], [[435, 490], [635, 490]], ...A_TAIL];
const PPA_5: Stroke[] = [[[150, 220], [150, 760], [640, 760], [640, 220]], [[395, 220], [395, 760]], [[155, 490], [635, 490]], ...A_TAIL];
const PPA_10: Stroke[] = [
  [[150, 220], [150, 760]], [[355, 220], [355, 760]], [[150, 490], [355, 490]], [[150, 760], [355, 760]],
  [[435, 220], [435, 760]], [[640, 220], [640, 760]], [[435, 490], [640, 490]], [[435, 760], [640, 760]], ...A_TAIL,
];
const PPA_8: Stroke[] = [
  [[150, 220], [150, 760], [355, 760]], [[355, 220], [355, 760]], [[155, 490], [355, 490]],
  [[435, 220], [435, 760], [640, 760]], [[640, 220], [640, 760]], [[440, 490], [640, 490]], ...A_TAIL,
];
const PPA_7: Stroke[] = [...PPA_8.slice(0, 3), [[435, 220], [435, 760], [640, 760], [640, 220]], [[440, 490], [635, 490]], ...A_TAIL];
const PPA_9: Stroke[] = [...PPA_10.slice(0, 4), ...PPA_8.slice(3)];
const PPA_4: Stroke[] = [[[160, 240], [160, 760], [630, 760], [630, 240]], [[160, 500], [630, 500]], ...A_TAIL];

const makeBatch = (base: Stroke[], n: number, seedBase: number, hour: number, region = 'kr'): RawDrawingRecord[] =>
  Array.from({ length: n }, (_, i) => ({
    strokes: handVary(base, seedBase + i), region,
    createdAt: `2026-12-25T${String(hour).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`,
  }));

describe('multi-cluster coherent bucket evaluation, alt stroke-count groups, and all-time strokeCountBreakdown', () => {
  it('scores bimodal 4-stroke bucket (12 A + 12 B = 24) above unimodal 3-stroke (15) without smearing A and B', () => {
    const itemA = toBucketItem(B4_A, 0), itemB = toBucketItem(B4_B, 1);
    const ab = lineUpWithOrder(itemB.resampled, itemA.resampled, false, true);
    const abTan = strokeTangentStats(ab.unwarped, itemA.resampled);
    expect(isTightStrokeMatch(ab.costDist, ab.maxStrokeCost, abTan.minCos, shapeSimilarity(B4_B, B4_A), farDistFor(4), maxStrokeFarFor(4), abTan.measuredCount, inkShareDiff(ab.unwarped, itemA.resampled))).toBe(false);

    const eval4 = evaluateCandidateBucket(4, [
      ...Array.from({ length: 12 }, (_, i) => toBucketItem(handVary(B4_A, i + 1), i)),
      ...Array.from({ length: 12 }, (_, i) => toBucketItem(handVary(B4_B, i + 50), 12 + i)),
    ]);
    expect(eval4.tightSize).toBe(12);
    expect(bucketCoherentSupport(eval4)).toBe(24);
    expect(eval4.subClusters?.map((c) => c.tightSize)).toEqual([12, 12]);

    const out = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, [
      ...makeBatch(B4_A, 12, 1, 1), ...makeBatch(B4_B, 12, 50, 2), ...makeBatch(B3, 15, 100, 3),
    ]);
    expect(out.algoVersion).toBe(ALGO_VERSION);
    expect(out.strokeCount).toBe(4);
    expect(out.dominantGroupKey).toBe('4');
    expect(dominantGroupKey(out.groups)).toBe('4');
    expect(out.recomputeStats.inlierCount).toBe(12);
    expect(out.recomputeStats.meanCoherence).toBeGreaterThanOrEqual(0.88);

    const meanResampled = fitBox(out.meanStrokes).map((s) => resample(s));
    const dA = lineUpWithOrder(meanResampled, itemA.resampled, false, true).costDist;
    const dB = lineUpWithOrder(meanResampled, itemB.resampled, false, true).costDist;
    expect(Math.min(dA, dB)).toBeLessThan(25);
    expect(Math.max(dA, dB)).toBeGreaterThan(90);
    expect(shapeSimilarity(simplifySumToStrokes(out.groups['3'].sum, out.groups['3'].n), B3)).toBeGreaterThan(0.92);

    // Sampled medoid path (m = 40 > MEDOID_FULL_MAX = 25): 20 A + 20 B still beats 25 unimodal 3-stroke
    const largeOut = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, [
      ...makeBatch(B4_A, 20, 1, 4), ...makeBatch(B4_B, 20, 80, 5), ...makeBatch(B3, 25, 200, 6),
    ]);
    expect(largeOut.strokeCount).toBe(4);
    expect(largeOut.recomputeStats.inlierCount).toBe(20);

    // Noise resistance: 8 clean 4-stroke + 12 divergent doodles must NOT inflate coherent support over 15 clean 3-stroke
    const doodles: RawDrawingRecord[] = Array.from({ length: 12 }, (_, idx) => {
      const a = (idx * 37) % 300, b = (idx * 61) % 300;
      return {
        region: 'other', createdAt: `2026-12-25T07:${String(20 + idx).padStart(2, '0')}:00Z`,
        strokes: [
          idx % 2 === 0 ? [[140 + a, 150 + b], [860 - b, 840 - a]] : [[840 - a, 160 + b], [160 + b, 850 - a]],
          [[150 + ((idx * 97) % 500), 140], [150 + ((idx * 131) % 500), 860]],
          [[140, 160 + ((idx * 109) % 580)], [860, 160 + ((idx * 173) % 580)]],
          [[200 + ((idx * 73) % 450), 200 + ((idx * 89) % 450)], [800 - ((idx * 41) % 450), 800 - ((idx * 53) % 450)]],
        ],
      };
    });
    const noiseOut = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, [
      ...makeBatch(B4_A, 8, 1, 7), ...doodles, ...makeBatch(B3, 15, 1, 8),
    ]);
    expect(noiseOut.strokeCount).toBe(3);
    expect(noiseOut.recomputeStats.inlierCount).toBe(15);

    const scaleSum = (s: Stroke[], k: number) => s.map((l) => l.map(([x, y]): Point => [x * k, y * k]));
    expect(dominantGroupKey({
      '4': { n: 12, count: 12, sum: scaleSum(itemA.resampled, 12) },
      '4.1': { n: 12, count: 12, sum: scaleSum(itemB.resampled, 12) },
      '3': { n: 15, count: 15, sum: scaleSum(toBucketItem(B3, 99).resampled, 15) },
    })).toBe('4');
  });

  it('recomputeGlyphFromDrawings preserves top coherent alt stroke-count groups (capped at 4) with crisp means & orderVariants', () => {
    const out = recomputeGlyphFromDrawings({ id: 'U+BE60', char: '빠' }, [
      ...makeBatch(PPA_6, 16, 1, 1), ...makeBatch(PPA_5, 8, 30, 2), ...makeBatch(PPA_10, 6, 60, 3),
      ...makeBatch(PPA_8, 5, 90, 4), ...makeBatch(PPA_7, 3, 120, 5), ...makeBatch(PPA_9, 2, 150, 6),
      { strokes: Array.from({ length: 12 }, (_, k): Stroke => [[140, 140 + k * 60], [860, 140 + k * 60]]), region: 'other', createdAt: '2026-12-25T10:00:00Z' },
      { strokes: Array.from({ length: 12 }, (_, k): Stroke => [[140 + k * 60, 140], [140 + k * 60, 860]]), region: 'other', createdAt: '2026-12-25T10:01:00Z' },
    ]);
    expect(out.strokeCount).toBe(6);
    expect(out.dominantGroupKey).toBe('6');
    expect(dominantGroupKey(out.groups)).toBe('6');
    expect(Object.keys(out.groups).sort((a, b) => Number(a) - Number(b))).toEqual(['5', '6', '7', '8', '10']);
    expect(Object.keys(out.groups).length).toBe(1 + MAX_ALT_STROKE_GROUPS);
    expect(out.groups['9']).toBeUndefined();
    expect(out.groups['12']).toBeUndefined();

    for (const [k, ref] of [['6', PPA_6], ['5', PPA_5], ['10', PPA_10], ['8', PPA_8], ['7', PPA_7]] as const) {
      const mean = simplifySumToStrokes(out.groups[k].sum, out.groups[k].n);
      expect(mean.length).toBe(Number(k));
      expect(shapeSimilarity(mean, ref)).toBeGreaterThan(k === '6' ? 0.91 : 0.92);
    }
    expect(out.dominantShare).toBe(100);
    for (const sc of [5, 10, 8, 7]) expect(Object.keys(out.orderVariants).some((k) => parseOrderKey(k).length === sc)).toBe(true);

    const pub = toPublicGlyph(out);
    expect(Object.keys(pub.orderVariants).every((k) => parseOrderKey(k).length === 6)).toBe(true);
    expect(pub.strokeCountBreakdown?.map((s) => [s.strokeCount, s.count])).toEqual([[6, 16], [5, 8], [10, 6], [8, 5], [7, 3]]);
    for (const s of pub.strokeCountBreakdown || []) {
      expect(s.meanStrokes?.length).toBe(s.strokeCount);
      expect(s.consensusOrder?.length).toBe(s.strokeCount);
    }
  });

  it('queryGlyphDetailFromDb returns exact all-time strokeCountBreakdown past LIMIT 200 with meanStrokes & legacy fallback', async () => {
    const db = createMockD1();
    const nowIso = '2026-12-25T12:00:00Z';
    const insertDrawing = db.sqlite.prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
       VALUES (?, ?, ?, 'User', 'U+BE60', '빠', ?, ?, ?, ?)`
    );
    const recent: RawDrawingRecord[] = [];
    let seq = 0;
    const addDbRows = (base: Stroke[], n: number, day: string, region: string, keepRecent: boolean) => {
      for (let i = 0; i < n; i++) {
        seq++;
        const strokes = handVary(base, seq);
        const ts = `2026-12-${day}T${String(Math.floor(seq / 60)).padStart(2, '0')}:${String(seq % 60).padStart(2, '0')}:00Z`;
        insertDrawing.run(`d_${seq}`, `anon_u${seq}`, `s_${seq}`, region, JSON.stringify(strokes), base.map((_, idx) => idx).join('-'), ts);
        if (keepRecent) recent.push({ strokes, region, createdAt: ts });
      }
    };
    addDbRows(PPA_10, 25, '10', 'kr', false);
    addDbRows(PPA_8, 15, '11', 'kr', false);
    addDbRows(PPA_4, 1, '12', 'other', false);
    insertDrawing.run('d_mig', 'migrated', null, 'kr', '[]', '', '2026-12-09T00:00:00Z');
    insertDrawing.run('d_bad', 'anon_bad', 's_bad', 'other', 'not-valid-json', '', '2026-12-09T01:00:00Z');
    addDbRows(PPA_6, 140, '20', 'kr', true);
    addDbRows(PPA_5, 40, '21', 'kr', true);
    addDbRows(PPA_10, 10, '22', 'kr', true);
    addDbRows(PPA_8, 5, '23', 'kr', true);

    const state = recomputeGlyphFromDrawings({ id: 'U+BE60', char: '빠' }, recent, { drawingCount: 236 });
    const insertGlyph = db.sqlite.prepare(
      `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
    );
    insertGlyph.run('U+BE60', ...(buildGlyphRowValues(state, toAtlasEntry(state), nowIso) as never[]));

    const detail = await queryGlyphDetailFromDb(db, 'U+BE60');
    expect(detail?.strokeCount).toBe(6);
    expect(detail?.strokeCountBreakdown?.map((s) => [s.strokeCount, s.count])).toEqual([[6, 140], [5, 40], [10, 35], [8, 20], [4, 1]]);
    const bySc = Object.fromEntries(detail!.strokeCountBreakdown!.map((s) => [s.strokeCount, s]));
    expect(bySc[6].meanStrokes?.length).toBe(6);
    expect(bySc[6].consensusOrder).toEqual([0, 1, 2, 3, 4, 5]);
    expect(shapeSimilarity(bySc[5].meanStrokes!, PPA_5)).toBeGreaterThan(0.92);
    expect(bySc[5].consensusOrder?.length).toBe(5);
    expect(shapeSimilarity(bySc[10].meanStrokes!, PPA_10)).toBeGreaterThan(0.92);
    expect(shapeSimilarity(bySc[8].meanStrokes!, PPA_8)).toBeGreaterThan(0.92);
    expect(bySc[4].meanStrokes).toBeUndefined();

    const legacy = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, [...makeBatch(B4_A, 6, 1, 1), ...makeBatch(B3, 4, 20, 2)]);
    insertGlyph.run('U+3143', ...(buildGlyphRowValues(legacy, toAtlasEntry(legacy), nowIso) as never[]));
    const legacyDetail = await queryGlyphDetailFromDb(db, 'U+3143');
    expect(legacyDetail?.strokeCountBreakdown?.map((s) => [s.strokeCount, s.count])).toEqual([[4, 6], [3, 4]]);
    expect(legacyDetail?.strokeCountBreakdown?.[0].meanStrokes?.length).toBe(4);
    expect(legacyDetail?.strokeCountBreakdown?.[1].meanStrokes?.length).toBe(3);
  });

  it('queryGlyphDetailFromDb auto-heals a stale 3-stroke majority to 4 strokes (preserving alt groups & 4-stroke orders) and cools down on scribble false alarms (#2809)', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const nowIso = '2026-12-25T13:30:00Z';

    // Track D1 write calls via wrapped prepare
    let d1Writes = 0;
    const origPrepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const stmt = origPrepare(sql);
      const wrap = (s: D1PreparedStatement): D1PreparedStatement => ({
        bind: (...args: unknown[]) => wrap(s.bind(...args)),
        first: s.first,
        all: s.all,
        run: async () => {
          d1Writes++;
          return s.run();
        },
        ...('_sql' in s ? { _sql: (s as D1PreparedStatement & { _sql: string })._sql } : {}),
      } as D1PreparedStatement);
      return wrap(stmt);
    };

    const insertGlyph = db.sqlite.prepare(
      `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 10, ?)`
    );
    const insertDrawing = db.sqlite.prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
       VALUES (?, ?, ?, 'User', ?, ?, ?, ?, '', ?)`
    );

    // 1. Seed stale U+3143 (ㅃ) row stored as 3 strokes at current ALGO_VERSION (drawingCount=525 -> partial window!)
    //    while D1 drawings actually contain 25 clean bimodal 4-stroke drawings (13 B4_A + 12 B4_B) vs 15 3-stroke (B3).
    const stale3 = recomputeGlyphFromDrawings({ id: 'U+3143', char: 'ㅃ' }, makeBatch(B3, 15, 100, 1), { drawingCount: 525 });
    expect(stale3.algoVersion).toBe(ALGO_VERSION);
    expect(stale3.strokeCount).toBe(3);
    insertGlyph.run('U+3143', ...(buildGlyphRowValues(stale3, toAtlasEntry(stale3), nowIso) as never[]));

    let seq = 0;
    const seedDrawings = (glyphId: string, char: string, rows: RawDrawingRecord[]) => {
      for (const r of rows) {
        seq++;
        insertDrawing.run(`d_${seq}`, `anon_u${seq}`, `s_${seq}`, glyphId, char, r.region || 'kr', JSON.stringify(r.strokes), r.createdAt || nowIso);
      }
    };
    seedDrawings('U+3143', 'ㅃ', [
      ...makeBatch(B4_A, 13, 1, 2),
      ...makeBatch(B4_B, 12, 50, 3),
      ...makeBatch(B3, 15, 100, 4),
    ]);

    const pending: Promise<unknown>[] = [];
    const ctx: ExecutionCtx = { waitUntil: (p) => { pending.push(p); } };
    const healedDetail = await queryGlyphDetailFromDb(db, 'U+3143', ctx);
    await Promise.all(pending);

    expect(healedDetail?.strokeCount).toBe(4);
    expect(healedDetail?.dominantGroupKey).toBe('4');
    expect(healedDetail?.drawingCount).toBe(525);
    expect(healedDetail?.meanStrokes.length).toBe(4);
    expect(healedDetail?.consensusOrder.length).toBe(4);
    const fourStrokeOrderKeys = Object.keys(healedDetail?.orderVariants || {});
    expect(fourStrokeOrderKeys.length).toBeGreaterThanOrEqual(1);
    expect(fourStrokeOrderKeys.every((k) => parseOrderKey(k).length === 4)).toBe(true);
    expect(healedDetail?.strokeCountBreakdown?.map((s) => [s.strokeCount, s.count])).toEqual([[4, 25], [3, 15]]);
    expect(healedDetail?.strokeCountBreakdown?.[0].meanStrokes?.length).toBe(4);
    expect(healedDetail?.strokeCountBreakdown?.[1].meanStrokes?.length).toBe(3);
    expect(shapeSimilarity(healedDetail!.strokeCountBreakdown![1].meanStrokes!, B3)).toBeGreaterThan(0.92);
    expect(d1Writes).toBe(1);

    const persisted = db.sqlite
      .prepare('SELECT stroke_count, dominant_group_key, version, groups_json, order_variants_json FROM glyphs WHERE glyph_id = ?')
      .get('U+3143') as { stroke_count: number; dominant_group_key: string; version: number; groups_json: string; order_variants_json: string };
    expect(persisted.stroke_count).toBe(4);
    expect(persisted.dominant_group_key).toBe('4');
    expect(persisted.version).toBe(11);
    expect(Object.keys(JSON.parse(persisted.groups_json)).sort()).toEqual(['3', '4']);
    expect(Object.keys(JSON.parse(persisted.order_variants_json)).some((k) => parseOrderKey(k).length === 4)).toBe(true);

    // Subsequent read sees stroke_count === topDbSc.strokeCount (4) -> zero extra writes
    const secondDetail = await queryGlyphDetailFromDb(db, 'U+3143', ctx);
    await Promise.all(pending);
    expect(secondDetail?.strokeCount).toBe(4);
    expect(d1Writes).toBe(1);

    // 2. False-alarm cooldown: #1 raw count in D1 is 25 divergent 4-stroke doodles vs 15 clean 3-stroke drawings
    //    -> recompute rejects doodles (keeps 3 strokes), writes nothing, preserves orderVariants, and cools down for 10 min.
    resetWorkerCachesForTest();
    const baseTime = Date.parse('2026-12-25T14:00:00Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseTime);
      const clean3 = recomputeGlyphFromDrawings({ id: 'U+3142', char: 'ㅂ' }, makeBatch(B3, 15, 200, 5), { drawingCount: 40 });
      insertGlyph.run('U+3142', ...(buildGlyphRowValues(clean3, toAtlasEntry(clean3), nowIso) as never[]));
      const doodles: RawDrawingRecord[] = Array.from({ length: 25 }, (_, idx) => {
        const a = (idx * 37) % 300, b = (idx * 61) % 300;
        return {
          region: 'other',
          createdAt: `2026-12-25T08:${String(idx % 60).padStart(2, '0')}:00Z`,
          strokes: [
            idx % 2 === 0 ? [[140 + a, 150 + b], [860 - b, 840 - a]] : [[840 - a, 160 + b], [160 + b, 850 - a]],
            [[150 + ((idx * 97) % 500), 140], [150 + ((idx * 131) % 500), 860]],
            [[140, 160 + ((idx * 109) % 580)], [860, 160 + ((idx * 173) % 580)]],
            [[200 + ((idx * 73) % 450), 200 + ((idx * 89) % 450)], [800 - ((idx * 41) % 450), 800 - ((idx * 53) % 450)]],
          ],
        };
      });
      seedDrawings('U+3142', 'ㅂ', [...makeBatch(B3, 15, 200, 5), ...doodles]);

      d1Writes = 0;
      const scribbleRes1 = await queryGlyphDetailFromDb(db, 'U+3142', ctx);
      await Promise.all(pending);
      expect(scribbleRes1?.strokeCount).toBe(3);
      expect(scribbleRes1?.orderVariants['0-1-2']?.count).toBe(15);
      expect(d1Writes).toBe(0);
      expect(staleMajorityCheckAt.get('U+3142')).toBe(baseTime);

      // Within 10-minute cooldown -> skips recompute completely (timestamp unchanged, zero writes)
      vi.setSystemTime(baseTime + STALE_MAJORITY_COOLDOWN_MS - 1000);
      const scribbleRes2 = await queryGlyphDetailFromDb(db, 'U+3142', ctx);
      await Promise.all(pending);
      expect(scribbleRes2?.strokeCount).toBe(3);
      expect(d1Writes).toBe(0);
      expect(staleMajorityCheckAt.get('U+3142')).toBe(baseTime);

      // After cooldown expires -> re-checks once, still refuses doodles & performs zero writes
      vi.setSystemTime(baseTime + STALE_MAJORITY_COOLDOWN_MS + 1000);
      const scribbleRes3 = await queryGlyphDetailFromDb(db, 'U+3142', ctx);
      await Promise.all(pending);
      expect(scribbleRes3?.strokeCount).toBe(3);
      expect(d1Writes).toBe(0);
      expect(staleMajorityCheckAt.get('U+3142')).toBe(baseTime + STALE_MAJORITY_COOLDOWN_MS + 1000);

      // Bounded cache cap (<= 500 entries)
      resetWorkerCachesForTest();
      for (let i = 0; i < 550; i++) markStaleMajorityChecked(`U+${(0x4e00 + i).toString(16).toUpperCase()}`, baseTime);
      expect(staleMajorityCheckAt.size).toBe(500);
    } finally {
      vi.useRealTimers();
      resetWorkerCachesForTest();
    }
  });
});
