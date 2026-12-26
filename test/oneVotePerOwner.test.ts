import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ALGO_VERSION, recomputeGlyphFromDrawings, type RawDrawingRecord } from '$lib/domain/averaging';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { recomputeGlyphFromDrawingsFast } from '$lib/server/wasmCore';
import type { D1Database, D1PreparedStatement, ExecutionCtx, WorkerEnv } from '$lib/server/api/d1Types';
import type { GlyphDetail, GlyphDrawingsResponse, GlyphStrokeOrderResponse, Point, Stroke } from '$lib/types';

function createMockD1() {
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
  const db: D1Database & { sqlite: DatabaseSync } = {
    sqlite,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
  return db;
}

const shift = (strokes: Stroke[], dx: number, dy = 0): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));

// Clean 6-stroke 엄 (ㅇ + ㅓ + ㅁ) vs 9-stroke spam "엄..." (6 strokes + 3 trailing dots)
const EOM_6: Stroke[] = [
  [[260, 210], [200, 320], [260, 430], [340, 320], [260, 210]],
  [[440, 320], [580, 320]],
  [[600, 150], [600, 500]],
  [[260, 610], [260, 840]],
  [[260, 610], [640, 610], [640, 840]],
  [[260, 840], [640, 840]],
];
const EOM_9_SPAM: Stroke[] = [
  ...EOM_6,
  [[740, 790], [765, 815]],
  [[810, 790], [835, 815]],
  [[880, 790], [905, 815]],
];
const SHAN_3: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
const SHAN_4: Stroke[] = [...SHAN_3, [[350, 260], [650, 260]]];

describe('1 Person = 1 Vote Per Character (Newest Writing) [R460]', () => {
  it('defeats 50x single-owner 9-stroke 엄... spam against 10 distinct 6-stroke 엄 owners with exact TS<->Rust WASM parity', () => {
    const records: RawDrawingRecord[] = [];
    for (let i = 0; i < 50; i++) {
      records.push({
        ownerId: 'anon_spammer_480',
        sessionId: `spam_s_${i}`,
        region: 'kr',
        strokes: shift(EOM_9_SPAM, (i % 5) * 4 - 8, (i % 3) * 3 - 3),
        createdAt: `2026-12-26T01:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
      });
    }
    for (let i = 0; i < 10; i++) {
      records.push({
        ownerId: `anon_real_${i}`,
        sessionId: `real_s_${i}`,
        region: 'kr',
        strokes: shift(EOM_6, (i % 4) * 5 - 7, (i % 3) * 4 - 4),
        createdAt: `2026-12-25T10:00:${String(i).padStart(2, '0')}Z`,
      });
    }

    const tsOut = recomputeGlyphFromDrawings({ id: 'U+C5C4', char: '엄' }, records);
    const wasmOut = recomputeGlyphFromDrawingsFast({ id: 'U+C5C4', char: '엄' }, records);
    expect(tsOut.algoVersion).toBe(10);
    expect(tsOut.strokeCount).toBe(6);
    expect(tsOut.drawingCount).toBe(11); // 10 honest + 1 spammer vote
    expect(tsOut.recomputeStats.validCount).toBe(11);
    expect(tsOut.recomputeStats.duplicatesRemoved).toBe(49);
    expect(wasmOut.algoVersion).toBe(tsOut.algoVersion);
    expect(wasmOut.strokeCount).toBe(tsOut.strokeCount);
    expect(wasmOut.drawingCount).toBe(tsOut.drawingCount);
    expect(wasmOut.recomputeStats).toEqual(tsOut.recomputeStats);
    expect(wasmOut.meanStrokes).toEqual(tsOut.meanStrokes);
  });

  it('keeps ONLY each owner newest writing regardless of input order and keeps empty/migrated rows distinct', () => {
    // Owner A drew 9-stroke earlier, then redrew clean 6-stroke later -> 6-stroke vote must win!
    const reversedOrder: RawDrawingRecord[] = [
      { ownerId: 'anon_a', region: 'kr', strokes: EOM_6, createdAt: '2026-12-26T05:00:00Z' },
      { ownerId: 'anon_a', region: 'kr', strokes: EOM_9_SPAM, createdAt: '2026-12-25T05:00:00Z' },
      { ownerId: '', region: 'kr', strokes: shift(EOM_6, 4), createdAt: '2026-12-25T01:00:00Z' },
      { ownerId: 'migrated', region: 'kr', strokes: shift(EOM_6, -4), createdAt: '2026-12-25T02:00:00Z' },
      { ownerId: 'migrated', region: 'kr', strokes: shift(EOM_6, 6), createdAt: '2026-12-25T03:00:00Z' },
    ];
    const tsOut = recomputeGlyphFromDrawings({ id: 'U+C5C4', char: '엄' }, reversedOrder);
    const wasmOut = recomputeGlyphFromDrawingsFast({ id: 'U+C5C4', char: '엄' }, reversedOrder);
    expect(tsOut.recomputeStats.validCount).toBe(4); // 1 anon_a + 1 empty + 2 migrated
    expect(tsOut.recomputeStats.duplicatesRemoved).toBe(1);
    expect(tsOut.strokeCount).toBe(6);
    expect(wasmOut.recomputeStats).toEqual(tsOut.recomputeStats);
    expect(wasmOut.meanStrokes).toEqual(tsOut.meanStrokes);
  });

  it('heals V9 spam-corrupted glyph idempotently, preserves pre-D1 legacy counts, and deduplicates stroke-order & gallery endpoints', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };

    // Seed U+C5C4 at stale V9 with 1 pre-D1 legacy count + 10 real users + 50 spam rows from 1 spammer = drawing_count 61
    const staleAtlas = JSON.stringify({ n: 61, s: EOM_9_SPAM, o: [0, 1, 2, 3, 4, 5, 6, 7, 8], sh: 83, vc: 1, v: 9, u: '2026-12-26T00:00:00Z' });
    db.sqlite.prepare(
      `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at)
       VALUES ('U+C5C4', '엄', 61, 9, '9', ?, '{}', '[0,1,2,3,4,5,6,7,8]', 83, '{"0-1-2-3-4-5-6-7-8":{"count":50,"weight":50,"regions":{"kr":50}}}', '[]', ?, 5, '2026-12-26T00:00:00Z')`
    ).run(JSON.stringify(EOM_9_SPAM), staleAtlas);

    const ins = db.sqlite.prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at)
       VALUES (?, ?, ?, 'User', 'U+C5C4', '엄', 'kr', ?, ?, '0-1-2-3-4-5', ?)`
    );
    for (let i = 0; i < 10; i++) {
      ins.run(`real_${i}`, `anon_real_${i}`, `rs_${i}`, JSON.stringify(shift(EOM_6, i * 2 - 8)), 6, `2026-12-25T10:00:${String(i).padStart(2, '0')}Z`);
    }
    for (let i = 0; i < 50; i++) {
      ins.run(`spam_${i}`, 'anon_spam_boss', `ss_${i}`, JSON.stringify(shift(EOM_9_SPAM, (i % 3) * 2)), 9, `2026-12-26T02:${String(i).padStart(2, '0')}:00Z`);
    }

    // 1. GET /api/glyphs/U+C5C4 heals V9 -> V10, snaps back to 6-stroke 엄, drops 49 spam rows while preserving the 1 pre-D1 legacy row (61 - 49 = 12)
    const res1 = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2BC5C4'), env);
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as { glyph: GlyphDetail };
    expect(body1.glyph.strokeCount).toBe(6);
    expect(body1.glyph.drawingCount).toBe(12);
    expect(body1.glyph.strokeCountBreakdown?.map((b) => [b.strokeCount, b.count])).toEqual([[6, 10], [9, 1]]);
    expect(body1.glyph.regionalShowdown?.regions[0]?.drawingCount).toBe(11);

    // 2. Second GET after cache reset MUST be 100% idempotent (never double-subtracts spamExcess!)
    resetWorkerCachesForTest();
    const res2 = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2BC5C4'), env);
    const body2 = (await res2.json()) as { glyph: GlyphDetail };
    expect(body2.glyph.drawingCount).toBe(12);
    expect(body2.glyph.strokeCount).toBe(6);

    // 3. GET /api/glyphs/U+C5C4/stroke-order?strokes=9 reports 1 distinct owner (not 50!)
    const so9 = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2BC5C4/stroke-order?strokes=9'), env)).json()) as GlyphStrokeOrderResponse;
    expect(so9.totalDrawings).toBe(1);

    // 4. GET /api/glyphs/U+C5C4/drawings shows 11 distinct owners (spammer appears ONCE with newest row spam_49!)
    const gal = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2BC5C4/drawings?limit=48'), env)).json()) as GlyphDrawingsResponse;
    expect(gal.drawings).toHaveLength(11);
    expect(gal.drawings[0].id).toBe('spam_49');
  });

  it('accepts repeat POST /api/drawings & /api/drawings/batch with zero count/credit inflation and updates owner single vote', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    const bg: Promise<unknown>[] = [];
    const ctx: ExecutionCtx = { waitUntil: (p) => { bg.push(p); } };

    // First write by alice on 山 (3 strokes) -> 201, count = 1, wall_credits = 1
    const first = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SHAN_3, region: 'tw', anonId: 'alice_001', sessionId: 's_1', displayName: 'Alice' }),
    }), env);
    expect(first.status).toBe(201);
    const b1 = (await first.json()) as { glyph: GlyphDetail; updatedExisting?: boolean };
    expect(b1.glyph.drawingCount).toBe(1);
    expect(b1.glyph.strokeCount).toBe(3);

    // Repeat write by alice on SAME glyph 山 (4 strokes, new sessionId) -> 200 updatedExisting, archived in drawings, count & credits stay 1, vote updates to 4 strokes!
    const repeat = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SHAN_4, region: 'tw', anonId: 'alice_001', sessionId: 's_2', displayName: 'Alice' }),
    }), env);
    expect(repeat.status).toBe(200);
    const b2 = (await repeat.json()) as { ok: boolean; accepted: boolean; updatedExisting?: boolean; glyph: GlyphDetail };
    expect(b2.ok && b2.accepted && b2.updatedExisting).toBe(true);
    expect(b2.glyph.drawingCount).toBe(1);
    expect(b2.glyph.strokeCount).toBe(4);
    expect((db.sqlite.prepare('SELECT COUNT(*) AS c FROM drawings WHERE owner_id = ? AND glyph_id = ?').get('anon_alice_001', 'U+5C71') as { c: number }).c).toBe(2);
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_alice_001') as { drawing_count: number }).drawing_count).toBe(1);

    // Mixed batch by alice: repeat U+5C71 (back to 3 strokes) + NEW U+6C34 (水) -> only +1 credit (total 2), U+5C71 count stays 1 & heals back to 3 strokes!
    const batch = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ glyphId: 'U+5C71', strokes: SHAN_3 }, { glyphId: 'U+6C34', strokes: SHAN_3 }],
        region: 'tw', anonId: 'alice_001', sessionId: 's_3', displayName: 'Alice',
      }),
    }), env, ctx);
    expect(batch.status).toBe(201);
    await Promise.all(bg);
    const b3 = (await batch.json()) as { savedCount: number; results: Array<{ glyphId: string; ok: boolean; updatedExisting?: boolean }> };
    expect(b3.savedCount).toBe(2);
    expect(b3.results.find((r) => r.glyphId === 'U+5C71')?.updatedExisting).toBe(true);
    expect(b3.results.find((r) => r.glyphId === 'U+6C34')?.updatedExisting).toBeUndefined();
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_alice_001') as { drawing_count: number }).drawing_count).toBe(2);
    expect((db.sqlite.prepare('SELECT drawing_count, stroke_count FROM glyphs WHERE glyph_id = ?').get('U+5C71') as { drawing_count: number; stroke_count: number })).toEqual({ drawing_count: 1, stroke_count: 3 });
    expect((db.sqlite.prepare('SELECT COUNT(*) AS c FROM drawings WHERE owner_id = ? AND glyph_id = ?').get('anon_alice_001', 'U+5C71') as { c: number }).c).toBe(3);
    expect(ALGO_VERSION).toBe(10);
  });
});
