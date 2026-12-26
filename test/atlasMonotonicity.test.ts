import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { mergeAtlasEntry, mergeAtlasMap } from '$lib/state/statsMerge';
import {
  cachedJson, edgeKey, getCachedAtlasEntry, isoCache, resetWorkerCachesForTest, setCachedAtlasEntry,
} from '$lib/server/api/routerCache';
import { handleApiRequest } from '$lib/server/api/router';
import { handleFontManifestRequest } from '$lib/server/fontServe';
import { queryCatalogPage } from '$lib/server/catalogQuery';
import { GET as catalogPageGet } from '../src/routes/api/catalog-page/+server';
import { GET as glyphMetaGet } from '../src/routes/api/glyph-meta/+server';
import type { D1Database, D1PreparedStatement, ExecutionCtx, R2Bucket, R2ObjectBody, WorkerEnv } from '$lib/server/api/d1Types';
import type { AtlasEntry, BootstrapPayload, Stroke } from '$lib/types';

const S_OLD: Stroke[] = [[[200, 200], [800, 200]]];
const S_FRESH: Stroke[] = [[[200, 200], [800, 200]], [[500, 150], [500, 850]]];
const S_NEWER: Stroke[] = [[[210, 210], [790, 210]], [[505, 160], [505, 840]], [[250, 820], [750, 820]]];

function createMockD1(): D1Database {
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
    prepare: (sql: string) => makeStmt(sql),
    async batch<T>(stmts: D1PreparedStatement[]) {
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test((s as D1PreparedStatement & { _sql: string })._sql) ? await s.all<T>() : await s.run());
      return out as never;
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetWorkerCachesForTest();
});

describe('Atlas monotonicity across mergeAtlasEntry, mergeAtlasMap, routerCache & catalogQuery (#2787)', () => {
  it('never lets stale /api/bootstrap counts regress fresher entries, while advancing on higher counts and preserving strokes', () => {
    const prevAi: AtlasEntry = { n: 2303, s: S_FRESH, o: [0, 1], sh: 82, u: '2026-12-25T12:00:00Z' };
    const staleAi: AtlasEntry = { n: 461, s: S_OLD, o: [0], sh: 65, u: '2026-12-25T08:00:00Z' };

    expect(mergeAtlasEntry(prevAi, staleAi)).toBe(prevAi);
    expect(mergeAtlasEntry(prevAi, null)).toBe(prevAi);
    expect(mergeAtlasEntry(undefined, staleAi)).toBe(staleAi);

    const prevMap: Record<string, AtlasEntry> = {
      'U+611B': prevAi,
      'U+3157': { n: 920, s: S_FRESH },
      'U+7231': { n: 740, s: S_FRESH },
    };
    const staleBoot: Record<string, AtlasEntry> = {
      'U+611B': staleAi,
      'U+3157': { n: 385, s: S_OLD },
      'U+7231': { n: 163, s: S_OLD },
    };
    const mergedStale = mergeAtlasMap(prevMap, staleBoot);
    expect(mergedStale).toBe(prevMap);
    expect([mergedStale['U+611B'].n, mergedStale['U+3157'].n, mergedStale['U+7231'].n]).toEqual([2303, 920, 740]);

    // Higher incoming updates both n and s
    const newerAi: AtlasEntry = { n: 2310, s: S_NEWER, o: [0, 1, 2], sh: 85 };
    expect(mergeAtlasEntry(prevAi, newerAi)).toEqual(newerAi);
    const mergedNewer = mergeAtlasMap(prevMap, { 'U+611B': newerAi });
    expect(mergedNewer['U+611B']).toEqual(newerAi);

    // Stroke-less incoming preserves prev.s while bumping n monotonically
    expect(mergeAtlasEntry(prevAi, { n: 2310 })).toEqual({ ...prevAi, n: 2310 });
    expect(mergeAtlasEntry(prevAi, { n: 461 })).toEqual(prevAi);
    // Count-only prev + slightly older stroked batch adopts strokes while keeping higher count
    expect(mergeAtlasEntry({ n: 2310 }, { n: 2303, s: S_FRESH })).toEqual({ n: 2310, s: S_FRESH });
  });

  it('prevents setCachedAtlasEntry & queryCatalogPage from regressing counts (both fresh and stale)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'));

    setCachedAtlasEntry('U+611B', { n: 2303, s: S_FRESH });
    setCachedAtlasEntry('U+611B', { n: 461, s: S_OLD });
    expect(getCachedAtlasEntry('U+611B')).toEqual({ n: 2303, s: S_FRESH });

    // Inside 15m stale window (>60s TTL), stale entry still rejects lower n
    vi.advanceTimersByTime(90_000);
    expect(getCachedAtlasEntry('U+611B', false)).toBeNull();
    setCachedAtlasEntry('U+611B', { n: 461, s: S_OLD });
    expect(getCachedAtlasEntry('U+611B', true)).toEqual({ n: 2303, s: S_FRESH });

    // Higher incoming updates both n and s and refreshes TTL
    setCachedAtlasEntry('U+611B', { n: 2310, s: S_NEWER });
    expect(getCachedAtlasEntry('U+611B', false)).toEqual({ n: 2310, s: S_NEWER });

    // queryCatalogPage keeps higher bootstrap.counts[id] when fetchAtlasBatch returns older n
    const db = createMockD1();
    const bootstrap: BootstrapPayload = {
      ok: true,
      stats: { totalDrawings: 642712, totalContributors: 50000, uniqueDrawn: 4000 },
      counts: { 'U+611B': 2320 },
      atlas: {},
      recentFeed: [],
    };
    const page = await queryCatalogPage('https://sinosphere-sans.com', {
      group: 'all', q: '愛', offset: 0, limit: 10, bootstrapInput: bootstrap, db, ctx: null,
    });
    expect(page.atlas['U+611B']).toEqual({ n: 2320, s: S_NEWER });
  });
});

describe('Dynamic JSON Cache-Control isolation against Cloudflare 4h Browser Cache TTL (#2787)', () => {
  it('returns private, no-cache from cachedJson while storing public, max-age=<edgeTtlSec> in internal edgeKey', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'));

    const edgeStore = new Map<string, Response>();
    const g = globalThis as { caches?: { default?: unknown } };
    const prevCaches = g.caches;
    g.caches = {
      default: {
        async match(req: Request) { return edgeStore.get(req.url)?.clone(); },
        async put(req: Request, res: Response) { edgeStore.set(req.url, res.clone()); },
        async delete(req: Request) { return edgeStore.delete(req.url); },
      },
    };
    try {
      const bg: Promise<unknown>[] = [];
      const ctx: ExecutionCtx = { waitUntil(p) { bg.push(p); } };
      const opts = { isoTtlMs: 30_000, edgeTtlSec: 30, swrSec: 300 };

      const miss = await cachedJson('/api/bootstrap', opts, ctx, async () => ({
        ok: true, stats: { totalDrawings: 642712, updatedAt: '2026-12-25T12:00:00.000Z' },
      }));
      await Promise.all(bg);
      expect([miss.headers.get('X-Cache'), miss.headers.get('Cache-Control')]).toEqual(['MISS', 'private, no-cache']);
      expect(edgeStore.get(edgeKey('/api/bootstrap').url)?.headers.get('Cache-Control')).toBe('public, max-age=30');

      const isoHit = await cachedJson('/api/bootstrap', opts, ctx, async () => { throw new Error('expected ISO-HIT'); });
      expect([isoHit.headers.get('X-Cache'), isoHit.headers.get('Cache-Control')]).toEqual(['ISO-HIT', 'private, no-cache']);

      vi.advanceTimersByTime(35_000);
      const isoStale = await cachedJson('/api/bootstrap', opts, ctx, async () => ({
        ok: true, stats: { totalDrawings: 642720, updatedAt: '2026-12-25T12:00:35.000Z' },
      }));
      expect([isoStale.headers.get('X-Cache'), isoStale.headers.get('Cache-Control')]).toEqual(['ISO-STALE', 'private, no-cache']);
      await Promise.all(bg);

      isoCache.clear();
      const edgeHit = await cachedJson('/api/bootstrap', opts, ctx, async () => { throw new Error('expected EDGE-HIT'); });
      expect([edgeHit.headers.get('X-Cache'), edgeHit.headers.get('Cache-Control')]).toEqual(['EDGE-HIT', 'private, no-cache']);

      const bypass = await cachedJson('/api/bypass-test', { ...opts, shouldCache: () => false }, ctx, async () => ({ ok: true }));
      expect([bypass.headers.get('X-Cache'), bypass.headers.get('Cache-Control')]).toEqual(['BYPASS', 'no-store']);
    } finally {
      if (prevCaches === undefined) delete g.caches;
      else g.caches = prevCaches;
    }
  });

  it('serves private, no-cache on all dynamic JSON API routes and /api/font-manifest', async () => {
    const db = createMockD1();
    const manifestJson = JSON.stringify({ ok: true, glyphCount: 12 });
    const mockBucket: R2Bucket = {
      async head() { return null; },
      async get(key) {
        if (key !== 'manifest.json') return null;
        return {
          key, size: manifestJson.length, etag: 'm1', httpEtag: '"m1"', uploaded: new Date(),
          body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(manifestJson)); c.close(); } }),
          async arrayBuffer() { return new TextEncoder().encode(manifestJson).buffer; },
          async text() { return manifestJson; },
          async json<T>() { return JSON.parse(manifestJson) as T; },
        } as R2ObjectBody;
      },
      async put() { throw new Error('unused'); },
      async createMultipartUpload() { throw new Error('unused'); },
    };
    const env: WorkerEnv = { DB: db, FONT_BUCKET: mockBucket };

    for (const [glyphId, anonId] of [['U+5C71', 'user_cache1'], ['U+6C34', 'user_cache2']]) {
      expect((await handleApiRequest(new Request('https://sinosphere-sans.com/api/drawings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glyphId, strokes: S_FRESH, region: 'tw', anonId, sessionId: `s_${anonId}` }),
      }), env)).status).toBe(201);
    }

    for (const url of [
      'https://sinosphere-sans.com/api/bootstrap',
      'https://sinosphere-sans.com/api/atlas?ids=U%2B5C71',
      'https://sinosphere-sans.com/api/history',
      'https://sinosphere-sans.com/api/history?limit=10',
      'https://sinosphere-sans.com/api/contributors',
      'https://sinosphere-sans.com/api/contributors?limit=10',
      'https://sinosphere-sans.com/api/contributors/anon_user_cache1/runs',
      'https://sinosphere-sans.com/api/glyphs/U%2B5C71',
      'https://sinosphere-sans.com/api/font-pack',
    ]) {
      const res = await handleApiRequest(new Request(url), env);
      expect(res.status, url).toBe(200);
      expect(res.headers.get('cache-control'), url).toBe('private, no-cache');
    }

    resetWorkerCachesForTest();
    setCachedAtlasEntry('U+5C71', { n: 1, s: S_FRESH });
    const mergedAtlas = await handleApiRequest(new Request('https://sinosphere-sans.com/api/atlas?ids=U%2B5C71,U%2B6C34'), env);
    expect(mergedAtlas.headers.get('cache-control')).toBe('private, no-cache');

    const fakeBoot: BootstrapPayload = {
      ok: true, stats: { totalDrawings: 2, totalContributors: 2, uniqueDrawn: 2 },
      counts: { 'U+5C71': 1 }, atlas: { 'U+5C71': { n: 1, s: S_FRESH } }, recentFeed: [],
    };
    const baseLocals = {
      lang: 'en' as const, upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com',
      isProductionHost: true, bucket: null, ctx: null, bootstrapPromise: Promise.resolve(fakeBoot),
    };
    expect((await catalogPageGet({ url: new URL('https://sinosphere-sans.com/api/catalog-page?q=%E5%B1%B1'), locals: { ...baseLocals, db: null } } as never)).headers.get('cache-control')).toBe('private, no-cache');
    expect((await glyphMetaGet({ url: new URL('https://sinosphere-sans.com/api/glyph-meta?ids=U%2B5C71&atlas=1'), locals: { ...baseLocals, db } } as never)).headers.get('cache-control')).toBe('private, no-cache');
    expect((await handleFontManifestRequest(new Request('https://sinosphere-sans.com/api/font-manifest'), env)).headers.get('cache-control')).toBe('private, no-cache');
  });
});
