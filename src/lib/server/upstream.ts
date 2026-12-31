import type {
  AtlasEntry,
  BootstrapPayload,
  ContributorEntry,
  DrawingRun,
  GlyphDetail,
  LetterData,
} from '$lib/types';
import { readDb, type D1Database, type D1LetterRow, type ExecutionCtx, type R2Bucket } from '$lib/server/api/d1Types';
import { queryAtlasBatch } from '$lib/server/api/storeQueries';
import {
  parseContributorsCursor,
  parseDrawingsCursor,
  queryContributorRuns,
  queryHistoryPayload,
  queryTopContributors,
} from '$lib/server/api/storeFeeds';
import { queryGlyphDetailFromDb } from '$lib/server/api/routerDrawings';
import { runWithD1Retry } from '$lib/server/api/storeCore';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import { CATALOG_PAGE_MAX_LIMIT } from '$lib/utils/matrixScroll';
import {
  computeBootstrapViaR2,
  edgeKey,
  getCachedAtlasEntry,
  getEdgeCache,
  isRefreshActive,
  isoCache,
  rawJson,
  runWithRefreshLease,
  seedLiveStatsFromBootstrap,
  setCachedAtlasEntries,
  setIsoCacheEntry,
} from '$lib/server/api/routerCache';

export const DEFAULT_UPSTREAM = 'https://sinosphere-sans.com';
export const UPSTREAM_UA = 'Mozilla/5.0 (compatible; SinosphereSansSSR/2.0; +https://sinosphere-sans.com)';

const BOOTSTRAP_TTL_MS = 30_000;
const BOOTSTRAP_STALE_MS = 10 * 60_000;
const GLYPH_TTL_MS = 15_000;
const GLYPH_CACHE_MAX = 256;

interface CachedBootstrap { data: BootstrapPayload; expiresAt: number; staleUntil: number }
interface CachedGlyph { status: number; glyph: GlyphDetail | null; expiresAt: number }

const bootstrapProxyCache = new Map<string, CachedBootstrap>();
const glyphCache = new Map<string, CachedGlyph>();
const atlasBatchCache = new Map<string, { data: Record<string, AtlasEntry>; expiresAt: number }>();

function slimTimeline(pts: unknown): GlyphDetail['orderTimeline'] {
  if (!Array.isArray(pts)) return [];
  return pts.map((pt) => {
    const row = pt as { drawingCount?: number; dominantOrder?: string; dominantShare?: number };
    return {
      drawingCount: Number(row?.drawingCount) || 0,
      dominantOrder: String(row?.dominantOrder || ''),
      dominantShare: Number(row?.dominantShare) || 0,
    };
  });
}

function projectGlyphDetail(raw: GlyphDetail | null): GlyphDetail | null {
  if (!raw) return null;
  return {
    ...raw,
    orderTimeline: slimTimeline(raw.orderTimeline),
    regionalShowdown: raw.regionalShowdown
      ? {
          ...raw.regionalShowdown,
          regions: Array.isArray(raw.regionalShowdown.regions)
            ? raw.regionalShowdown.regions.map((r) => ({ ...r, orderTimeline: slimTimeline(r.orderTimeline) }))
            : [],
        }
      : undefined,
  };
}

export const EMPTY_BOOTSTRAP: BootstrapPayload = {
  ok: true,
  stats: {
    totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0, coreDrawn: 0, extDrawn: 0, onlineNow: 0,
    regionContributors: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
    regionDrawings: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
    updatedAt: null,
  },
  counts: {}, atlas: {}, recentFeed: [],
};

export function resolveUpstreamOrigin(platform?: App.Platform): string {
  const raw = String(platform?.env?.UPSTREAM_API || DEFAULT_UPSTREAM).trim();
  return raw.replace(/\/+$/, '') || DEFAULT_UPSTREAM;
}

export async function upstreamFetchJson<T>(
  origin: string,
  path: string,
  opts?: { timeoutMs?: number; cookie?: string | null; acceptLanguage?: string | null }
): Promise<{ status: number; ok: boolean; data: T | null }> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller && opts?.timeoutMs ? setTimeout(() => controller.abort(), opts.timeoutMs) : null;
  try {
    const headers: Record<string, string> = { 'User-Agent': UPSTREAM_UA, Accept: 'application/json' };
    if (opts?.cookie) headers.Cookie = opts.cookie;
    if (opts?.acceptLanguage) headers['Accept-Language'] = opts.acceptLanguage;
    const res = await fetch(`${origin}${path}`, { headers, signal: controller?.signal });
    const data = (await res.json().catch(() => null)) as T | null;
    return { status: res.status, ok: res.ok, data };
  } catch {
    return { status: 502, ok: false, data: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function getRequestBootstrap(locals: App.Locals): Promise<BootstrapPayload> {
  if (!locals.bootstrapPromise) {
    locals.bootstrapPromise = fetchBootstrapCached(locals.upstreamOrigin, locals.db, locals.ctx, locals.bucket);
  }
  return locals.bootstrapPromise;
}

const parsedIsoBootstrapCache = new WeakMap<object, BootstrapPayload>();

function parseIsoBootstrap(hit: { body?: string } | undefined): BootstrapPayload | null {
  if (!hit?.body) return null;
  const cached = parsedIsoBootstrapCache.get(hit);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(hit.body) as BootstrapPayload | null;
    if (parsed?.ok) {
      parsedIsoBootstrapCache.set(hit, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchBootstrapCached(
  origin: string,
  db?: D1Database | null,
  ctx?: ExecutionCtx | null,
  bucket?: R2Bucket | null
): Promise<BootstrapPayload> {
  const now = Date.now();

  if (db) {
    const isoHit = isoCache.get('/api/bootstrap');
    const parsedIso = parseIsoBootstrap(isoHit);
    if (isoHit && parsedIso && now < isoHit.expiresAt) return parsedIso;

    const refresh = () =>
      runWithRefreshLease<BootstrapPayload>('__bootstrap__', async () => {
        try {
          const data = await computeBootstrapViaR2(db, ctx, bucket);
          if (data?.ok) {
            const body = JSON.stringify(data);
            setIsoCacheEntry('/api/bootstrap', body, BOOTSTRAP_TTL_MS, BOOTSTRAP_STALE_MS);
            const edge = getEdgeCache();
            if (edge && ctx?.waitUntil) {
              ctx.waitUntil(
                edge.put(edgeKey('/api/bootstrap'), rawJson(body, 200, { 'Cache-Control': 'public, max-age=30' })).catch(() => {})
              );
            }
            return data;
          }
          return parsedIso || EMPTY_BOOTSTRAP;
        } catch {
          return parsedIso || EMPTY_BOOTSTRAP;
        }
      });

    if (isoHit && parsedIso && now < isoHit.staleUntil) {
      if (ctx?.waitUntil && !isRefreshActive('__bootstrap__', now)) {
        ctx.waitUntil(refresh().catch(() => {}));
      }
      return parsedIso;
    }

    const edge = getEdgeCache();
    if (edge) {
      try {
        const edgeHit = await edge.match(edgeKey('/api/bootstrap'));
        if (edgeHit) {
          const body = await edgeHit.text();
          const data = parseIsoBootstrap({ body });
          if (data) {
            setIsoCacheEntry('/api/bootstrap', body, BOOTSTRAP_TTL_MS, BOOTSTRAP_STALE_MS);
            const stored = isoCache.get('/api/bootstrap');
            if (stored) parsedIsoBootstrapCache.set(stored, data);
            seedLiveStatsFromBootstrap(data.stats);
            setCachedAtlasEntries(data.atlas);
            return data;
          }
        }
      } catch { /* ignore edge read failure */ }
    }

    return refresh();
  }

  // Upstream proxy mode (local dev without local D1)
  const hit = bootstrapProxyCache.get(origin);
  if (hit && now < hit.expiresAt) return hit.data;
  const proxyLeaseKey = `__boot_proxy__:${origin}`;
  const refreshProxy = () =>
    runWithRefreshLease<BootstrapPayload>(proxyLeaseKey, async () => {
      try {
        const data = (await upstreamFetchJson<BootstrapPayload>(origin, '/api/bootstrap', { timeoutMs: 7000 })).data;
        if (data?.ok) {
          const ts = Date.now();
          bootstrapProxyCache.set(origin, { data, expiresAt: ts + BOOTSTRAP_TTL_MS, staleUntil: ts + BOOTSTRAP_STALE_MS });
          return data;
        }
        return hit?.data || EMPTY_BOOTSTRAP;
      } catch {
        return hit?.data || EMPTY_BOOTSTRAP;
      }
    });
  if (hit && now < hit.staleUntil && ctx?.waitUntil) {
    if (!isRefreshActive(proxyLeaseKey, now)) {
      ctx.waitUntil(refreshProxy().catch(() => {}));
    }
    return hit.data;
  }
  return refreshProxy();
}

export async function fetchAtlasBatch(
  origin: string,
  ids: string[],
  db?: D1Database | null,
  ctx?: ExecutionCtx | null
): Promise<Record<string, AtlasEntry>> {
  const clean = Array.from(new Set(ids.filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id)))).slice(
    0,
    CATALOG_PAGE_MAX_LIMIT
  );
  if (clean.length === 0) return {};

  if (db) {
    const out: Record<string, AtlasEntry> = {};
    const missing: string[] = [];
    for (const id of clean) {
      const hit = getCachedAtlasEntry(id, false);
      if (hit) out[id] = hit;
      else missing.push(id);
    }
    if (missing.length === 0) return out;

    const batchKey = `/api/atlas?ids=${[...missing].sort().join(',')}`;
    const edge = getEdgeCache();
    if (edge) {
      try {
        const edgeHit = await edge.match(edgeKey(batchKey));
        if (edgeHit) {
          const parsed = (await edgeHit.json().catch(() => null)) as { ok?: boolean; atlas?: Record<string, AtlasEntry> } | null;
          if (parsed?.ok && parsed.atlas) {
            setCachedAtlasEntries(parsed.atlas);
            for (const [id, entry] of Object.entries(parsed.atlas)) {
              if (entry?.s?.length) {
                const merged = mergeAtlasEntry(out[id], entry);
                if (merged) out[id] = merged;
              }
            }
            const stillMissing = missing.filter((id) => !out[id]);
            if (stillMissing.length === 0) return out;
          }
        }
      } catch { /* ignore edge read failure */ }
    }

    const fetched = await runWithRefreshLease<Record<string, AtlasEntry>>(`atlas:${batchKey}`, async () => {
      try {
        const res = await runWithD1Retry(() => queryAtlasBatch(db, missing), 2, 140);
        const atlas = res.atlas || {};
        if (Object.keys(atlas).length > 0) {
          setCachedAtlasEntries(atlas);
          if (edge && ctx?.waitUntil) {
            const body = JSON.stringify({ ok: true, atlas });
            ctx.waitUntil(
              edge.put(edgeKey(batchKey), rawJson(body, 200, { 'Cache-Control': 'public, max-age=60' })).catch(() => {})
            );
          }
        }
        return atlas;
      } catch {
        return {};
      }
    });

    for (const [id, entry] of Object.entries(fetched)) {
      if (entry?.s?.length) {
        const merged = mergeAtlasEntry(out[id], entry);
        if (merged) out[id] = merged;
      }
    }
    // Recover any remaining IDs from stale isolate cache rather than returning grey ghosts!
    for (const id of missing) {
      if (!out[id]) {
        const stale = getCachedAtlasEntry(id, true);
        if (stale) out[id] = stale;
      }
    }
    return out;
  }

  const cacheKey = `${origin}|${[...clean].sort().join(',')}`;
  const hit = atlasBatchCache.get(cacheKey);
  if (hit && Date.now() < hit.expiresAt) return hit.data;
  const res = await upstreamFetchJson<{ ok?: boolean; atlas?: Record<string, AtlasEntry> }>(
    origin, `/api/atlas?ids=${encodeURIComponent(clean.join(','))}`, { timeoutMs: 6000 }
  );
  const data = res.ok && res.data?.ok && res.data.atlas ? res.data.atlas : {};
  if (Object.keys(data).length > 0) {
    if (atlasBatchCache.size >= 128) {
      const oldest = atlasBatchCache.keys().next().value;
      if (oldest) atlasBatchCache.delete(oldest);
    }
    atlasBatchCache.set(cacheKey, { data, expiresAt: Date.now() + GLYPH_TTL_MS });
  }
  return data;
}

function storeGlyphCache(key: string, status: number, glyph: GlyphDetail | null): void {
  if (glyphCache.size >= GLYPH_CACHE_MAX) {
    const oldest = glyphCache.keys().next().value;
    if (oldest) glyphCache.delete(oldest);
  }
  glyphCache.delete(key);
  glyphCache.set(key, { status, glyph, expiresAt: Date.now() + GLYPH_TTL_MS });
}

export async function fetchGlyphDetail(
  origin: string,
  glyphId: string,
  db?: D1Database | null,
  ctx?: ExecutionCtx | null
): Promise<{ status: number; glyph: GlyphDetail | null }> {
  if (db) {
    const apiPath = `/api/glyphs/${encodeURIComponent(glyphId)}`;
    const now = Date.now();
    const isoHit = isoCache.get(apiPath);
    if (isoHit && now < isoHit.expiresAt) {
      try {
        const parsed = JSON.parse(isoHit.body) as { ok?: boolean; glyph?: GlyphDetail };
        if (parsed?.ok && parsed.glyph) return { status: 200, glyph: projectGlyphDetail(parsed.glyph) };
      } catch { /* fall through */ }
    }

    const edge = getEdgeCache();
    if (edge) {
      try {
        const edgeHit = await edge.match(edgeKey(apiPath));
        if (edgeHit) {
          const body = await edgeHit.text();
          const parsed = JSON.parse(body) as { ok?: boolean; glyph?: GlyphDetail };
          if (parsed?.ok && parsed.glyph) {
            setIsoCacheEntry(apiPath, body, 15000);
            return { status: 200, glyph: projectGlyphDetail(parsed.glyph) };
          }
        }
      } catch { /* ignore edge read failure */ }
    }

    return runWithRefreshLease(`glyph:${apiPath}`, async () => {
      let raw: GlyphDetail | null = null;
      try {
        raw = await runWithD1Retry(() => queryGlyphDetailFromDb(db, glyphId, ctx ?? null), 2, 140);
      } catch {
        if (isoHit?.body) {
          try {
            const parsed = JSON.parse(isoHit.body) as { ok?: boolean; glyph?: GlyphDetail };
            if (parsed?.ok && parsed.glyph) return { status: 200, glyph: projectGlyphDetail(parsed.glyph) };
          } catch { /* ignore */ }
        }
        return { status: 503, glyph: null };
      }
      const projected = projectGlyphDetail(raw);
      const status = raw ? 200 : 404;
      if (raw) {
        const body = JSON.stringify({ ok: true, glyph: raw });
        setIsoCacheEntry(apiPath, body, 15000);
        if (edge && ctx?.waitUntil) {
          ctx.waitUntil(
            edge.put(edgeKey(apiPath), rawJson(body, 200, { 'Cache-Control': 'public, max-age=20' })).catch(() => {})
          );
        }
      }
      return { status, glyph: projected };
    });
  }

  const key = `${origin}|${glyphId}`;
  const hit = glyphCache.get(key);
  if (hit && Date.now() < hit.expiresAt) return { status: hit.status, glyph: hit.glyph };
  const res = await upstreamFetchJson<{ ok?: boolean; glyph?: GlyphDetail }>(
    origin, `/api/glyphs/${encodeURIComponent(glyphId)}`, { timeoutMs: 6000 }
  );
  const glyph = res.ok && res.data?.ok && res.data.glyph ? projectGlyphDetail(res.data.glyph) : null;
  if (glyph) storeGlyphCache(key, res.status, glyph);
  const status = glyph ? res.status : res.status === 404 ? 404 : res.status >= 500 ? res.status : 502;
  return { status, glyph };
}

export interface HistoryPayload { ok: boolean; runs: DrawingRun[]; nextCursor: string | null; hasMore: boolean }
export interface ContributorsPayload { ok: boolean; contributors: ContributorEntry[]; totalContributors: number; nextCursor: string | null; hasMore: boolean }
export interface ContributorRunsPayload { ok: boolean; contributor: ContributorEntry | null; runs: DrawingRun[]; nextCursor: string | null; hasMore: boolean }

export async function fetchHistoryPage(
  origin: string,
  cursor?: string | null,
  db?: D1Database | null,
  ctx?: ExecutionCtx | null,
  phraseDb?: D1Database | null
): Promise<HistoryPayload> {
  if (db) {
    const parsed = cursor ? parseDrawingsCursor(cursor) : null;
    if (cursor && !parsed) return { ok: false, runs: [], nextCursor: null, hasMore: false };
    if (!parsed) {
      const path = '/api/history';
      const now = Date.now();
      const isoHit = isoCache.get(path);
      const parseIso = (b: string | undefined): HistoryPayload | null => {
        if (!b) return null;
        try {
          const d = JSON.parse(b) as HistoryPayload | null;
          return d?.ok ? d : null;
        } catch { return null; }
      };
      const cached = parseIso(isoHit?.body);
      if (isoHit && cached && now < isoHit.expiresAt) return cached;

      const edge = getEdgeCache();
      const leaseKey = `ssr:${path}`;
      const refresh = () =>
        runWithRefreshLease<HistoryPayload>(leaseKey, async () => {
          try {
            const fresh = await runWithD1Retry(() => queryHistoryPayload(db, { cursor: null, phraseDb }), 2, 140);
            const body = JSON.stringify(fresh);
            setIsoCacheEntry(path, body, 25000);
            if (edge && ctx?.waitUntil) {
              ctx.waitUntil(
                edge.put(edgeKey(path), rawJson(body, 200, { 'Cache-Control': 'public, max-age=30' })).catch(() => {})
              );
            }
            return fresh;
          } catch {
            return cached || { ok: false, runs: [], nextCursor: null, hasMore: false };
          }
        });

      if (isoHit && cached && now < isoHit.staleUntil) {
        if (ctx?.waitUntil && !isRefreshActive(leaseKey, now)) ctx.waitUntil(refresh().catch(() => {}));
        return cached;
      }
      if (edge) {
        try {
          const edgeHit = await edge.match(edgeKey(path));
          if (edgeHit) {
            const body = await edgeHit.text();
            const parsedEdge = parseIso(body);
            if (parsedEdge) { setIsoCacheEntry(path, body, 25000); return parsedEdge; }
          }
        } catch { /* ignore */ }
      }
      return refresh();
    }
    try {
      return await runWithD1Retry(() => queryHistoryPayload(db, { cursor: parsed, phraseDb }), 2, 140);
    } catch {
      return { ok: false, runs: [], nextCursor: null, hasMore: false };
    }
  }
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await upstreamFetchJson<HistoryPayload>(origin, `/api/history${qs}`, { timeoutMs: 6000 });
  return res.ok && res.data?.ok ? res.data : { ok: false, runs: [], nextCursor: null, hasMore: false };
}

export async function fetchContributorsPage(
  origin: string,
  cursor?: string | null,
  db?: D1Database | null,
  ctx?: ExecutionCtx | null
): Promise<ContributorsPayload> {
  if (db) {
    const parsed = cursor ? parseContributorsCursor(cursor) : null;
    if (cursor && !parsed) return { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
    if (!parsed) {
      const path = '/api/contributors';
      const now = Date.now();
      const isoHit = isoCache.get(path);
      const parseIso = (b: string | undefined): ContributorsPayload | null => {
        if (!b) return null;
        try {
          const d = JSON.parse(b) as ContributorsPayload | null;
          return d?.ok ? d : null;
        } catch { return null; }
      };
      const cached = parseIso(isoHit?.body);
      if (isoHit && cached && now < isoHit.expiresAt) return cached;

      const edge = getEdgeCache();
      const leaseKey = `ssr:${path}`;
      const refresh = () =>
        runWithRefreshLease<ContributorsPayload>(leaseKey, async () => {
          try {
            const fresh = await runWithD1Retry(() => queryTopContributors(db, { cursor: null, limit: 50 }), 2, 140);
            const body = JSON.stringify(fresh);
            setIsoCacheEntry(path, body, 45000);
            if (edge && ctx?.waitUntil) {
              ctx.waitUntil(
                edge.put(edgeKey(path), rawJson(body, 200, { 'Cache-Control': 'public, max-age=60' })).catch(() => {})
              );
            }
            return fresh;
          } catch {
            return cached || { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
          }
        });

      if (isoHit && cached && now < isoHit.staleUntil) {
        if (ctx?.waitUntil && !isRefreshActive(leaseKey, now)) ctx.waitUntil(refresh().catch(() => {}));
        return cached;
      }
      if (edge) {
        try {
          const edgeHit = await edge.match(edgeKey(path));
          if (edgeHit) {
            const body = await edgeHit.text();
            const parsedEdge = parseIso(body);
            if (parsedEdge) { setIsoCacheEntry(path, body, 45000); return parsedEdge; }
          }
        } catch { /* ignore */ }
      }
      return refresh();
    }
    try {
      return await runWithD1Retry(() => queryTopContributors(db, { cursor: parsed, limit: 50 }), 2, 140);
    } catch {
      return { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
    }
  }
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await upstreamFetchJson<ContributorsPayload>(origin, `/api/contributors${qs}`, { timeoutMs: 6000 });
  return res.ok && res.data?.ok ? res.data : { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
}

export async function fetchContributorRunsPage(
  origin: string,
  ownerId: string,
  cursor?: string | null,
  db?: D1Database | null,
  phraseDb?: D1Database | null
): Promise<{ status: number; payload: ContributorRunsPayload | null }> {
  if (db) {
    const parsed = cursor ? parseDrawingsCursor(cursor) : null;
    if (cursor && !parsed) return { status: 400, payload: null };
    try {
      const data = await runWithD1Retry(() => queryContributorRuns(db, ownerId, { cursor: parsed, phraseDb }), 2, 140);
      if (!data) return { status: 404, payload: null };
      return { status: 200, payload: { ok: true, contributor: data.contributor ?? null, runs: data.runs, nextCursor: data.nextCursor, hasMore: data.hasMore } };
    } catch {
      return { status: 503, payload: null };
    }
  }
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await upstreamFetchJson<ContributorRunsPayload>(origin, `/api/contributors/${encodeURIComponent(ownerId)}/runs${qs}`, { timeoutMs: 6000 });
  return res.ok && res.data?.ok ? { status: 200, payload: res.data } : { status: res.status, payload: null };
}

export async function fetchLetterById(
  origin: string,
  id: string,
  db?: D1Database | null
): Promise<{ status: number; letter: LetterData | null }> {
  if (db) {
    const rdb = readDb(db);
    try {
      const row = await runWithD1Retry(() =>
        rdb.prepare('SELECT id, to_name, from_name, body, paper, ink, dir, seal, views, created_at FROM letters WHERE id = ?').bind(id).first<D1LetterRow>()
      , 2, 140);
      if (!row) return { status: 404, letter: null };
      return {
        status: 200,
        letter: {
          id: row.id, text: row.body || '', to: row.to_name || '', from: row.from_name || '',
          paper: row.paper || 'washi', ink: row.ink || 'sumi', dir: row.dir === 'v' ? 'v' : 'h',
          seal: row.seal || 'gong', colorByOrder: row.ink === 'order', views: Number(row.views) || 0, createdAt: row.created_at || undefined,
        },
      };
    } catch {
      return { status: 503, letter: null };
    }
  }
  const res = await upstreamFetchJson<{ ok?: boolean; letter?: LetterData }>(origin, `/api/letters/${encodeURIComponent(id)}`, { timeoutMs: 6000 });
  return { status: res.status, letter: res.ok && res.data?.ok && res.data.letter ? res.data.letter : null };
}
