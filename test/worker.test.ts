import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { CORE_CATALOG_COUNT, EXT_CATALOG_COUNT, TOTAL_CATALOG_COUNT, isLegacyCompatGlyphId } from '$lib/constants';
import { ALGO_VERSION } from '$lib/domain/averaging';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { queryBootstrapPayload, queryStatsSummary } from '$lib/server/api/storeQueries';
import { paginateDrawingsIntoRuns } from '$lib/server/api/storeFeeds';
import type { D1Database, D1DrawingRow, D1PreparedStatement, R2Bucket, R2ObjectBody, WorkerEnv } from '$lib/server/api/d1Types';
import { GET as extFontV2Get } from '../src/routes/api/ext-font/v2/[file]/+server';
import { GET as metaV1Get } from '../src/routes/api/meta/v1/[file]/+server';
import type { Point, Stroke } from '$lib/types';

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
      for (const s of stmts) {
        const sql = (s as D1PreparedStatement & { _sql: string })._sql;
        out.push(/^\s*SELECT\b/i.test(sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
  return db;
}

const SHAN: Stroke[] = [[[500, 180], [500, 780]], [[220, 420], [220, 780], [780, 780]], [[780, 400], [780, 820]]];
const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));

describe('Native TypeScript D1 API router & feeds', () => {
  it('handles full drawing lifecycle, idempotent session dedupe, identity, rank, nickname, history, and font-pack', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db, CANONICAL_ORIGIN: 'https://sinosphere-sans.com', ADMIN_IMPORT_TOKEN: 'secret-token-123' };

    // Health + HEAD support on direct D1 endpoints + backend header proof
    const health = await handleApiRequest(new Request('https://sinosphere-sans.com/api/health'), env);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-sinosphere-backend')).toBe('sveltekit-d1');
    expect((await health.json() as { ok: boolean }).ok).toBe(true);

    const headBoot = await handleApiRequest(new Request('https://sinosphere-sans.com/api/bootstrap', { method: 'HEAD' }), env);
    expect(headBoot.status).toBe(200);
    expect(headBoot.headers.get('x-sinosphere-backend')).toBe('sveltekit-d1');
    expect(await headBoot.text()).toBe('');

    const headMetrics = await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics', { method: 'HEAD' }), env);
    expect(headMetrics.status).toBe(200);
    expect(headMetrics.headers.get('x-sinosphere-backend')).toBe('sveltekit-d1');
    expect(await headMetrics.text()).toBe('');

    // Identity cookie issuance
    const idRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/identity?anonId=user_alpha1'), env);
    expect(idRes.status).toBe(200);
    expect(idRes.headers.get('set-cookie')).toContain('ss_uid=user_alpha1');

    // Submit 2 drawings from CN & JP (different stroke orders -> regional showdown)
    const d1 = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SHAN, region: 'cn', anonId: 'user_alpha1', sessionId: 'sess_1' }),
    }), env);
    expect(d1.status).toBe(201);
    const b1 = await d1.json() as { ok: boolean; glyph: { drawingCount: number }; stats: { totalDrawings: number; uniqueDrawn: number } };
    expect(b1.ok).toBe(true);
    expect(b1.glyph.drawingCount).toBe(1);
    expect(b1.stats.uniqueDrawn).toBe(1);

    // Duplicate retry with same (owner, session, glyph) deduplicates cleanly
    const dup = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: SHAN, region: 'cn', anonId: 'user_alpha1', sessionId: 'sess_1' }),
    }), env);
    expect(dup.status).toBe(200);
    expect((await dup.json() as { deduplicated?: boolean }).deduplicated).toBe(true);

    // Second user from JP
    const d2 = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+5C71', strokes: jitter([SHAN[1], SHAN[0], SHAN[2]], 5, -4), region: 'jp', anonId: 'user_beta22', sessionId: 'sess_2', displayName: 'Yuki' }),
    }), env);
    expect(d2.status).toBe(201);

    // Bootstrap, Atlas, Font Pack, Glyph Detail with regionalShowdown
    resetWorkerCachesForTest();
    const boot = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/bootstrap'), env)).json() as { ok: boolean; stats: { totalDrawings: number; totalContributors: number }; counts: Record<string, number> };
    expect(boot.stats.totalDrawings).toBe(2);
    expect(boot.stats.totalContributors).toBe(2);
    expect(boot.counts['U+5C71']).toBe(2);

    const atlas = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/atlas?ids=U%2B5C71'), env)).json() as { atlas: Record<string, { n: number }> };
    expect(atlas.atlas['U+5C71'].n).toBe(2);

    const fp = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/font-pack?download=1'), env)).json() as { count: number; glyphs: Array<{ id: string }> };
    expect(fp.count).toBe(1);
    expect(fp.glyphs[0].id).toBe('U+5C71');

    const glyphRes = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B5C71'), env)).json() as { glyph: { drawingCount: number; regionalShowdown?: { regionCount: number } } };
    expect(glyphRes.glyph.drawingCount).toBe(2);
    expect(glyphRes.glyph.regionalShowdown?.regionCount).toBe(2);

    // Contributors, Rank, Contributor Runs, Nickname Update, History
    const contrib = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/contributors'), env)).json() as { contributors: Array<{ id: string }>; totalContributors: number };
    expect(contrib.totalContributors).toBe(2);

    const rank = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/rank?ownerId=anon_user_beta22'), env)).json() as { ranked: boolean; rank: number };
    expect(rank.ranked).toBe(true);
    expect(rank.rank).toBeGreaterThanOrEqual(1);

    const runs = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/contributors/anon_user_beta22/runs'), env)).json() as { contributor: { displayName: string }; runs: unknown[] };
    expect(runs.contributor.displayName).toBe('Yuki');
    expect(runs.runs.length).toBe(1);

    const rename = await handleApiRequest(new Request('https://sinosphere-sans.com/api/contributor-name', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ anonId: 'user_alpha1', displayName: 'Mei' }),
    }), env);
    expect(rename.status).toBe(200);

    const hist = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/history'), env)).json() as { runs: unknown[] };
    expect(hist.runs.length).toBe(2);

    // Letters POST & GET + Metrics
    const letterPost = await handleApiRequest(new Request('https://sinosphere-sans.com/api/letters', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: '平安喜樂', to: 'Mina', from: 'Evan', paper: 'genko', ink: 'indigo', dir: 'v', seal: 'ai', anonId: 'user_alpha1' }),
    }), env);
    expect(letterPost.status).toBe(201);
    const lp = await letterPost.json() as { id: string; url: string };
    expect(lp.url).toBe(`https://sinosphere-sans.com/l/${lp.id}`);

    const letterGet = await (await handleApiRequest(new Request(`https://sinosphere-sans.com/api/letters/${lp.id}`), env)).json() as { letter: { text: string; views: number } };
    expect(letterGet.letter.text).toBe('平安喜樂');
    expect(letterGet.letter.views).toBe(1);

    // Arrival metric & Admin import auth check
    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics/event', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event: 'arrival', arrival: 'arrival_char', referrer: 'https://x.com/evan123liu', returning: false }),
    }), env)).status).toBe(200);
    const metrics = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), env)).json() as { metrics: { fontDownloads: number; lettersCreated: number; arrivals: { char: number }; referrers: { x: number } } };
    expect(metrics.metrics.fontDownloads).toBe(1);
    expect(metrics.metrics.lettersCreated).toBe(1);
    expect(metrics.metrics.arrivals.char).toBe(1);
    expect(metrics.metrics.referrers.x).toBe(1);

    expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/admin/import', { method: 'POST', body: '{}' }), env)).status).toBe(401);
    expect((await queryStatsSummary(db)).uniqueDrawn).toBe(1);
  });

  it('lazy-heals stale algo_version glyphs on GET /api/glyphs/:id and paginates runs at clean boundaries', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };
    const staleAtlas = JSON.stringify({ n: 2, s: SHAN, o: [0, 1, 2], sh: 100, vc: 1, v: 2, u: '2026-12-20T00:00:00Z' });
    db.sqlite.prepare(`INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key, mean_strokes_json, groups_json, consensus_order_json, dominant_share, order_variants_json, order_timeline_json, atlas_json, version, updated_at)
      VALUES ('U+5C71', '山', 2, 3, '3', ?, '{}', '[0,1,2]', 100, '{}', '[]', ?, 1, '2026-12-20T00:00:00Z')`).run(JSON.stringify(SHAN), staleAtlas);
    db.sqlite.prepare(`INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at) VALUES (?, ?, ?, 'A', 'U+5C71', '山', 'cn', ?, '0-1-2', ?)`).run('d1', 'anon_u1', 's1', JSON.stringify(SHAN), '2026-12-20T00:00:00Z');
    db.sqlite.prepare(`INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at) VALUES (?, ?, ?, 'B', 'U+5C71', '山', 'tw', ?, '0-1-2', ?)`).run('d2', 'anon_u2', 's2', JSON.stringify(jitter(SHAN, 4, -3)), '2026-12-20T00:01:00Z');

    const res = await handleApiRequest(new Request('https://sinosphere-sans.com/api/glyphs/U%2B5C71'), env);
    expect(res.status).toBe(200);
    const healedRow = db.sqlite.prepare('SELECT atlas_json, version FROM glyphs WHERE glyph_id = ?').get('U+5C71') as { atlas_json: string; version: number };
    expect(JSON.parse(healedRow.atlas_json).v).toBe(ALGO_VERSION);
    expect(healedRow.version).toBe(2);

    const rows: D1DrawingRow[] = Array.from({ length: 6 }, (_, i) => ({
      rowid: i + 1, id: `r_${i}`, owner_id: `anon_u${Math.floor(i / 2)}`, session_id: `sess_${Math.floor(i / 2)}`,
      glyph_id: 'U+5C71', char: '山', region: 'tw', strokes_json: JSON.stringify(SHAN), created_at: `2026-12-25T00:0${5 - i}:00Z`,
    }));
    const page = paginateDrawingsIntoRuns(rows, { pageSize: 2, hasMoreRows: true });
    expect(page.runs.length).toBe(2);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBeTruthy();
  });

  it('excludes legacy U+F900..U+FAFF Compat rows from uniqueDrawn while keeping totalDrawings and coreDrawn + extDrawn split', async () => {
    expect(CORE_CATALOG_COUNT + EXT_CATALOG_COUNT).toBe(TOTAL_CATALOG_COUNT);
    expect(TOTAL_CATALOG_COUNT).toBeGreaterThan(134000);
    expect(isLegacyCompatGlyphId('U+F900')).toBe(true);
    expect(isLegacyCompatGlyphId('U+FAFF')).toBe(true);
    expect(isLegacyCompatGlyphId('U+FA11')).toBe(false); // Non-decomposing unified ideograph 﨑
    expect(isLegacyCompatGlyphId('U+FA1F')).toBe(false);
    expect(isLegacyCompatGlyphId('U+F8FF')).toBe(false);
    expect(isLegacyCompatGlyphId('U+FB00')).toBe(false);
    expect(isLegacyCompatGlyphId('U+2F825')).toBe(false);

    resetWorkerCachesForTest();
    const db = createMockD1();
    const env: WorkerEnv = { DB: db };

    const batchRes = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: [{ glyphId: 'U+5C71', strokes: SHAN }, { glyphId: 'U+20000', strokes: SHAN }, { glyphId: 'U+F905', strokes: SHAN }],
        region: 'tw', anonId: 'compat_u1', sessionId: 'compat_s1',
      }),
    }), env);
    expect(batchRes.status).toBe(201);
    const b = (await batchRes.json()) as { stats: { totalDrawings: number; uniqueDrawn: number; coreDrawn: number; extDrawn: number } };
    expect(b.stats).toMatchObject({ totalDrawings: 3, coreDrawn: 1, extDrawn: 1, uniqueDrawn: 2 });

    const singleCompat = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+F92D', strokes: SHAN, region: 'jp', anonId: 'compat_u2', sessionId: 'compat_s2' }),
    }), env);
    expect(singleCompat.status).toBe(201);
    const s = (await singleCompat.json()) as { stats: { totalDrawings: number; uniqueDrawn: number; coreDrawn: number; extDrawn: number } };
    expect(s.stats).toMatchObject({ totalDrawings: 4, coreDrawn: 1, extDrawn: 1, uniqueDrawn: 2 });

    expect(await queryStatsSummary(db)).toMatchObject({ totalDrawings: 4, coreDrawn: 1, extDrawn: 1, uniqueDrawn: 2 });
    const boot = await queryBootstrapPayload(db);
    expect(boot.stats).toMatchObject({ totalDrawings: 4, coreDrawn: 1, extDrawn: 1, uniqueDrawn: 2 });
    expect(boot.counts['U+F905']).toBe(1);

    // Accept drawings cleanly for Unicode 18.0 unified compat (U+FA11), Ext J (U+323B0), Tangut, Khitan, Nushu, Jurchen, Small Seal; reject U+18CFF
    const u18Ids = ['U+FA11', 'U+323B0', 'U+17000', 'U+18B00', 'U+1B170', 'U+18E00', 'U+3D000'];
    const u18Batch = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings/batch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: u18Ids.map((glyphId) => ({ glyphId, strokes: SHAN })),
        region: 'tw', anonId: 'u18_user', sessionId: 'u18_sess',
      }),
    }), env);
    expect(u18Batch.status).toBe(201);
    const u18Data = (await u18Batch.json()) as { savedCount: number; stats: { uniqueDrawn: number; extDrawn: number } };
    expect(u18Data.savedCount).toBe(u18Ids.length);
    expect(u18Data.stats.extDrawn).toBe(1 + u18Ids.length);
    expect(u18Data.stats.uniqueDrawn).toBe(2 + u18Ids.length);

    const blankKhitan = await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ glyphId: 'U+18CFF', strokes: SHAN, region: 'other', anonId: 'u18_user', sessionId: 'u18_bad' }),
    }), env);
    expect(blankKhitan.status).toBe(400);

    // Verify /api/ext-font/v2/[file] & /api/meta/v1/[file] immutable Edge headers + graceful 404/{} fallbacks
    const r2Store = new Map<string, Uint8Array>([
      ['ext-font/v2/3d000.woff2', new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00, 0x01])],
      ['ext-font/v2/OFL.txt', new TextEncoder().encode('SIL OPEN FONT LICENSE 1.1')],
      ['meta/v1/3d000.json', new TextEncoder().encode('{"U+3D000":{"script":"Small Seal","modernHanzi":"一"}}')],
      ['meta/v1/hanzi-to-seal.json', new TextEncoder().encode('{"U+4E00":"U+3D000"}')],
    ]);
    const mockR2: R2Bucket = {
      async head(k) { const v = r2Store.get(k); return v ? { key: k, size: v.byteLength, etag: 'e1', httpEtag: '"e1"', uploaded: new Date() } : null; },
      async get(k) {
        const v = r2Store.get(k);
        if (!v) return null;
        return {
          key: k, size: v.byteLength, etag: 'e1', httpEtag: '"e1"', uploaded: new Date(),
          body: new ReadableStream(),
          async arrayBuffer() { return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength); },
          async text() { return new TextDecoder().decode(v); },
          async json<T>() { return JSON.parse(new TextDecoder().decode(v)) as T; },
        } as R2ObjectBody;
      },
      async put() { throw new Error('unused'); },
      async createMultipartUpload() { throw new Error('unused'); },
    };
    const mkEvt = (path: string, file: string, bucket: R2Bucket | null) =>
      ({ request: new Request(`https://sinosphere-sans.com${path}`), params: { file }, locals: { bucket } as App.Locals, platform: bucket ? { env: { FONT_BUCKET: bucket } } : undefined }) as never;

    const v2Hit = await extFontV2Get(mkEvt('/api/ext-font/v2/3d000.woff2', '3d000.woff2', mockR2));
    expect(v2Hit.status).toBe(200);
    expect(v2Hit.headers.get('content-type')).toBe('font/woff2');
    expect(v2Hit.headers.get('cache-control')).toContain('immutable');
    expect((await extFontV2Get(mkEvt('/api/ext-font/v2/bad.exe', 'bad.exe', mockR2))).status).toBe(404);
    expect((await extFontV2Get(mkEvt('/api/ext-font/v2/99900.woff2', '99900.woff2', mockR2))).status).toBe(404);

    const metaHit = await metaV1Get(mkEvt('/api/meta/v1/3d000.json', '3d000.json', mockR2));
    expect(metaHit.status).toBe(200);
    expect(metaHit.headers.get('cache-control')).toContain('immutable');
    expect((await metaHit.json() as Record<string, { modernHanzi?: string }>)['U+3D000']?.modernHanzi).toBe('一');

    const h2sHit = await metaV1Get(mkEvt('/api/meta/v1/hanzi-to-seal.json', 'hanzi-to-seal.json', mockR2));
    expect((await h2sHit.json() as Record<string, string>)['U+4E00']).toBe('U+3D000');

    // Missing R2 meta chunk gracefully returns {} (no-store); invalid path returns 404 {}
    const metaMissing = await metaV1Get(mkEvt('/api/meta/v1/99900.json', '99900.json', mockR2));
    expect(await metaMissing.json()).toEqual({});
    expect(metaMissing.headers.get('cache-control')).toBe('no-store');
    const metaBad = await metaV1Get(mkEvt('/api/meta/v1/../secret.json', '../secret.json', mockR2));
    expect(metaBad.status).toBe(404);
    expect(await metaBad.json()).toEqual({});
  });
});
