import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { BOOTSTRAP_R2_KEY } from '$lib/server/api/routerCache';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { queryAtlasBatch, queryBootstrapPayload, queryFontPack } from '$lib/server/api/storeQueries';
import { fetchAtlasBatch, fetchContributorsPage, fetchHistoryPage } from '$lib/server/upstream';
import { GET as catalogPageGet } from '../src/routes/api/catalog-page/+server';
import type { AnalyticsEngineDataPoint, D1Database, D1PreparedStatement, ExecutionCtx, R2Bucket, R2ObjectBody, WorkerEnv } from '$lib/server/api/d1Types';
import type { Point, Stroke } from '$lib/types';

function createInstrumentedD1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql', '0006_daily_metrics.sql']) {
    sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const executedSql: Array<{ sql: string; viaSession: boolean }> = [];
  let failReads = false, failWrites = false, failNextBatchCount = 0, sessionCalls = 0;

  const makeHandle = (viaSession: boolean): D1Database => {
    const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
      bind: (...args: unknown[]) => makeStmt(sql, args),
      first: async <T>() => {
        executedSql.push({ sql, viaSession });
        if (failReads && /^\s*SELECT\b/i.test(sql)) throw new Error('D1_ERROR: D1 DB is overloaded. (7429)');
        const r = sqlite.prepare(sql).get(...(params as never[]));
        return (r === undefined ? null : r) as T | null;
      },
      all: async <T>() => {
        executedSql.push({ sql, viaSession });
        if (failReads && /^\s*SELECT\b/i.test(sql)) throw new Error('D1_ERROR: D1 DB is overloaded. (7429)');
        return { results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true };
      },
      run: async () => {
        executedSql.push({ sql, viaSession });
        if (failWrites && !/^\s*SELECT\b/i.test(sql)) throw new Error('D1_ERROR: D1 DB is overloaded. (7429)');
        return { success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } };
      },
      _sql: sql,
    });
    return {
      prepare: (sql: string) => makeStmt(sql),
      async batch<T>(stmts: D1PreparedStatement[]) {
        if (failNextBatchCount-- > 0) throw new Error('D1_ERROR: D1 DB is overloaded. Too many resources consumed within a 10 second window.');
        const out = [];
        for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
        return out as never;
      },
      withSession(c?: string) { if (c === 'first-unconstrained') sessionCalls += 1; return makeHandle(true); },
    };
  };
  return Object.assign(makeHandle(false), {
    sqlite, executedSql,
    getSessionCalls: () => sessionCalls,
    setFailReads(v: boolean) { failReads = v; },
    setFailWrites(v: boolean) { failWrites = v; },
    setFailNextBatches(n: number) { failNextBatchCount = n; },
    clearLog() { executedSql.length = 0; },
  });
}

function createMockR2(): R2Bucket & { store: Map<string, { body: string; uploaded: Date }>; putCalls: number } {
  const store = new Map<string, { body: string; uploaded: Date }>();
  let putCalls = 0;
  return {
    store, get putCalls() { return putCalls; },
    async head(k) { const h = store.get(k); return h ? { key: k, size: h.body.length, etag: 'e1', httpEtag: '"e1"', uploaded: h.uploaded } : null; },
    async get(k) {
      const h = store.get(k);
      if (!h) return null;
      return {
        key: k, size: h.body.length, etag: 'e1', httpEtag: '"e1"', uploaded: h.uploaded, body: new ReadableStream(),
        async arrayBuffer() { return new TextEncoder().encode(h.body).buffer; },
        async text() { return h.body; },
        async json<T>() { return JSON.parse(h.body) as T; },
      } as R2ObjectBody;
    },
    async put(k, v) { putCalls++; const body = typeof v === 'string' ? v : ''; store.set(k, { body, uploaded: new Date() }); return { key: k, size: body.length, etag: 'e1', httpEtag: '"e1"', uploaded: new Date() }; },
    async createMultipartUpload() { throw new Error('unused'); },
  };
}

const SHAN: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
const shift = (s: Stroke[], dx: number): Stroke[] => s.map((st) => st.map(([x, y]): Point => [x + dx, y]));
const ROUND_GLYPHS = ['U+5C71', 'U+6C34', 'U+706B', 'U+6728', 'U+91D1', 'U+571F', 'U+65E5', 'U+6708', 'U+4EBA', 'U+5FC3'];
const makeCtx = () => { const bg: Promise<unknown>[] = []; return { ctx: { waitUntil(p: Promise<unknown>) { bg.push(p); } } as ExecutionCtx, flush: () => Promise.all(bg) }; };

describe('P0 D1 overload shield, R2 bootstrap snapshot, batch drawing writes & catalog-page cache safety', () => {
  it('reads mean_strokes_json (col 6) via readDb session and saves 10-char rounds atomically with retry & zero stats full-scan', async () => {
    resetWorkerCachesForTest();
    const db = createInstrumentedD1();
    const env: WorkerEnv = { DB: db };
    const { ctx, flush } = makeCtx();

    db.setFailNextBatches(1); // transient 7429 -> must retry and succeed!
    const payload = { items: ROUND_GLYPHS.map((glyphId, i) => ({ glyphId, strokes: shift(SHAN, i * 2) })), region: 'kr', anonId: 'player_10', sessionId: 'sess_10', displayName: 'Minji' };
    const res = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }), env, ctx);
    expect(res.status).toBe(201);
    await flush();
    const body = (await res.json()) as { ok: boolean; savedCount: number; results: Array<{ ok: boolean }> };
    expect(body.ok && body.savedCount === 10 && body.results.every((r) => r.ok)).toBe(true);
    expect(db.executedSql.some((q) => q.sql.includes('GROUP BY region') || q.sql.includes('SUM(drawing_count)'))).toBe(false);
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_player_10') as { drawing_count: number }).drawing_count).toBe(10);

    // Idempotent duplicate batch retry does not double counts
    const dupRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }), env, ctx);
    expect(dupRes.status).toBe(200);
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_player_10') as { drawing_count: number }).drawing_count).toBe(10);

    // Verify col-6 mean_strokes_json & readDb session on atlas, font-pack, and bootstrap top-72
    db.clearLog();
    const atlas = await queryAtlasBatch(db, ['U+5C71', 'U+6C34']);
    expect(atlas.atlas['U+5C71']?.s?.length).toBe(3);
    expect(db.executedSql.every((q) => q.viaSession) && db.executedSql.every((q) => !q.sql.includes('atlas_json'))).toBe(true);

    db.clearLog();
    expect((await queryFontPack(db)).count).toBe(10);
    expect(db.executedSql.every((q) => q.viaSession && !q.sql.includes('atlas_json'))).toBe(true);

    db.clearLog();
    await queryBootstrapPayload(db);
    const top72 = db.executedSql.find((q) => q.sql.includes('LIMIT 72'));
    expect(top72?.sql).toContain('mean_strokes_json');
    expect(top72?.sql).not.toContain('atlas_json');
    expect(db.getSessionCalls()).toBeGreaterThanOrEqual(3);
  });

  it('serves global R2 bootstrap snapshot with zero D1 reads, protects /api/catalog-page from caching grey ghosts, and prevents 500s under D1 7429', async () => {
    resetWorkerCachesForTest();
    const db = createInstrumentedD1();
    const bucket = createMockR2();
    const aePoints: AnalyticsEngineDataPoint[] = [];
    const env: WorkerEnv = { DB: db, FONT_BUCKET: bucket, AE: { writeDataPoint: (p) => { if (p) aePoints.push(p); } } };
    const { ctx, flush } = makeCtx();

    // Seed U+5149 (光) + Tier-3 Ext-B U+20000
    const extRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ glyphId: 'U+5149', strokes: SHAN }, { glyphId: 'U+20000', strokes: shift(SHAN, 5) }], region: 'tw', anonId: 'r2_u1', sessionId: 'r2_s1' }),
    }), env, ctx);
    expect(extRes.status).toBe(201);
    await flush();
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B20000'), env, ctx)).status).toBe(200);

    // 1. Cold bootstrap writes R2 snapshot; cold isolate reads R2 with ZERO D1 calls even if D1 fails
    resetWorkerCachesForTest();
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/bootstrap'), env, ctx)).status).toBe(200);
    await flush();
    expect(bucket.putCalls).toBe(1);

    resetWorkerCachesForTest();
    db.clearLog();
    db.setFailReads(true);
    const r2Boot = await handleApiRequest(new Request('https://sinosphere-sans.com/api/bootstrap'), env, ctx);
    expect(r2Boot.status).toBe(200);
    expect(((await r2Boot.json()) as { stats: { totalDrawings: number } }).stats.totalDrawings).toBe(2);
    expect(db.executedSql.length).toBe(0);

    // 2. Stale R2 snapshot (>60s) still serves 200 when D1 is overloaded
    resetWorkerCachesForTest();
    const snap = JSON.parse(bucket.store.get(BOOTSTRAP_R2_KEY)!.body) as { generatedAt: number; data: { atlas: Record<string, unknown> } };
    snap.generatedAt = Date.now() - 120_000;
    delete snap.data.atlas['U+5149']; // force fetchAtlasBatch path for catalog-page
    bucket.store.set(BOOTSTRAP_R2_KEY, { body: JSON.stringify(snap), uploaded: new Date(snap.generatedAt) });

    // 3. Degraded /api/catalog-page returns incomplete=true with Cache-Control: no-store (NEVER poisons cache!)
    const locals = { lang: 'en' as const, upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com', isProductionHost: true, db, bucket, ctx };
    const degraded = await catalogPageGet({ url: new URL('https://sinosphere-sans.com/api/catalog-page?group=all&q=%E5%85%89&offset=0&limit=10'), locals } as never);
    expect(degraded.headers.get('cache-control')).toBe('no-store');
    expect(((await degraded.json()) as { incomplete: boolean }).incomplete).toBe(true);

    // Recover D1 -> next call returns strokes and populates cache; subsequent D1 failure recovers from isolate cache
    db.setFailReads(false);
    const okPage = await catalogPageGet({ url: new URL('https://sinosphere-sans.com/api/catalog-page?group=all&q=%E5%85%89&offset=0&limit=10'), locals: { ...locals, bootstrapPromise: undefined } } as never);
    expect(okPage.headers.get('cache-control')).toContain('public');
    expect(((await okPage.json()) as { incomplete: boolean; atlas: Record<string, { s?: unknown[] }> }).atlas['U+5149']?.s?.length).toBe(3);

    db.setFailReads(true);
    db.setFailWrites(true);
    expect((await fetchAtlasBatch('https://sinosphere-sans.com', ['U+5149'], db, ctx))['U+5149']?.s?.length).toBe(3);

    // 4. POST /api/metrics/event writes to AE and returns 200 even when D1 rejects writes; SSR history/contributors never 500
    const ev = await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'arrival', arrival: 'arrival_home', referrer: 'https://x.com/evan', returning: false }),
    }), env, ctx);
    expect(ev.status).toBe(200);
    await flush();
    expect(aePoints.some((p) => p.indexes?.[0] === 'ev:arrival')).toBe(true);
    expect((await fetchHistoryPage('https://sinosphere-sans.com', null, db, ctx)).runs).toEqual([]);
    expect((await fetchContributorsPage('https://sinosphere-sans.com', null, db, ctx)).contributors).toEqual([]);
  });

  it('accepts Korean 2-stroke cursive ㅂ and scribbles via POST /api/drawings & /api/drawings/batch while preserving clean consensus ([R420])', async () => {
    resetWorkerCachesForTest();
    const db = createInstrumentedD1();
    const env: WorkerEnv = { DB: db };
    const { ctx, flush } = makeCtx();

    const BIEUP_4: Stroke[] = [
      [[260, 200], [260, 800]],
      [[740, 200], [740, 800]],
      [[260, 500], [740, 500]],
      [[260, 800], [740, 800]],
    ];
    const CURSIVE_BIEUP_2: Stroke[] = [
      [[260, 200], [260, 510], [265, 795]],
      [[275, 505], [715, 495], [735, 215], [740, 790], [275, 795]],
    ];
    const WILD_ZIGZAG: Stroke[] = [
      [[160, 160], [840, 210], [160, 310], [840, 370], [160, 480], [840, 550], [160, 670], [840, 760]],
    ];

    // Seed U+3142 (ㅂ) with 5 clean 4-stroke drawings and U+5C71 (山) with 4 clean 3-stroke drawings
    for (let i = 0; i < 5; i++) {
      const r = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glyphId: 'U+3142', strokes: shift(BIEUP_4, (i - 2) * 4), region: 'kr', anonId: `seed_kr_${i}`, sessionId: `s_b_${i}` }),
      }), env, ctx);
      expect(r.status).toBe(201);
    }
    for (let i = 0; i < 4; i++) {
      const r = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glyphId: 'U+5C71', strokes: shift(SHAN, (i - 1) * 4), region: 'tw', anonId: `seed_tw_${i}`, sessionId: `s_s_${i}` }),
      }), env, ctx);
      expect(r.status).toBe(201);
    }
    await flush();

    const bieupBefore = JSON.parse(
      (db.sqlite.prepare('SELECT mean_strokes_json FROM glyphs WHERE glyph_id = ?').get('U+3142') as { mean_strokes_json: string }).mean_strokes_json
    ) as Stroke[];
    const shanBefore = JSON.parse(
      (db.sqlite.prepare('SELECT mean_strokes_json FROM glyphs WHERE glyph_id = ?').get('U+5C71') as { mean_strokes_json: string }).mean_strokes_json
    ) as Stroke[];
    expect(bieupBefore.length).toBe(4);
    expect(shanBefore.length).toBe(3);

    // 1. Single POST /api/drawings with authentic Korean 2-stroke cursive ㅂ -> 201 accepted, persisted, mean untouched
    const singleRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+3142', strokes: CURSIVE_BIEUP_2, region: 'kr', anonId: 'seir_ari', sessionId: 'sess_cursive', displayName: 'Ari' }),
    }), env, ctx);
    expect(singleRes.status).toBe(201);
    await flush();
    const singleBody = (await singleRes.json()) as { ok: boolean; accepted: boolean; glyph: { drawingCount: number; strokeCount: number; meanStrokes: Stroke[] } };
    expect(singleBody.ok && singleBody.accepted).toBe(true);
    expect(singleBody.glyph.drawingCount).toBe(6);
    expect(singleBody.glyph.strokeCount).toBe(4);
    expect(singleBody.glyph.meanStrokes).toEqual(bieupBefore);
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_seir_ari') as { drawing_count: number }).drawing_count).toBe(1);
    expect((db.sqlite.prepare('SELECT COUNT(*) AS c FROM drawings WHERE owner_id = ?').get('anon_seir_ari') as { c: number }).c).toBe(1);

    // 2. 10-char round POST /api/drawings/batch including 2-stroke cursive ㅂ & wild zigzag scribble on established 山 -> all 10/10 saved!
    const batchItems = [
      { glyphId: 'U+3142', strokes: CURSIVE_BIEUP_2 },
      { glyphId: 'U+5C71', strokes: WILD_ZIGZAG },
      ...ROUND_GLYPHS.slice(2).map((glyphId, i) => ({ glyphId, strokes: shift(SHAN, i * 2) })),
    ];
    const batchRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: batchItems, region: 'kr', anonId: 'kr_round_10', sessionId: 'sess_kr_10', displayName: 'Jisoo' }),
    }), env, ctx);
    expect(batchRes.status).toBe(201);
    await flush();
    const batchBody = (await batchRes.json()) as { ok: boolean; savedCount: number; results: Array<{ ok: boolean }> };
    expect(batchBody.ok && batchBody.savedCount === 10 && batchBody.results.every((r) => r.ok)).toBe(true);
    expect((db.sqlite.prepare('SELECT drawing_count FROM wall_credits WHERE id = ?').get('anon_kr_round_10') as { drawing_count: number }).drawing_count).toBe(10);
    expect((db.sqlite.prepare('SELECT COUNT(*) AS c FROM drawings WHERE owner_id = ?').get('anon_kr_round_10') as { c: number }).c).toBe(10);

    const bieupAfter = JSON.parse(
      (db.sqlite.prepare('SELECT mean_strokes_json FROM glyphs WHERE glyph_id = ?').get('U+3142') as { mean_strokes_json: string }).mean_strokes_json
    ) as Stroke[];
    const shanAfter = JSON.parse(
      (db.sqlite.prepare('SELECT mean_strokes_json FROM glyphs WHERE glyph_id = ?').get('U+5C71') as { mean_strokes_json: string }).mean_strokes_json
    ) as Stroke[];
    expect(bieupAfter).toEqual(bieupBefore);
    expect(shanAfter).toEqual(shanBefore);

    // 3. High-stroke Ext-G glyphs: 54-stroke 𰻞 (Biáng, U+30EDE) via POST /api/drawings & 84-stroke 𱁬 (Taito, U+3106C) via POST /api/drawings/batch
    const makeDense = (n: number): Stroke[] => {
      const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
      const cw = 740 / cols, ch = 740 / rows;
      return Array.from({ length: n }, (_, i): Stroke => {
        const x = 130 + (i % cols) * cw + 4, y = 130 + Math.floor(i / cols) * ch + 4;
        return i % 2 === 0 ? [[x, y + ch * 0.4], [x + cw - 8, y + ch * 0.4]] : [[x + cw * 0.4, y], [x + cw * 0.4, y + ch - 8]];
      });
    };
    const biangRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+30EDE', strokes: makeDense(54), region: 'jp', anonId: 'biang_jp', sessionId: 'sess_biang' }),
    }), env, ctx);
    expect(biangRes.status).toBe(201);
    const biangBody = (await biangRes.json()) as { ok: boolean; glyph: { strokeCount: number; drawingCount: number } };
    expect(biangBody.ok && biangBody.glyph.strokeCount === 54 && biangBody.glyph.drawingCount === 1).toBe(true);

    const taitoBatch = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ glyphId: 'U+30EDE', strokes: makeDense(58) }, { glyphId: 'U+3106C', strokes: makeDense(84) }],
        region: 'jp', anonId: 'taito_jp', sessionId: 'sess_taito',
      }),
    }), env, ctx);
    expect(taitoBatch.status).toBe(201);
    await flush();
    const taitoBody = (await taitoBatch.json()) as { ok: boolean; savedCount: number; results: Array<{ ok: boolean }> };
    expect(taitoBody.ok && taitoBody.savedCount === 2 && taitoBody.results.every((r) => r.ok)).toBe(true);
  });
});
