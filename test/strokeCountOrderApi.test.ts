import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { parseOrderKey, recomputeGlyphFromDrawings } from '$lib/domain/averaging';
import { advanceOrderState } from '$lib/domain/averagingGroups';
import type { OrderVariantRecord, RawDrawingRecord } from '$lib/domain/averagingTypes';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { queryGlyphDetailFromDb } from '$lib/server/api/routerDrawings';
import { buildStrokeCountBreakdown, emptyGlyphState } from '$lib/server/api/storeCore';
import type { D1Database, D1PreparedStatement, ExecutionCtx, WorkerEnv } from '$lib/server/api/d1Types';
import type { GlyphStrokeOrderResponse, Point, Stroke } from '$lib/types';

const ROOT = path.resolve(import.meta.dirname, '..');

function createMockD1(): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0005_perf_indexes.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql']) {
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8'));
  }
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => {
      const r = sqlite.prepare(sql).get(...(params as never[]));
      return (r === undefined ? null : r) as T | null;
    },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  return {
    sqlite,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
}

function makeDistinctStrokes(count: number): Stroke[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
  const rows = Math.max(1, Math.ceil(count / cols));
  const cellW = 720 / cols, cellH = 720 / rows;
  const half = Math.max(22, Math.min(55, Math.min(cellW, cellH) * 0.32));
  return Array.from({ length: count }, (_, i) => {
    const cx = 140 + ((i % cols) + 0.5) * cellW;
    const cy = 140 + (Math.floor(i / cols) + 0.5) * cellH;
    return i % 2 === 0 ? [[cx - half, cy], [cx, cy + 2], [cx + half, cy]] : [[cx, cy - half], [cx + 2, cy], [cx, cy + half]];
  });
}

function jitter(strokes: Stroke[], seed: number): Stroke[] {
  const ox = ((seed * 11) % 7) - 3, oy = ((seed * 17) % 7) - 3;
  return strokes.map((s, si) =>
    s.map(([x, y], pi): Point => [
      Math.round((x + ox + (((seed + 1) * 7 + si * 13 + pi * 5) % 5) - 2) * 10) / 10,
      Math.round((y + oy + (((seed + 1) * 11 + si * 17 + pi * 7) % 5) - 2) * 10) / 10,
    ])
  );
}

function insertDrawing(
  sqlite: DatabaseSync,
  r: { id: string; ownerId?: string; sessionId?: string | null; name?: string; glyphId: string; char: string; region: string; strokesJson: string; createdAt: string }
) {
  sqlite
    .prepare(`INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`)
    .run(r.id, r.ownerId ?? `anon_secret_${r.id}`, r.sessionId ?? `sess_${r.id}`, r.name ?? `PrivateName_${r.id}`, r.glyphId, r.char, r.region, r.strokesJson, r.createdAt);
}

describe('Per-stroke-count stroke-order API, rich alt variants, and 32-count breakdown (#2806)', () => {
  it('GET /api/glyphs/U+611B/stroke-order?strokes=12 returns full meanStrokes, distinct orders + region flags, timeline, private no-cache, and zero PII', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    const base12 = makeDistinctStrokes(12);
    const base13 = makeDistinctStrokes(13);
    const orderA = Array.from({ length: 12 }, (_, i) => i);
    const orderB = [0, 1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11];
    const orderC = [0, 1, 2, 3, 4, 5, 7, 6, 8, 9, 10, 11];

    for (let i = 0; i < 4; i++) {
      insertDrawing(db.sqlite, { id: `d13_${i}`, glyphId: 'U+611B', char: '愛', region: 'tw', strokesJson: JSON.stringify(jitter(base13, i + 1)), createdAt: `2026-12-20T01:0${i}:00Z` });
    }
    insertDrawing(db.sqlite, { id: 'd12_mig', ownerId: 'migrated', glyphId: 'U+611B', char: '愛', region: 'jp', strokesJson: JSON.stringify(base12), createdAt: '2026-12-20T02:00:00Z' });
    insertDrawing(db.sqlite, { id: 'd12_bad', glyphId: 'U+611B', char: '愛', region: 'cn', strokesJson: 'not-json', createdAt: '2026-12-20T02:01:00Z' });

    const specs: Array<[number[], string]> = [
      [orderA, 'tw'], [orderA, 'tw'], [orderA, 'jp'], [orderA, 'cn'], [orderA, 'kr'],
      [orderB, 'jp'], [orderB, 'jp'], [orderB, 'cn'], [orderC, 'hk'], [orderC, 'other'],
    ];
    specs.forEach(([ord, region], idx) => {
      insertDrawing(db.sqlite, {
        id: `d12_${idx}`, ownerId: `anon_private_owner_${idx}`, sessionId: `sess_private_${idx}`, name: `SecretContributor_${idx}`,
        glyphId: 'U+611B', char: '愛', region,
        strokesJson: JSON.stringify(jitter(ord.map((k) => base12[k]), idx + 10)),
        createdAt: `2026-12-24T10:${String(idx).padStart(2, '0')}:00Z`,
      });
    });

    const pending: Promise<unknown>[] = [];
    const ctx: ExecutionCtx = { waitUntil: (p) => { pending.push(p); } };
    const res = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order?strokes=12'), env, ctx);
    await Promise.all(pending);

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-cache');
    const rawText = await res.text();
    for (const leak of ['owner_id', 'ownerId', 'session_id', 'sessionId', 'anon_private_owner_', 'SecretContributor_']) {
      expect(rawText).not.toContain(leak);
    }

    const body = JSON.parse(rawText) as GlyphStrokeOrderResponse;
    expect(body).toMatchObject({ ok: true, glyphId: 'U+611B', char: '愛', strokeCount: 12, totalDrawings: 10, inlierCount: 10, dominantShare: 50 });
    expect(body.meanStrokes.length).toBe(12);
    expect(body.consensusOrder.length).toBe(12);
    expect(body.orderTimeline.length).toBeGreaterThanOrEqual(2);

    const variants = Object.entries(body.orderVariants).sort((a, b) => b[1].count - a[1].count);
    expect(variants.map(([, v]) => v.count)).toEqual([5, 3, 2]);
    for (const [k] of variants) expect(parseOrderKey(k).length).toBe(12);
    expect(variants[0][1].regions).toMatchObject({ tw: 2, jp: 1, cn: 1, kr: 1 });
    expect(variants[1][1].regions).toMatchObject({ jp: 2, cn: 1 });
    expect(variants[2][1].regions).toMatchObject({ hk: 1, other: 1 });

    // Character param hits canonical ISO cache + HEAD works cleanly
    const byChar = await handleApiRequest(new Request(`https://sinosphere-sans.com/api/glyphs/${encodeURIComponent('愛')}/stroke-order?strokes=12`), env, ctx);
    expect(byChar.status).toBe(200);
    expect(byChar.headers.get('x-cache')).toBe('ISO-HIT');
    const headRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order?strokes=12', { method: 'HEAD' }), env, ctx);
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('cache-control')).toBe('private, no-cache');
    expect(await headRes.text()).toBe('');

    const plan = db.sqlite.prepare(
      `EXPLAIN QUERY PLAN SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings
       WHERE glyph_id = ? AND owner_id != 'migrated' AND json_valid(strokes_json) AND json_type(strokes_json) = 'array' AND json_array_length(strokes_json) = ?
       ORDER BY created_at DESC LIMIT 200`
    ).all('U+611B', 12) as Array<{ detail?: string }>;
    expect(plan.map((p) => p.detail || '').join(' ')).toContain('idx_drawings_glyph');
  });

  it('handles single-drawing Other stroke count (14 strokes) and strict 400/404/empty-200 validation', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    insertDrawing(db.sqlite, { id: 'd14_1', glyphId: 'U+611B', char: '愛', region: 'jp', strokesJson: JSON.stringify(makeDistinctStrokes(14)), createdAt: '2026-12-25T08:00:00Z' });

    const rareRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order?strokes=14'), env);
    expect(rareRes.status).toBe(200);
    expect(rareRes.headers.get('cache-control')).toBe('private, no-cache');
    const rare = (await rareRes.json()) as GlyphStrokeOrderResponse;
    expect(rare).toMatchObject({ ok: true, glyphId: 'U+611B', strokeCount: 14, totalDrawings: 1, inlierCount: 1, dominantShare: 100 });
    expect(rare.meanStrokes.length).toBe(14);
    expect(rare.consensusOrder).toEqual(Array.from({ length: 14 }, (_, i) => i));
    const rareEntries = Object.values(rare.orderVariants);
    expect(rareEntries.length).toBe(1);
    expect(rareEntries[0].count).toBe(1);
    expect(rareEntries[0].regions?.jp).toBe(1);

    for (const q of ['', '?strokes=', '?strokes=0', '?strokes=-1', '?strokes=abc', '?strokes=12abc', '?strokes=12.5', '?strokes=97', '?strokes=999']) {
      expect((await handleApiRequest(new Request(`https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order${q}`), env)).status, q).toBe(400);
    }
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/bad_token/stroke-order?strokes=12'), env)).status).toBe(400);
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B18CFF/stroke-order?strokes=12'), env)).status).toBe(404);

    const emptyRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order?strokes=20'), env);
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({
      ok: true, glyphId: 'U+611B', char: '愛', strokeCount: 20, totalDrawings: 0, inlierCount: 0,
      meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [],
    });
  });

  it('retains up to 32 stroke counts in breakdown/DB and top 5 per alt group (24 side orders) in averaging', async () => {
    const state = emptyGlyphState({ id: 'U+611B', char: '愛' });
    expect(buildStrokeCountBreakdown(state, Array.from({ length: 15 }, (_, i) => ({ strokeCount: i + 5, count: 30 - i }))).length).toBe(15);
    expect(buildStrokeCountBreakdown(state, Array.from({ length: 40 }, (_, i) => ({ strokeCount: i + 1, count: 100 - i }))).length).toBe(32);

    const db = createMockD1();
    for (let sc = 5; sc <= 16; sc++) {
      insertDrawing(db.sqlite, { id: `sc_${sc}`, glyphId: 'U+611B', char: '愛', region: 'tw', strokesJson: JSON.stringify(makeDistinctStrokes(sc)), createdAt: `2026-12-25T00:${String(sc).padStart(2, '0')}:00Z` });
    }
    const detail = await queryGlyphDetailFromDb(db, 'U+611B');
    expect(detail?.strokeCountBreakdown?.length).toBe(12);

    const domBase = makeDistinctStrokes(6), altBase = makeDistinctStrokes(5);
    const altPerms = [[0, 1, 2, 3, 4], [1, 0, 2, 3, 4], [0, 2, 1, 3, 4], [0, 1, 3, 2, 4], [0, 1, 2, 4, 3], [4, 3, 2, 1, 0]];
    const records: RawDrawingRecord[] = Array.from({ length: 30 }, (_, i) => ({
      strokes: jitter(domBase, i + 1), region: 'tw', createdAt: `2026-12-25T01:${String(i).padStart(2, '0')}:00Z`,
    }));
    altPerms.forEach((perm, oi) => {
      for (let r = 0; r < 6 - oi; r++) {
        records.push({ strokes: jitter(perm.map((k) => altBase[k]), 100 + oi * 10 + r), region: 'jp', createdAt: `2026-12-25T02:${String(oi * 10 + r).padStart(2, '0')}:00Z` });
      }
    });
    const computed = recomputeGlyphFromDrawings({ id: 'U+611B', char: '愛' }, records);
    expect(computed.strokeCount).toBe(6);
    expect(Object.keys(computed.orderVariants).filter((k) => parseOrderKey(k).length === 5).length).toBe(5);

    const seeded: Record<string, OrderVariantRecord> = { '0-1-2-3-4-5': { count: 20, weight: 20, regions: { tw: 20 } } };
    for (let i = 0; i < 26; i++) seeded[`0-1-2-${10 + i}`] = { count: 30 - i, weight: 30 - i, regions: { jp: 30 - i } };
    const adv = advanceOrderState(seeded, [], {
      domStrokeCount: 6, orderKey: '0-1-2-3-4-5', contributed: true, recordOrder: true, region: 'tw',
      nowIso: '2026-12-25T12:00:00Z', pull: 0.2, drawingCount: 21, strokes: domBase,
    });
    expect(Object.keys(adv.prunedVariants).filter((k) => parseOrderKey(k).length === 4).length).toBe(24);
  });
});
