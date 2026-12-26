import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ALGO_VERSION, POINTS } from '$lib/domain/averaging';
import { advanceOrderState } from '$lib/domain/averagingGroups';
import { tenth, type OrderTimelineRecord, type StrokeGroup } from '$lib/domain/averagingTypes';
import {
  GROUPS_MAGIC_0, GROUPS_MAGIC_1, GROUPS_ZLIB_MAGIC_0, GROUPS_ZLIB_MAGIC_1,
  STROKES_MAGIC_0, STROKES_MAGIC_1, decodeGroupsPayload, decodeStrokesPayload,
  encodeGroupsBlob, encodeGroupsBlobUncompressed, encodeStrokesBlob,
  isBinaryCodecPayload, slimOrderTimelineForStorage,
} from '$lib/domain/strokeCodec';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { queryBootstrapPayload } from '$lib/server/api/storeQueries';
import { buildFontsToR2 } from '$lib/server/fontCron';
import type { D1Database, D1PreparedStatement, R2Bucket, WorkerEnv } from '$lib/server/api/d1Types';
import type { Point, Stroke } from '$lib/types';
import { runBackfill } from '../scripts/backfill-d1-compress.mjs';

const MIGRATIONS = [
  '0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql',
  '0005_perf_indexes.sql', '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql',
];

const toD1RpcRow = <T>(row: T): T => {
  if (!row || typeof row !== 'object') return row;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row as Record<string, unknown>)) out[k] = v instanceof Uint8Array ? Array.from(v) : v;
  return out as T;
};

function createD1(sqlitePath = ':memory:', { rpc = true, init = true } = {}): D1Database & { sqlite: DatabaseSync } {
  const sqlite = new DatabaseSync(sqlitePath);
  if (init) for (const f of MIGRATIONS) sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  const wrap = <T>(r: T): T => (rpc ? toD1RpcRow(r) : r);
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return r === undefined ? null : wrap(r as T); },
    all: async <T>() => ({ results: (sqlite.prepare(sql).all(...(params as never[])) as T[]).map(wrap), success: true }),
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

function makeStrokes(strokeCount: number, ptsPerStroke = 28, seed = 1): Stroke[] {
  const cols = Math.max(1, Math.ceil(Math.sqrt(strokeCount))), rows = Math.max(1, Math.ceil(strokeCount / cols));
  const cw = 720 / cols, ch = 720 / rows;
  return Array.from({ length: strokeCount }, (_, s) => {
    const x0 = 140 + (s % cols) * cw + 6, y0 = 140 + Math.floor(s / cols) * ch + 6, horiz = s % 2 === 0;
    return Array.from({ length: ptsPerStroke }, (_, i): Point => {
      const t = ptsPerStroke > 1 ? i / (ptsPerStroke - 1) : 0;
      const curve = Math.sin(t * Math.PI + s * 0.4 + seed) * 14;
      return [tenth(horiz ? x0 + t * (cw - 12) : x0 + cw * 0.45 + curve), tenth(horiz ? y0 + ch * 0.45 + curve : y0 + t * (ch - 12))];
    });
  });
}

function maxCoordErr(a: Stroke[], b: Stroke[]): number {
  expect(b.length).toBe(a.length);
  let err = 0;
  for (let s = 0; s < a.length; s++) {
    expect(b[s].length).toBe(a[s].length);
    for (let i = 0; i < a[s].length; i++) err = Math.max(err, Math.abs(a[s][i][0] - b[s][i][0]), Math.abs(a[s][i][1] - b[s][i][1]));
  }
  return err;
}

describe('Lossless D1 binary codec, bloat removal, dual-read Worker API, and backfill (#2827)', () => {
  it('round-trips 0.1px strokes & large weighted groups bit-identically across all D1/Node shapes with >=4x / >=12x / >=14x compression', async () => {
    const biang56 = makeStrokes(56, 26, 7);
    const edge: Stroke[] = [[], [[500.3, 420.7]], [[-49.9, -12.3], [1049.8, 999.9]], [[0, 0], [0.1, -0.1], [500, 500.5], [999.9, 1000]]];
    for (const sample of [biang56, edge, [] as Stroke[]]) {
      const blob = encodeStrokesBlob(sample);
      expect([blob[0], blob[1]]).toEqual([STROKES_MAGIC_0, STROKES_MAGIC_1]);
      expect(isBinaryCodecPayload(blob)).toBe(true);
      const shapes: unknown[] = [JSON.stringify(sample), blob, Buffer.from(blob), blob.buffer.slice(0), new DataView(blob.buffer, blob.byteOffset, blob.byteLength), Array.from(blob)];
      for (const sh of shapes) { const dec = decodeStrokesPayload(sh); expect(maxCoordErr(sample, dec)).toBe(0); expect(dec).toEqual(sample); }
    }
    const drawSample = makeStrokes(10, 32, 3);
    expect(Buffer.byteLength(JSON.stringify(drawSample)) / encodeStrokesBlob(drawSample).byteLength).toBeGreaterThanOrEqual(4);

    // Weighted 48-pt groups_json (weight 60 -> coords ~60,000 -> q ~600,000, well above Int16!)
    const mkSum = (sc: number, w: number): Stroke[] =>
      makeStrokes(sc, POINTS, sc).map((l) => l.map(([x, y]): Point => [tenth(x * w), tenth(y * w)]));
    const groups: Record<string, StrokeGroup> = {
      '13': { n: 60, count: 1578.25, sum: mkSum(13, 60) },
      '12': { n: 24.375, sum: mkSum(12, 24.375) },
      '13.1': { n: 4.125, count: 5, sum: mkSum(13, 4.125) },
    };
    const g2 = encodeGroupsBlobUncompressed(groups), gz = await encodeGroupsBlob(groups);
    expect([g2[0], g2[1]]).toEqual([GROUPS_MAGIC_0, GROUPS_MAGIC_1]);
    expect([gz[0], gz[1]]).toEqual([GROUPS_ZLIB_MAGIC_0, GROUPS_ZLIB_MAGIC_1]);
    expect(Buffer.byteLength(JSON.stringify(groups)) / gz.byteLength).toBeGreaterThanOrEqual(12);

    for (const sh of [JSON.stringify(groups), g2, gz, Buffer.from(gz), gz.buffer.slice(0), Array.from(gz), Array.from(g2)]) {
      const dec = await decodeGroupsPayload(sh);
      expect(Object.keys(dec).sort()).toEqual(['12', '13', '13.1']);
      expect(dec['13'].n).toBe(60); expect(dec['13'].count).toBe(1578.25);
      expect(dec['12'].n).toBe(24.375); expect('count' in dec['12']).toBe(false);
      for (const k of Object.keys(groups)) expect(maxCoordErr(groups[k].sum, dec[k].sum)).toBe(0);
    }
    expect((await encodeGroupsBlob({})).byteLength).toBe(3);
    expect(decodeStrokesPayload(new Uint8Array([0x53, 0x32, 0xff, 0xff]))).toEqual([]);
    expect(await decodeGroupsPayload(new Uint8Array([0x47, 0x5a, 0xde, 0xad]))).toEqual({});

    const mean13 = makeStrokes(13, 18, 9);
    const bloatedTl: OrderTimelineRecord[] = Array.from({ length: 36 }, (_, i) => ({
      at: `2026-12-${String((i % 28) + 1).padStart(2, '0')}T12:00:00Z`, drawingCount: (i + 1) * 5,
      dominantOrder: '0-1-2-3-4-5-6-7-8-9-10-11-12', dominantShare: 80,
      topOrders: [{ key: '0-1-2-3-4-5-6-7-8-9-10-11-12', count: 50, share: 80 }], strokes: mean13,
    }));
    const slimTl = slimOrderTimelineForStorage(bloatedTl);
    expect(Buffer.byteLength(JSON.stringify(bloatedTl)) / Buffer.byteLength(JSON.stringify(slimTl))).toBeGreaterThanOrEqual(14);
    expect(slimTl[0]).toEqual({ at: '2026-12-01', drawingCount: 5, dominantOrder: '0-1-2-3-4-5-6-7-8-9-10-11-12', dominantShare: 80 });

    const liveTl: OrderTimelineRecord[] = [];
    advanceOrderState({}, liveTl, { domStrokeCount: 3, orderKey: '0-1-2', contributed: true, region: 'tw', nowIso: '2026-12-25T14:00:00Z', pull: 0.2, drawingCount: 1 });
    expect(liveTl[0]).toEqual({ at: '2026-12-25', drawingCount: 1, dominantOrder: '0-1-2', dominantShare: 100 });
  });

  it('serves all Worker endpoints under D1_BINARY_WRITES=1 with Cloudflare RPC number[] BLOBs + mixed legacy rows + self-heal + fontCron', async () => {
    resetWorkerCachesForTest();
    const db = createD1(':memory:', { rpc: true });
    const env: WorkerEnv = { DB: db, D1_BINARY_WRITES: '1' };

    const idxs = (db.sqlite.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all() as Array<{ name: string }>).map((r) => r.name);
    expect(idxs).not.toContain('idx_wall_credits_count');
    expect(idxs).toContain('idx_wall_credits_rank');

    const s3 = makeStrokes(3, 18, 1), s4 = makeStrokes(4, 18, 2);
    const insLeg = db.sqlite.prepare(`INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at) VALUES (?, ?, ?, 'Leg', 'U+611B', '愛', ?, ?, '0-1-2', ?)`);
    insLeg.run('leg_1', 'anon_leg1', 'sl1', 'tw', JSON.stringify(s3), '2026-12-20T00:00:00Z');
    insLeg.run('leg_2', 'anon_leg2', 'sl2', 'jp', JSON.stringify(s4), '2026-12-20T00:01:00Z');
    insLeg.run('leg_mig', 'migrated', null, 'cn', '[]', '2026-12-20T00:02:00Z');

    for (let i = 0; i < 3; i++) {
      const r = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glyphId: 'U+611B', strokes: makeStrokes(3, 18, i + 3), region: i === 0 ? 'cn' : 'kr', anonId: `bin_u${i}`, sessionId: `bs_${i}` }),
      }), env);
      expect(r.status).toBe(201);
    }
    const pinnedBatch = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ glyphId: 'U+611B', strokes: s4 }, { glyphId: 'U+6F22', strokes: s3 }, { glyphId: 'U+5B57', strokes: s3 }, { glyphId: 'U+5708', strokes: s3 }, { glyphId: 'U+5171', strokes: s3 }, { glyphId: 'U+66F8', strokes: s3 }],
        region: 'jp', anonId: 'batch_u1', sessionId: 'bs_batch', displayName: 'Sora',
      }),
    }), env);
    expect(pinnedBatch.status).toBe(201);

    const gRow = db.sqlite.prepare(`SELECT typeof(groups_json) AS gt, atlas_json, order_timeline_json FROM glyphs WHERE glyph_id = 'U+611B'`).get() as { gt: string; atlas_json: string; order_timeline_json: string };
    expect(gRow.gt).toBe('blob');
    expect(gRow.atlas_json).toBe(JSON.stringify({ v: ALGO_VERSION }));
    expect(gRow.order_timeline_json).not.toContain('"strokes"');
    expect(db.sqlite.prepare(`SELECT typeof(strokes_json) AS st, stroke_count FROM drawings WHERE owner_id = 'anon_bin_u0' LIMIT 1`).get()).toEqual({ st: 'blob', stroke_count: 3 });

    // Trigger stale algoVersion self-heal on mixed legacy JSON + binary BLOB rows
    db.sqlite.prepare(`UPDATE glyphs SET atlas_json = '{"v":2}' WHERE glyph_id = 'U+611B'`).run();
    resetWorkerCachesForTest();
    const detail = ((await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B'), env)).json()) as { glyph: { strokeCountBreakdown: Array<{ strokeCount: number; count: number }>; regionalShowdown?: { totalDrawings: number } } }).glyph;
    expect(detail.strokeCountBreakdown.map((b) => [b.strokeCount, b.count])).toEqual([[3, 4], [4, 2]]);
    expect(detail.regionalShowdown?.totalDrawings).toBe(6);
    expect(db.sqlite.prepare(`SELECT typeof(groups_json) AS gt, atlas_json FROM glyphs WHERE glyph_id = 'U+611B'`).get()).toEqual({ gt: 'blob', atlas_json: JSON.stringify({ v: ALGO_VERSION }) });

    const so4 = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/stroke-order?strokes=4'), env)).json()) as { totalDrawings: number; meanStrokes: Stroke[] };
    expect(so4.totalDrawings).toBe(2); expect(so4.meanStrokes.length).toBe(4);
    const gallery = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B/drawings'), env)).json()) as { drawings: Array<{ strokes: Stroke[] }> };
    expect(gallery.drawings.length).toBe(6); expect(gallery.drawings.every((d) => d.strokes.length >= 3)).toBe(true);
    const hist = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/history'), env)).json()) as { runs: Array<{ items: Array<{ strokes?: Stroke[] }> }> };
    expect(hist.runs.length).toBeGreaterThanOrEqual(4);
    const runs = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/contributors/anon_batch_u1/runs'), env)).json()) as { runs: Array<{ items: Array<{ strokes?: Stroke[] }> }> };
    expect(runs.runs[0].items.length).toBe(6);

    const boot = await queryBootstrapPayload(db);
    for (const id of ['U+611B', 'U+6F22', 'U+5B57', 'U+5708', 'U+5171', 'U+66F8']) {
      expect(boot.atlas[id]?.s?.length).toBeGreaterThan(0);
      expect(boot.atlas[id]?.o?.length).toBe(boot.atlas[id]?.s?.length);
      expect(typeof boot.atlas[id]?.sh).toBe('number');
    }

    const r2Store = new Map<string, Uint8Array>();
    const r2: R2Bucket = {
      async head(k) { const v = r2Store.get(k); return v ? { key: k, size: v.byteLength, etag: 'e', httpEtag: '"e"', uploaded: new Date() } : null; },
      async get(k) { const v = r2Store.get(k); return v ? ({ key: k, size: v.byteLength, etag: 'e', httpEtag: '"e"', uploaded: new Date(), body: new ReadableStream({ start(c) { c.enqueue(v); c.close(); } }), async arrayBuffer() { return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength); }, async text() { return new TextDecoder().decode(v); }, async json() { return JSON.parse(new TextDecoder().decode(v)); } } as never) : null; },
      async put(k, v) { const b = typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof Uint8Array ? v : new Uint8Array(); r2Store.set(k, b); return { key: k, size: b.byteLength, etag: 'e', httpEtag: '"e"', uploaded: new Date() }; },
      async createMultipartUpload(k) {
        const parts: Uint8Array[] = [];
        return { key: k, uploadId: 'u', async uploadPart(n, v) { parts[n - 1] = new Uint8Array(v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer)); return { partNumber: n, etag: `p${n}` }; }, async complete() { const tot = parts.reduce((s, p) => s + p.byteLength, 0); const all = new Uint8Array(tot); let o = 0; for (const p of parts) { all.set(p, o); o += p.byteLength; } r2Store.set(k, all); return { key: k, size: tot, etag: 'e', httpEtag: '"e"', uploaded: new Date() }; }, async abort() {} };
      },
    };
    expect((await buildFontsToR2({ DB: db, FONT_BUCKET: r2 }, { force: true })).manifest.glyphCount).toBe(6);

    const plan = db.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id = ? AND owner_id != 'migrated' AND COALESCE(stroke_count, CASE WHEN typeof(strokes_json) = 'text' AND json_valid(strokes_json) AND json_type(strokes_json) = 'array' THEN json_array_length(strokes_json) ELSE 0 END) = ? ORDER BY created_at DESC LIMIT 200`).all('U+611B', 3) as Array<{ detail?: string }>;
    expect(plan.map((p) => p.detail || '').join(' ')).toContain('idx_drawings_glyph');
    const galPlan = db.sqlite.prepare(`EXPLAIN QUERY PLAN SELECT rowid, id, region, strokes_json, matched_order, created_at FROM drawings WHERE glyph_id = ?1 AND (stroke_count > 0 OR (stroke_count IS NULL AND strokes_json != '[]' AND length(strokes_json) > 3)) ORDER BY created_at DESC, rowid ASC LIMIT ?2`).all('U+611B', 25) as Array<{ detail?: string }>;
    expect(galPlan.map((p) => p.detail || '').join(' ')).toContain('idx_drawings_glyph');
  });

  it('backfill-d1-compress.mjs dry-run leaves DB untouched, --apply compresses idempotently, and Worker reads backfilled rows seamlessly', async () => {
    const tmpDb = path.join(os.tmpdir(), `sinosphere-bf-${process.pid}-${Date.now()}.sqlite`);
    try {
      const db = createD1(tmpDb, { rpc: true, init: true });
      resetWorkerCachesForTest();
      for (let i = 0; i < 4; i++) {
        await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ glyphId: 'U+611B', strokes: makeStrokes(10, 24, i + 1), region: 'tw', anonId: `bf_u${i}`, sessionId: `bf_s${i}` }),
        }), { DB: db }); // Phase 1: D1_BINARY_WRITES unset -> writes legacy JSON
      }
      db.sqlite.prepare(`UPDATE drawings SET stroke_count = NULL WHERE glyph_id = 'U+611B'`).run();
      const bigTl = [{ at: '2026-12-25T10:00:00Z', drawingCount: 4, dominantOrder: '0-1-2-3-4-5-6-7-8-9', dominantShare: 100, strokes: makeStrokes(10, 20, 9), topOrders: [{ key: '0-1-2-3-4-5-6-7-8-9', count: 4, share: 100 }] }];
      db.sqlite.prepare(`UPDATE glyphs SET order_timeline_json = ? WHERE glyph_id = 'U+611B'`).run(JSON.stringify(bigTl));
      db.sqlite.close();

      const dry = await runBackfill({ phase: 'all', apply: false, sqlitePath: tmpDb, pauseMs: 0, silent: true });
      expect(dry.glyphs.updated).toBe(1); expect(dry.drawings.updated).toBe(4);
      expect(dry.glyphs.bytesBefore / dry.glyphs.bytesAfter).toBeGreaterThan(5);
      expect(dry.drawings.bytesBefore / dry.drawings.bytesAfter).toBeGreaterThan(4);

      const applied = await runBackfill({ phase: 'all', apply: true, sqlitePath: tmpDb, pauseMs: 0, silent: true });
      expect(applied.glyphs.updated).toBe(1); expect(applied.drawings.updated).toBe(4);

      const second = await runBackfill({ phase: 'all', apply: true, sqlitePath: tmpDb, pauseMs: 0, silent: true });
      expect(second.glyphs.updated).toBe(0); expect(second.drawings.updated).toBe(0);

      const reopen = createD1(tmpDb, { rpc: true, init: false });
      resetWorkerCachesForTest();
      const g = ((await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B611B'), { DB: reopen })).json()) as { glyph: { drawingCount: number; strokeCount: number; strokeCountBreakdown: Array<{ strokeCount: number; count: number }> } }).glyph;
      expect(g.drawingCount).toBe(4); expect(g.strokeCount).toBe(10);
      expect(g.strokeCountBreakdown.map((b) => [b.strokeCount, b.count])).toEqual([[10, 4]]);
      reopen.sqlite.close();
    } finally { fs.rmSync(tmpDb, { force: true }); }
  });
});
