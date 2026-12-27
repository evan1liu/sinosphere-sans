import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { compile } from 'svelte/compiler';
import ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { handleGlyphGet, queryGlyphDetailFromDb } from '$lib/server/api/routerDrawings';
import { isoCache, setIsoCacheEntry } from '$lib/server/api/routerCache';
import type { D1Database, D1PreparedStatement, ExecutionCtx, R2Bucket, WorkerEnv } from '$lib/server/api/d1Types';
import type { AtlasEntry, BootstrapPayload, GlyphDetail, GlyphMeta, RegionalReading, Stroke } from '$lib/types';
import { GET as glyphMetaGet } from '../src/routes/api/glyph-meta/+server';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SAMPLE_2_STROKES: Stroke[] = [
  [[200, 220], [800, 220]],
  [[500, 180], [500, 820]],
];
const SAMPLE_3_STROKES: Stroke[] = [
  [[200, 200], [800, 200]],
  [[200, 500], [800, 500]],
  [[200, 800], [800, 800]],
];

function createTrackedMockD1(): D1Database & {
  sqlite: DatabaseSync;
  sqlLog: string[];
  batchSizes: number[];
} {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of [
    '0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql',
    '0004_letters_and_metrics.sql', '0005_perf_indexes.sql',
    '0006_daily_metrics.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql',
  ]) {
    sqlite.exec(fs.readFileSync(path.join(ROOT, 'migrations', f), 'utf8'));
  }
  const sqlLog: string[] = [];
  const batchSizes: number[] = [];
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => {
      sqlLog.push(sql);
      const r = sqlite.prepare(sql).get(...(params as never[]));
      return (r === undefined ? null : r) as T | null;
    },
    all: async <T>() => {
      sqlLog.push(sql);
      return { results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true };
    },
    run: async () => {
      sqlLog.push(sql);
      return {
        success: true,
        meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 },
      };
    },
    _sql: sql,
  });
  return {
    sqlite,
    sqlLog,
    batchSizes,
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      batchSizes.push(stmts.length);
      const out = [];
      for (const s of stmts) {
        out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
}

interface DrawStudioCacheModule {
  getCachedGlyphDetail(id: string, now?: number): GlyphDetail | null;
  setCachedGlyphDetail(id: string, glyph: GlyphDetail, now?: number): void;
  getCachedGlyphMeta(id: string, wantsMeta?: boolean, now?: number): Record<string, unknown> | null;
  setCachedGlyphMeta(id: string, wantsMeta: boolean, meta: Record<string, unknown>, now?: number): void;
  invalidateGlyphModalCache(id: string): void;
  fetchGlyphDetailCached(
    id: string,
    opts?: { bypassCache?: boolean; fetchImpl?: typeof fetch; now?: number }
  ): Promise<GlyphDetail | null>;
  fetchGlyphMetaCached(
    id: string,
    opts?: { wantsMeta?: boolean; fetchImpl?: typeof fetch; now?: number }
  ): Promise<Record<string, unknown> | null>;
  resetGlyphModalCacheForTest(): void;
}

function loadDrawStudioCacheModule(): DrawStudioCacheModule {
  const src = read('src/lib/components/DrawStudioModal.svelte');
  const match = src.match(/<script\s+module\s+lang="ts">([\s\S]*?)<\/script>/);
  expect(match, 'DrawStudioModal.svelte must export module cache helpers').toBeTruthy();
  const transpiled = ts.transpileModule(match![1], {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const mod = { exports: {} as Record<string, unknown> };
  const fn = new Function('exports', 'module', transpiled);
  fn(mod.exports, mod);
  return mod.exports as unknown as DrawStudioCacheModule;
}

function makeFakeGlyph(id: string, char: string, count: number): GlyphDetail {
  return {
    glyphId: id,
    char,
    drawingCount: count,
    strokeCount: 2,
    meanStrokes: SAMPLE_2_STROKES,
    consensusOrder: [0, 1],
    dominantShare: 100,
    orderVariants: { '0-1': { count, weight: count, regions: { tw: count } } },
    orderTimeline: [],
    updatedAt: '2026-12-27T00:00:00Z',
  };
}

afterEach(() => {
  resetWorkerCachesForTest();
  delete (globalThis as Record<string, unknown>).__sinosphereModalCacheV1;
});

describe('DrawStudioModal decoupled loading, client LRU/TTL cache & MatrixGrid prefetch', () => {
  it('removes Promise.all blocking so loadingFull clears as soon as glyphFetch resolves, with 0 Svelte 5 warnings', () => {
    const modalSrc = read('src/lib/components/DrawStudioModal.svelte');
    expect(modalSrc).not.toContain('Promise.all(');
    expect(modalSrc).toContain('loadingFull = !cachedGlyph;');
    expect(modalSrc).toContain('fetchGlyphDetailCached(id, { bypassCache: nonce > 0 }).then(');
    expect(modalSrc).toContain('fetchGlyphMetaCached(id, { wantsMeta }).then(');
    expect(modalSrc).toContain('invalidateGlyphModalCache(nextGlyph.glyphId)');
    expect(modalSrc).toContain('metaRes?.byId?.[id]');

    const gridSrc = read('src/lib/components/MatrixGrid.svelte');
    expect(gridSrc).toContain('onpointerdown={(e) => handleCardPointerDown(e, g)}');
    expect(gridSrc).toContain('onpointerenter={(e) => handleCardPointerEnter(e, g)}');
    expect(gridSrc).toContain('onpointerleave={cancelHoverPrefetch}');
    expect(gridSrc).toContain('__sinosphereModalCacheV1');
    expect(gridSrc).toContain("if (e.pointerType === 'touch' || e.button !== 0) return;");
    expect(gridSrc).toContain('MAX_CONCURRENT_PREFETCH');
    // Preserve viewport-entry stroke-by-stroke animations untouched [R436]
    expect(gridSrc).toContain('shouldAnimateCardOnReveal');
    expect(gridSrc).toContain('animateWave={liveTick > 0 || waveDelay !== undefined}');
    expect(gridSrc).toContain('waveOffsetSec={liveTick > 0 ? 0 : waveDelay ?? 0}');

    for (const rel of ['src/lib/components/DrawStudioModal.svelte', 'src/lib/components/MatrixGrid.svelte']) {
      for (const generate of ['server', 'client'] as const) {
        const out = compile(read(rel), { filename: path.basename(rel), generate });
        expect(out.warnings, `${rel} (${generate})`).toEqual([]);
      }
    }
  });

  it('caches glyph & meta with in-flight deduplication, TTL expiry, LRU cap, and invalidation on bypassCache (nonce > 0)', async () => {
    const cacheMod = loadDrawStudioCacheModule();
    cacheMod.resetGlyphModalCacheForTest();

    let glyphFetchCount = 0;
    let lastInit: RequestInit | undefined;
    const deferredResolvers: Array<(v: Response) => void> = [];

    const mockFetch = ((url: string | URL, init?: RequestInit) => {
      const s = String(url);
      if (s.startsWith('/api/glyphs/')) {
        glyphFetchCount++;
        lastInit = init;
        return new Promise<Response>((resolve) => {
          deferredResolvers.push(resolve);
        });
      }
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, byId: { 'U+8CAA': { id: 'U+8CAA', char: '貪' } }, relatedById: { 'U+8CAA': [] } }))
      );
    }) as typeof fetch;

    // 1. Concurrent calls dedupe to ONE single in-flight request (e.g., MatrixGrid prefetch + DrawStudioModal open)
    const p1 = cacheMod.fetchGlyphDetailCached('U+8CAA', { fetchImpl: mockFetch });
    const p2 = cacheMod.fetchGlyphDetailCached('U+8CAA', { fetchImpl: mockFetch });
    expect(glyphFetchCount).toBe(1);
    deferredResolvers.shift()!(new Response(JSON.stringify({ ok: true, glyph: makeFakeGlyph('U+8CAA', '貪', 12) })));
    const [g1, g2] = await Promise.all([p1, p2]);
    expect(g1?.drawingCount).toBe(12);
    expect(g2?.drawingCount).toBe(12);

    // 2. Subsequent click within 60s TTL is an instant 0-network cache hit
    const hit = cacheMod.getCachedGlyphDetail('U+8CAA');
    expect(hit?.drawingCount).toBe(12);
    const g3 = await cacheMod.fetchGlyphDetailCached('U+8CAA', { fetchImpl: mockFetch });
    expect(g3?.drawingCount).toBe(12);
    expect(glyphFetchCount).toBe(1);

    // 3. Drawing submission (bypassCache: true / reloadNonce > 0) invalidates cache & uses cache: 'no-store'
    const pFresh = cacheMod.fetchGlyphDetailCached('U+8CAA', { bypassCache: true, fetchImpl: mockFetch });
    expect(glyphFetchCount).toBe(2);
    expect(lastInit?.cache).toBe('no-store');
    deferredResolvers.shift()!(new Response(JSON.stringify({ ok: true, glyph: makeFakeGlyph('U+8CAA', '貪', 13) })));
    const fresh = await pFresh;
    expect(fresh?.drawingCount).toBe(13);
    expect(cacheMod.getCachedGlyphDetail('U+8CAA')?.drawingCount).toBe(13);

    // 4. Explicit invalidation removes cached entry immediately
    cacheMod.invalidateGlyphModalCache('U+8CAA');
    expect(cacheMod.getCachedGlyphDetail('U+8CAA')).toBeNull();

    // 5. TTL expiry (60s) & LRU eviction (64 max)
    const t0 = 1_000_000;
    for (let i = 0; i < 66; i++) {
      cacheMod.setCachedGlyphDetail(`U+${(0x4e00 + i).toString(16).toUpperCase()}`, makeFakeGlyph(`U+${i}`, '字', i), t0 + i);
    }
    expect(cacheMod.getCachedGlyphDetail('U+4E00', t0 + 100)).toBeNull();
    expect(cacheMod.getCachedGlyphDetail('U+4E01', t0 + 100)).toBeNull();
    expect(cacheMod.getCachedGlyphDetail('U+4E41', t0 + 100)).not.toBeNull();
    expect(cacheMod.getCachedGlyphDetail('U+4E41', t0 + 60_100)).toBeNull();

    // 6. Meta cache: wantsMeta=true also satisfies wantsMeta=false without extra network round-trip
    let metaCalls = 0;
    const metaFetch = (() => {
      metaCalls++;
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, byId: { 'U+611B': { id: 'U+611B', char: '愛' } }, atlas: { 'U+611B': { n: 5 } } }))
      );
    }) as typeof fetch;
    await cacheMod.fetchGlyphMetaCached('U+611B', { wantsMeta: true, fetchImpl: metaFetch });
    const reused = await cacheMod.fetchGlyphMetaCached('U+611B', { wantsMeta: false, fetchImpl: metaFetch });
    expect(metaCalls).toBe(1);
    expect(reused?.ok).toBe(true);
  });
});

describe('/api/glyph-meta fast path, zero cold-bootstrap stall, and cache headers', () => {
  it('serves static-only readings/meta with zero DB/R2 work and public static cache headers', async () => {
    const db = createTrackedMockD1();
    let r2Reads = 0;
    const bucket = {
      get: async () => { r2Reads++; return null; },
      put: async () => null,
    } as unknown as R2Bucket;
    const locals = {
      lang: 'en' as const,
      upstreamOrigin: 'https://sinosphere-sans.com',
      canonicalOrigin: 'https://sinosphere-sans.com',
      isProductionHost: true,
      db,
      bucket,
      ctx: null,
    };

    const res1 = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B8CAA&readings=1'),
      locals,
    } as never);
    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('public, max-age=3600, stale-while-revalidate=86400');
    const body1 = (await res1.json()) as { ok: boolean; byId: Record<string, GlyphMeta>; readingsById?: Record<string, RegionalReading[]> };
    expect(body1.ok).toBe(true);
    expect(body1.byId['U+8CAA']?.char).toBe('貪');
    expect(body1.readingsById?.['U+8CAA']?.length).toBeGreaterThan(0);
    expect(db.sqlLog.length).toBe(0);
    expect(r2Reads).toBe(0);

    const res2 = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B8CAA&readings=1'),
      locals,
    } as never);
    expect(res2.headers.get('x-cache')).toBe('STATIC-HIT');
    expect(db.sqlLog.length).toBe(0);
    expect(r2Reads).toBe(0);
  });

  it('never fetches cold R2/D1 bootstrap on /api/glyph-meta?ids=U+8CAA&readings=1&related=1 and serves repeat hits from isoCache', async () => {
    const db = createTrackedMockD1();
    const env: WorkerEnv = { DB: db };
    // Seed a semantic neighbor of 貪 (U+8CAA) — e.g. 贪 (U+8D2A) — into D1
    const seedRes = await handleApiRequest(
      new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          glyphId: 'U+8D2A',
          strokes: SAMPLE_2_STROKES,
          region: 'cn',
          anonId: 'tan_seed_1',
          sessionId: 'tan_sess_1',
        }),
      }),
      env
    );
    expect(seedRes.status).toBe(201);
    resetWorkerCachesForTest();
    db.sqlLog.length = 0;

    let r2Reads = 0;
    const bucket = {
      get: async () => { r2Reads++; return null; },
      put: async () => null,
    } as unknown as R2Bucket;
    const locals = {
      lang: 'en' as const,
      upstreamOrigin: 'https://sinosphere-sans.com',
      canonicalOrigin: 'https://sinosphere-sans.com',
      isProductionHost: true,
      db,
      bucket,
      ctx: null,
    };

    const t0 = performance.now();
    const res1 = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B8CAA&readings=1&related=1'),
      locals,
    } as never);
    const elapsedMs = performance.now() - t0;

    expect(res1.status).toBe(200);
    expect(res1.headers.get('cache-control')).toBe('private, no-cache');
    expect(res1.headers.get('x-cache')).toBe('MISS');
    expect(r2Reads).toBe(0); // NEVER triggers cold R2 bootstrap read!
    expect(db.sqlLog.length).toBe(1); // ONLY 1 targeted PK IN (...) query via fetchAtlasBatch!
    expect(db.sqlLog[0]).toContain('WHERE glyph_id IN (');
    expect(elapsedMs).toBeLessThan(50);

    const body1 = (await res1.json()) as {
      ok: boolean;
      byId: Record<string, GlyphMeta>;
      readingsById?: Record<string, RegionalReading[]>;
      relatedById?: Record<string, GlyphMeta[]>;
      relatedAtlas?: Record<string, AtlasEntry>;
    };
    expect(body1.ok).toBe(true);
    expect(body1.byId['U+8CAA']?.char).toBe('貪');
    expect(body1.readingsById?.['U+8CAA']?.length).toBeGreaterThan(0);
    expect(body1.relatedById?.['U+8CAA']?.length).toBe(12);
    expect(body1.relatedById?.['U+8CAA']?.[0]?.char).toBe('贪');
    expect(body1.relatedAtlas?.['U+8D2A']?.n).toBe(1);
    expect(body1.relatedAtlas?.['U+8D2A']?.s?.length).toBe(2);

    // Second request hits isolate cache with ZERO D1/R2 queries
    db.sqlLog.length = 0;
    const res2 = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B8CAA&readings=1&related=1'),
      locals,
    } as never);
    expect(res2.status).toBe(200);
    expect(res2.headers.get('x-cache')).toBe('ISO-HIT');
    expect(db.sqlLog.length).toBe(0);
    expect(r2Reads).toBe(0);

    // Warm isoCache bootstrap is reused directly without R2 reads
    resetWorkerCachesForTest();
    const warmBoot: BootstrapPayload = {
      ok: true,
      stats: { totalDrawings: 10, totalContributors: 5, uniqueDrawn: 2 },
      counts: { 'U+8D2A': 7 },
      atlas: { 'U+8D2A': { n: 7, s: SAMPLE_2_STROKES, o: [0, 1] } },
      recentFeed: [],
    };
    setIsoCacheEntry('/api/bootstrap', JSON.stringify(warmBoot), 30_000);
    db.sqlLog.length = 0;
    const resWarm = await glyphMetaGet({
      url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B8CAA&readings=1&related=1'),
      locals,
    } as never);
    expect(resWarm.status).toBe(200);
    expect(r2Reads).toBe(0);
    expect(db.sqlLog.length).toBe(0); // Everything resolved straight from warm iso bootstrap!
    const warmBody = (await resWarm.json()) as { relatedAtlas?: Record<string, AtlasEntry> };
    expect(warmBody.relatedAtlas?.['U+8D2A']?.n).toBe(7);
  });
});

describe('queryGlyphDetailFromDb & handleGlyphGet query reduction & caching regressions', () => {
  it('batches 3 lean D1 queries (not 5), preserves 1-person=1-vote, all-time breakdown & regional showdown, and caches 60s', async () => {
    const db = createTrackedMockD1();
    const ins = db.sqlite.prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at)
       VALUES (?, ?, ?, 'User', 'U+3144', 'ㅄ', ?, ?, ?, '0-1', ?)`
    );
    // Insert 230 distinct owners across regions & stroke counts + 20 repeat drawings by owner_0 (should count once!)
    db.sqlite.exec('BEGIN');
    for (let i = 0; i < 230; i++) {
      const region = i < 150 ? 'kr' : i < 200 ? 'tw' : 'jp';
      const isThree = i % 5 === 0;
      const strokes = isThree ? SAMPLE_3_STROKES : SAMPLE_2_STROKES;
      const sc = isThree ? 3 : 2;
      const day = String(1 + Math.floor(i / 24)).padStart(2, '0');
      const hr = String(i % 24).padStart(2, '0');
      ins.run(`d_${i}`, `anon_owner_${i}`, `sess_${i}`, region, JSON.stringify(strokes), sc, `2026-12-${day}T${hr}:00:00Z`);
    }
    for (let r = 0; r < 20; r++) {
      ins.run(`dup_${r}`, 'anon_owner_0', `dup_s_${r}`, 'kr', JSON.stringify(SAMPLE_2_STROKES), 2, `2026-12-26T00:${String(r).padStart(2, '0')}:00Z`);
    }
    db.sqlite.exec('COMMIT');

    db.sqlLog.length = 0;
    db.batchSizes.length = 0;

    const detail = await queryGlyphDetailFromDb(db, 'U+3144');
    expect(detail).not.toBeNull();
    // Collapsed 5 batched statements -> 3 lean statements
    expect(db.batchSizes).toEqual([3]);
    expect(db.sqlLog[1]).toContain('JOIN (');
    expect(db.sqlLog[2]).toContain('GROUP BY region, sc');

    // Exact 1-person = 1-vote counts: owner_0's newest row is 2-stroke (was 3-stroke at i=0, updated by dup_19 to 2-stroke!)
    // Total distinct owners = 230 (150 kr, 50 tw, 30 jp); 3-stroke count = 46 - 1 = 45, 2-stroke = 185
    expect(detail?.strokeCountBreakdown?.map((b) => [b.strokeCount, b.count])).toEqual([[2, 185], [3, 45]]);
    expect(detail?.regionalShowdown?.totalDrawings).toBe(230);
    const regMap = Object.fromEntries((detail?.regionalShowdown?.regions || []).map((r) => [r.region, r.drawingCount]));
    expect(regMap).toEqual({ kr: 150, tw: 50, jp: 30 });

    // handleGlyphGet caches for 60s (MISS -> ISO-HIT) and preserves private, no-cache externally
    resetWorkerCachesForTest();
    db.sqlLog.length = 0;
    const pending: Promise<unknown>[] = [];
    const ctx: ExecutionCtx = { waitUntil: (p) => { pending.push(p); } };
    const r1 = await handleGlyphGet(db, 'U+3144', ctx);
    await Promise.all(pending);
    expect(r1.status).toBe(200);
    expect(r1.headers.get('cache-control')).toBe('private, no-cache');
    expect(r1.headers.get('x-cache')).toBe('MISS');
    expect(db.sqlLog.length).toBe(3);

    const cacheEntry = isoCache.get('/api/glyphs/U%2B3144');
    expect(cacheEntry).toBeDefined();
    expect((cacheEntry!.expiresAt - Date.now())).toBeGreaterThan(30_000);

    db.sqlLog.length = 0;
    const r2 = await handleGlyphGet(db, 'U+3144', ctx);
    expect(r2.status).toBe(200);
    expect(r2.headers.get('x-cache')).toBe('ISO-HIT');
    expect(db.sqlLog.length).toBe(0);
  });
});
