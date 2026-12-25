import type {
  AtlasEntry,
  BootstrapPayload,
  ContributorEntry,
  DrawingRun,
  GlyphDetail,
  LetterData,
} from '$lib/types';
import type { D1Database, D1LetterRow, ExecutionCtx } from '$lib/server/api/d1Types';
import { queryAtlasBatch, queryBootstrapPayload } from '$lib/server/api/storeQueries';
import {
  parseContributorsCursor,
  parseDrawingsCursor,
  queryContributorRuns,
  queryHistoryPayload,
  queryTopContributors,
} from '$lib/server/api/storeFeeds';
import { queryGlyphDetailFromDb } from '$lib/server/api/routerDrawings';
import { edgeKey, getEdgeCache, isoCache, rawJson, setIsoCacheEntry } from '$lib/server/api/routerCache';

export const DEFAULT_UPSTREAM = 'https://sinosphere-sans.com';
export const UPSTREAM_UA = 'Mozilla/5.0 (compatible; SinosphereSansSSR/2.0; +https://sinosphere-sans.com)';

const BOOTSTRAP_TTL_MS = 20_000;
const BOOTSTRAP_STALE_MS = 5 * 60_000;
const GLYPH_TTL_MS = 10_000;
const GLYPH_CACHE_MAX = 256;

interface CachedBootstrap { data: BootstrapPayload; expiresAt: number; staleUntil: number }
interface CachedGlyph { status: number; glyph: GlyphDetail | null; expiresAt: number }

const bootstrapCache = new Map<string, CachedBootstrap>();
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

const EMPTY_BOOTSTRAP: BootstrapPayload = {
  ok: true,
  stats: {
    totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0, onlineNow: 0,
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
    locals.bootstrapPromise = fetchBootstrapCached(locals.upstreamOrigin, locals.db, locals.ctx);
  }
  return locals.bootstrapPromise;
}

export async function fetchBootstrapCached(
  origin: string,
  db?: D1Database | null,
  ctx?: ExecutionCtx | null
): Promise<BootstrapPayload> {
  const cacheKey = db ? '__d1__' : origin;
  const now = Date.now();
  const hit = bootstrapCache.get(cacheKey);
  if (hit && now < hit.expiresAt) return hit.data;

  const refresh = async (): Promise<BootstrapPayload> => {
    try {
      const data = db
        ? await queryBootstrapPayload(db)
        : (await upstreamFetchJson<BootstrapPayload>(origin, '/api/bootstrap', { timeoutMs: 7000 })).data;
      if (data?.ok) {
        const ts = Date.now();
        bootstrapCache.set(cacheKey, { data, expiresAt: ts + BOOTSTRAP_TTL_MS, staleUntil: ts + BOOTSTRAP_STALE_MS });
        if (db) {
          const body = JSON.stringify(data);
          setIsoCacheEntry('/api/bootstrap', body, 30000);
          const edge = getEdgeCache();
          if (edge && ctx?.waitUntil) {
            ctx.waitUntil(edge.put(edgeKey('/api/bootstrap'), rawJson(body, 200, { 'Cache-Control': 'public, max-age=30' })));
          }
        }
        return data;
      }
      return hit?.data || EMPTY_BOOTSTRAP;
    } catch {
      return hit?.data || EMPTY_BOOTSTRAP;
    }
  };

  if (hit && now < hit.staleUntil && ctx?.waitUntil) {
    ctx.waitUntil(refresh().catch(() => {}));
    return hit.data;
  }

  if (db) {
    const edge = getEdgeCache();
    if (edge) {
      try {
        const edgeHit = await edge.match(edgeKey('/api/bootstrap'));
        if (edgeHit) {
          const data = (await edgeHit.json().catch(() => null)) as BootstrapPayload | null;
          if (data?.ok) {
            const ts = Date.now();
            bootstrapCache.set(cacheKey, { data, expiresAt: ts + BOOTSTRAP_TTL_MS, staleUntil: ts + BOOTSTRAP_STALE_MS });
            return data;
          }
        }
      } catch { /* ignore edge read failure */ }
    }
  }

  return refresh();
}

export async function fetchAtlasBatch(
  origin: string,
  ids: string[],
  db?: D1Database | null
): Promise<Record<string, AtlasEntry>> {
  const clean = Array.from(new Set(ids.filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id)))).slice(0, 180);
  if (clean.length === 0) return {};
  if (db) {
    try {
      return (await queryAtlasBatch(db, clean)).atlas;
    } catch {
      try {
        return (await queryAtlasBatch(db, clean)).atlas;
      } catch {
        return {};
      }
    }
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
            setIsoCacheEntry(apiPath, body, 8000);
            return { status: 200, glyph: projectGlyphDetail(parsed.glyph) };
          }
        }
      } catch { /* ignore edge read failure */ }
    }

    let raw: GlyphDetail | null = null;
    try {
      raw = await queryGlyphDetailFromDb(db, glyphId, ctx ?? null);
    } catch {
      try {
        await new Promise((r) => setTimeout(r, 120));
        raw = await queryGlyphDetailFromDb(db, glyphId, ctx ?? null);
      } catch {
        if (isoHit?.body) {
          try {
            const parsed = JSON.parse(isoHit.body) as { ok?: boolean; glyph?: GlyphDetail };
            if (parsed?.ok && parsed.glyph) return { status: 200, glyph: projectGlyphDetail(parsed.glyph) };
          } catch { /* ignore */ }
        }
        return { status: 200, glyph: null };
      }
    }
    const projected = projectGlyphDetail(raw);
    const status = raw ? 200 : 404;
    if (raw) {
      const body = JSON.stringify({ ok: true, glyph: raw });
      setIsoCacheEntry(apiPath, body, 8000);
      if (edge && ctx?.waitUntil) {
        ctx.waitUntil(edge.put(edgeKey(apiPath), rawJson(body, 200, { 'Cache-Control': 'public, max-age=10' })));
      }
    }
    return { status, glyph: projected };
  }

  const key = `${origin}|${glyphId}`;
  const hit = glyphCache.get(key);
  if (hit && Date.now() < hit.expiresAt) return { status: hit.status, glyph: hit.glyph };
  const res = await upstreamFetchJson<{ ok?: boolean; glyph?: GlyphDetail }>(
    origin, `/api/glyphs/${encodeURIComponent(glyphId)}`, { timeoutMs: 6000 }
  );
  const glyph = res.ok && res.data?.ok && res.data.glyph ? projectGlyphDetail(res.data.glyph) : null;
  if (glyph) storeGlyphCache(key, res.status, glyph);
  return { status: res.status, glyph };
}

export interface HistoryPayload { ok: boolean; runs: DrawingRun[]; nextCursor: string | null; hasMore: boolean }
export interface ContributorsPayload { ok: boolean; contributors: ContributorEntry[]; totalContributors: number; nextCursor: string | null; hasMore: boolean }
export interface ContributorRunsPayload { ok: boolean; contributor: ContributorEntry | null; runs: DrawingRun[]; nextCursor: string | null; hasMore: boolean }

export async function fetchHistoryPage(origin: string, cursor?: string | null, db?: D1Database | null): Promise<HistoryPayload> {
  if (db) {
    const parsed = cursor ? parseDrawingsCursor(cursor) : null;
    if (cursor && !parsed) return { ok: false, runs: [], nextCursor: null, hasMore: false };
    return await queryHistoryPayload(db, { cursor: parsed });
  }
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await upstreamFetchJson<HistoryPayload>(origin, `/api/history${qs}`, { timeoutMs: 6000 });
  return res.ok && res.data?.ok ? res.data : { ok: false, runs: [], nextCursor: null, hasMore: false };
}

export async function fetchContributorsPage(origin: string, cursor?: string | null, db?: D1Database | null): Promise<ContributorsPayload> {
  if (db) {
    const parsed = cursor ? parseContributorsCursor(cursor) : null;
    if (cursor && !parsed) return { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
    return await queryTopContributors(db, { cursor: parsed, limit: 50 });
  }
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
  const res = await upstreamFetchJson<ContributorsPayload>(origin, `/api/contributors${qs}`, { timeoutMs: 6000 });
  return res.ok && res.data?.ok ? res.data : { ok: false, contributors: [], totalContributors: 0, nextCursor: null, hasMore: false };
}

export async function fetchContributorRunsPage(
  origin: string,
  ownerId: string,
  cursor?: string | null,
  db?: D1Database | null
): Promise<{ status: number; payload: ContributorRunsPayload | null }> {
  if (db) {
    const parsed = cursor ? parseDrawingsCursor(cursor) : null;
    if (cursor && !parsed) return { status: 400, payload: null };
    const data = await queryContributorRuns(db, ownerId, { cursor: parsed });
    if (!data) return { status: 404, payload: null };
    return { status: 200, payload: { ok: true, contributor: data.contributor ?? null, runs: data.runs, nextCursor: data.nextCursor, hasMore: data.hasMore } };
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
    const row = await db.prepare('SELECT id, to_name, from_name, body, paper, ink, dir, seal, views, created_at FROM letters WHERE id = ?').bind(id).first<D1LetterRow>();
    if (!row) return { status: 404, letter: null };
    return {
      status: 200,
      letter: {
        id: row.id, text: row.body || '', to: row.to_name || '', from: row.from_name || '',
        paper: row.paper || 'washi', ink: row.ink || 'sumi', dir: row.dir === 'v' ? 'v' : 'h',
        seal: row.seal || 'gong', colorByOrder: row.ink === 'order', views: Number(row.views) || 0, createdAt: row.created_at || undefined,
      },
    };
  }
  const res = await upstreamFetchJson<{ ok?: boolean; letter?: LetterData }>(origin, `/api/letters/${encodeURIComponent(id)}`, { timeoutMs: 6000 });
  return { status: res.status, letter: res.ok && res.data?.ok && res.data.letter ? res.data.letter : null };
}
