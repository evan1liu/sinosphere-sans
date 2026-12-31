import type { RequestHandler } from './$types';
import { getRelatedGlyphs, lookupMetaMap } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { fetchAtlasBatch } from '$lib/server/upstream';
import {
  edgeKey,
  getCachedAtlasEntry,
  getEdgeCache,
  isRefreshActive,
  isoCache,
  rawJson,
  runWithRefreshLease,
  setIsoCacheEntry,
} from '$lib/server/api/routerCache';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { AtlasEntry, BootstrapPayload, GlyphMeta, RegionalReading } from '$lib/types';

const GLYPH_META_ISO_TTL_MS = 60_000;
const GLYPH_META_STALE_MS = 5 * 60_000;
const GLYPH_META_EDGE_TTL_SEC = 60;
const STATIC_META_CACHE_MAX = 512;
const STATIC_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=86400';

const staticMetaCache = new Map<string, string>();
const parsedIsoBootstrapCache = new WeakMap<object, BootstrapPayload>();

function getWarmIsoBootstrap(): BootstrapPayload | null {
  const hit = isoCache.get('/api/bootstrap');
  if (!hit?.body) return null;
  const cached = parsedIsoBootstrapCache.get(hit);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(hit.body) as BootstrapPayload | null;
    if (parsed?.ok) {
      parsedIsoBootstrapCache.set(hit, parsed);
      return parsed;
    }
  } catch { /* ignore malformed cache body */ }
  return null;
}

function buildCanonicalCachePath(
  rawIds: string[],
  rawChars: string[],
  includeReadings: boolean,
  includeAtlas: boolean,
  includeRelated: boolean
): string {
  const normIds = Array.from(new Set(rawIds.slice(0, 200).map((id) => id.toUpperCase()))).sort();
  const normChars = Array.from(new Set(rawChars.slice(0, 200))).sort();
  const parts: string[] = [];
  if (normIds.length > 0) parts.push(`ids=${encodeURIComponent(normIds.join(','))}`);
  if (normChars.length > 0) parts.push(`chars=${encodeURIComponent(normChars.join(''))}`);
  if (includeReadings) parts.push('r=1');
  if (includeAtlas) parts.push('a=1');
  if (includeRelated) parts.push('rel=1');
  return `/api/glyph-meta?${parts.join('&')}`;
}

function setStaticMetaCache(key: string, body: string): void {
  if (staticMetaCache.size >= STATIC_META_CACHE_MAX && !staticMetaCache.has(key)) {
    const oldest = staticMetaCache.keys().next().value;
    if (oldest !== undefined) staticMetaCache.delete(oldest);
  }
  staticMetaCache.delete(key);
  staticMetaCache.set(key, body);
}

export const GET: RequestHandler = async ({ url, locals }) => {
  const rawIds = (url.searchParams.get('ids') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rawChars = Array.from(url.searchParams.get('chars') || '').filter((c) => c.trim().length > 0);
  const includeReadings = url.searchParams.get('readings') === '1';
  const includeAtlas = url.searchParams.get('atlas') === '1';
  const includeRelated = url.searchParams.get('related') === '1';

  const cachePath = buildCanonicalCachePath(rawIds, rawChars, includeReadings, includeAtlas, includeRelated);

  // Fast path: pure static catalog + Unihan readings (zero D1/R2/bootstrap I/O; cacheable at edge & browser)
  if (!includeAtlas && !includeRelated) {
    const hit = staticMetaCache.get(cachePath);
    if (hit) {
      return rawJson(hit, 200, { 'Cache-Control': STATIC_CACHE_CONTROL, 'X-Cache': 'STATIC-HIT' });
    }
    const { byId, byChar, fullById } = lookupMetaMap(rawIds, rawChars);
    const readingsById: Record<string, RegionalReading[]> = {};
    if (includeReadings) {
      for (const [id, fullMeta] of Object.entries(fullById)) {
        readingsById[id] = getRegionalReadings(fullMeta);
      }
    }
    const body = JSON.stringify({
      ok: true,
      byId,
      byChar,
      ...(includeReadings ? { readingsById } : {}),
    });
    setStaticMetaCache(cachePath, body);
    return rawJson(body, 200, { 'Cache-Control': STATIC_CACHE_CONTROL, 'X-Cache': 'STATIC-MISS' });
  }

  const hasInjectedBootstrap = Boolean(locals.bootstrapPromise);
  const edge = !hasInjectedBootstrap ? getEdgeCache() : null;
  const leaseKey = `gm:${cachePath}`;

  const computeDynamic = async (): Promise<{ body: string; incompleteAtlas: boolean }> => {
    const { byId, byChar, fullById } = lookupMetaMap(rawIds, rawChars);
    const readingsById: Record<string, RegionalReading[]> = {};
    if (includeReadings) {
      for (const [id, fullMeta] of Object.entries(fullById)) {
        readingsById[id] = getRegionalReadings(fullMeta);
      }
    }

    const atlas: Record<string, AtlasEntry> = {};
    const relatedById: Record<string, GlyphMeta[]> = {};
    const relatedAtlas: Record<string, AtlasEntry> = {};
    let incompleteAtlas = false;

    const requestedIds = Object.keys(byId);
    if (requestedIds.length > 0) {
      // Never block /api/glyph-meta on a cold multi-MB R2/D1 bootstrap fetch:
      // reuse an already-injected bootstrapPromise or warm isolate bootstrap if present,
      // otherwise run a direct lightweight PK lookup via fetchAtlasBatch for just the ~12 target IDs.
      const bootstrap = locals.bootstrapPromise
        ? await locals.bootstrapPromise
        : getWarmIsoBootstrap();
      const hasBootstrapCounts = Boolean(bootstrap);
      const counts = bootstrap?.counts || {};
      const relatedIds = new Set<string>();

      if (includeRelated) {
        // Compute up to 12 semantic/structural neighbors per requested glyph (cap to 8 glyphs per request)
        for (const [id, fullMeta] of Object.entries(fullById).slice(0, 8)) {
          const rels = getRelatedGlyphs(fullMeta, counts, 12);
          relatedById[id] = rels;
          for (const rel of rels) relatedIds.add(rel.id);
        }
      }

      const targetIds = new Set<string>();
      if (includeAtlas) for (const id of requestedIds) targetIds.add(id);
      for (const id of relatedIds) targetIds.add(id);

      const resolvedAtlas: Record<string, AtlasEntry> = {};
      const missing: string[] = [];
      for (const id of targetIds) {
        const bootHit = bootstrap?.atlas?.[id];
        const cachedHit = bootHit?.s?.length ? bootHit : getCachedAtlasEntry(id, false);
        const count = counts[id] ?? cachedHit?.n ?? 0;
        if (cachedHit?.s?.length) {
          const merged = mergeAtlasEntry(count > 0 ? { n: count } : undefined, cachedHit);
          if (merged) resolvedAtlas[id] = merged;
        } else if (hasBootstrapCounts) {
          if (count > 0) {
            resolvedAtlas[id] = { n: count };
            missing.push(id);
          }
        } else {
          missing.push(id);
        }
      }

      if (missing.length > 0) {
        const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missing, locals.db, locals.ctx);
        for (const [id, entry] of Object.entries(fetched)) {
          if (entry?.s?.length) {
            const count = counts[id] ?? 0;
            const merged = mergeAtlasEntry(resolvedAtlas[id] ?? (count > 0 ? { n: count } : undefined), entry);
            if (merged) resolvedAtlas[id] = merged;
          }
        }
        incompleteAtlas = hasBootstrapCounts && missing.some((id) => !resolvedAtlas[id]?.s?.length);
      }

      if (includeAtlas) {
        for (const id of requestedIds) {
          if (resolvedAtlas[id]) atlas[id] = resolvedAtlas[id];
        }
      }
      if (includeRelated) {
        for (const id of relatedIds) {
          if (resolvedAtlas[id]) relatedAtlas[id] = resolvedAtlas[id];
        }
      }
    }

    const body = JSON.stringify({
      ok: true,
      byId,
      byChar,
      ...(includeReadings ? { readingsById } : {}),
      ...(includeAtlas ? { atlas } : {}),
      ...(includeRelated ? { relatedById, relatedAtlas } : {}),
    });

    if (!incompleteAtlas && !hasInjectedBootstrap) {
      setIsoCacheEntry(cachePath, body, GLYPH_META_ISO_TTL_MS, GLYPH_META_STALE_MS);
      if (edge && locals.ctx?.waitUntil) {
        locals.ctx.waitUntil(
          edge.put(
            edgeKey(cachePath),
            rawJson(body, 200, { 'Cache-Control': `public, max-age=${GLYPH_META_EDGE_TTL_SEC}` })
          )
        );
      }
    }
    return { body, incompleteAtlas };
  };

  if (!hasInjectedBootstrap) {
    const now = Date.now();
    const isoHit = isoCache.get(cachePath);
    if (isoHit && now < isoHit.expiresAt) {
      return rawJson(isoHit.body, 200, { 'Cache-Control': 'private, no-cache', 'X-Cache': 'ISO-HIT' });
    }
    if (isoHit && now < isoHit.staleUntil) {
      if (locals.ctx?.waitUntil && !isRefreshActive(leaseKey, now)) {
        locals.ctx.waitUntil(runWithRefreshLease(leaseKey, computeDynamic).catch(() => {}));
      }
      return rawJson(isoHit.body, 200, { 'Cache-Control': 'private, no-cache', 'X-Cache': 'ISO-STALE' });
    }
    if (edge) {
      try {
        const edgeHit = await edge.match(edgeKey(cachePath));
        if (edgeHit) {
          const body = await edgeHit.text();
          setIsoCacheEntry(cachePath, body, GLYPH_META_ISO_TTL_MS, GLYPH_META_STALE_MS);
          return rawJson(body, 200, { 'Cache-Control': 'private, no-cache', 'X-Cache': 'EDGE-HIT' });
        }
      } catch { /* ignore edge read failure */ }
    }
  }

  const { body, incompleteAtlas } = await runWithRefreshLease(leaseKey, computeDynamic);
  return rawJson(body, 200, {
    'Cache-Control': incompleteAtlas ? 'no-store' : 'private, no-cache',
    'X-Cache': incompleteAtlas ? 'BYPASS' : 'MISS',
  });
};
