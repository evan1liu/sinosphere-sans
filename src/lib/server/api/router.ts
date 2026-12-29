import { ARRIVAL_KIND_SET, REFERRER_BUCKETS, REFERRER_BUCKET_SET, classifyReferrerBucket } from '$lib/domain/arrivalMetrics';
import { FONT_PACK_KEY } from '$lib/domain/fontParts';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import { etagMatchesHeader } from '$lib/server/fontServe';
import { mergeAtlasMap } from '$lib/state/statsMerge';
import type { RegionId } from '$lib/types';
import { isBinaryWriteEnabled, setDbBinaryWrites, type D1Database, type ExecutionCtx, type R2Bucket, type WorkerEnv } from './d1Types';
import { runAdminImport } from './import';
import {
  FONT_PACK_PAGE_SIZE,
  createFontPackJsonStream,
  queryAtlasBatch,
  queryFontPackPage,
} from './storeQueries';
import {
  normalizeGlyphDrawingsRegion,
  parseContributorsCursor,
  parseDrawingsCursor,
  queryContributorRank,
  queryContributorRuns,
  queryGlyphDrawings,
  queryHistoryPayload,
  queryTopContributors,
} from './storeFeeds';
import { handleTelemetryBatch, queryDailyMetrics, recordApiTelemetry, writeAePoint } from './telemetry';
import {
  handleDrawingsBatchPost,
  handleDrawingsPost,
  handleGlyphGet,
  handleGlyphStrokeOrderGet,
  handleLetterGet,
  handleLettersPost,
} from './routerDrawings';
import {
  CORS_HEADERS,
  bumpMetric,
  cachedJson,
  checkAnonRateLimit,
  cleanOptAnon,
  computeBootstrapViaR2,
  constantTimeEqual,
  edgeKey,
  getCachedAtlasEntry,
  getEdgeCache,
  isoCache,
  jsonRes,
  parseCookieUid,
  recordSiteMetricsBuffered,
  resetWorkerCachesForTest,
  resolveAnonId,
  setCachedAtlasEntries,
  setLiveStatsCache,
  uidCookie,
} from './routerCache';

export { resetWorkerCachesForTest };

const TRACKED_EVENTS = new Set(['replay_share']);
const nowMs = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

/**
 * Memory-bounded handler for `GET/HEAD /api/font-pack`:
 * zero-copy R2 stream of `font-pack.json` -> pull-based keyset-paginated D1 fallback (never `isoCache`).
 */
async function handleFontPackRequest(
  request: Request,
  db: D1Database,
  bucket: R2Bucket | null | undefined,
  ctx: ExecutionCtx | null,
  method: string,
  trackDownload: boolean
): Promise<Response> {
  if (method === 'GET' && trackDownload) {
    const track = bumpMetric(db, 'font_downloads').catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(track);
    else await track;
  }

  const makeHeaders = (xCache: string, obj?: { etag?: string; httpEtag?: string; uploaded?: Date; size?: number }, withLength = false): Headers => {
    const h = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-cache',
      'X-Cache': xCache,
      ...CORS_HEADERS,
    });
    const etag = obj?.httpEtag || (obj?.etag ? `"${obj.etag}"` : '');
    if (etag) h.set('ETag', etag);
    if (obj?.uploaded instanceof Date) h.set('Last-Modified', obj.uploaded.toUTCString());
    if (withLength && typeof obj?.size === 'number') h.set('Content-Length', String(obj.size));
    return h;
  };

  if (bucket) {
    const ifNoneMatch = request.headers.get('if-none-match');
    try {
      let r2Missing = false;
      if (method === 'HEAD' || ifNoneMatch) {
        const head = await bucket.head(FONT_PACK_KEY);
        if (!head) {
          r2Missing = true;
        } else if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
          return new Response(null, { status: 304, headers: makeHeaders('R2-HIT', head) });
        } else if (method === 'HEAD') {
          return new Response(null, { status: 200, headers: makeHeaders('R2-HIT', head, true) });
        }
      }
      if (method !== 'HEAD' && !r2Missing) {
        const obj = await bucket.get(FONT_PACK_KEY);
        if (obj) return new Response(obj.body, { status: 200, headers: makeHeaders('R2-HIT', obj, true) });
      }
    } catch { /* non-fatal R2 failure; fall through to streaming D1 */ }
  }

  if (method === 'HEAD') return new Response(null, { status: 200, headers: makeHeaders('BYPASS') });
  const firstPage = await queryFontPackPage(db, { cursor: null, pageSize: FONT_PACK_PAGE_SIZE });
  return new Response(createFontPackJsonStream(db, firstPage, FONT_PACK_PAGE_SIZE), {
    status: 200,
    headers: makeHeaders('BYPASS'),
  });
}

function resolveGlyphSubrouteParam(
  pathname: string,
  suffix: string
): { ok: true; meta: NonNullable<ReturnType<typeof resolveGlyphParam>> } | { ok: false; response: Response } {
  const rawTail = pathname.slice('/api/glyphs/'.length);
  if (rawTail.length <= suffix.length) return { ok: false, response: jsonRes({ ok: false, error: 'Invalid glyph.' }, 400) };
  const rawGlyphSeg = rawTail.slice(0, -suffix.length);
  if (!rawGlyphSeg || rawGlyphSeg.includes('/')) return { ok: false, response: jsonRes({ ok: false, error: 'Invalid glyph.' }, 400) };
  let decodedGlyph = '';
  try {
    decodedGlyph = decodeURIComponent(rawGlyphSeg).trim();
  } catch {
    return { ok: false, response: jsonRes({ ok: false, error: 'Invalid glyph.' }, 400) };
  }
  const isHexId = /^U\+[0-9A-F]{4,6}$/i.test(decodedGlyph);
  if (!decodedGlyph || decodedGlyph.includes('/') || (!isHexId && Array.from(decodedGlyph).length !== 1)) {
    return { ok: false, response: jsonRes({ ok: false, error: 'Invalid glyph.' }, 400) };
  }
  const meta = resolveGlyphParam(decodedGlyph);
  if (!meta) return { ok: false, response: jsonRes({ ok: false, error: 'Unknown glyph.' }, 404) };
  return { ok: true, meta };
}

export async function handleApiRequest(request: Request, env: WorkerEnv, ctx: ExecutionCtx | null = null): Promise<Response> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const startedAt = nowMs();
  let response: Response;
  try {
    response = await routeApiRequest(request, env, ctx, url, pathname, method);
  } catch (err) {
    console.error(`Worker error on ${method} ${pathname}:`, (err as Error)?.message || err);
    response = jsonRes({ ok: false, error: 'Internal server error.' }, 500);
  }
  recordApiTelemetry(request, env, ctx, {
    route: pathname,
    status: response.status,
    durationMs: Math.max(0, nowMs() - startedAt),
    cache: response.headers.get('X-Cache') || '',
  });
  const headers = new Headers(response.headers);
  if (env.DB) headers.set('X-Sinosphere-Backend', 'sveltekit-d1');
  if (method === 'HEAD') {
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (env.DB) {
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return response;
}

async function routeApiRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null,
  url: URL,
  pathname: string,
  method: string
): Promise<Response> {
  const isRead = method === 'GET' || method === 'HEAD';
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
  if (pathname === '/api/health' && isRead) return jsonRes({ ok: true, service: 'sinosphere-sans', runtime: 'cloudflare-workers-d1' });
  if (pathname === '/api/telemetry' && method === 'POST') return await handleTelemetryBatch(request, env, ctx);
  const db = env.DB;
  if (!db) return jsonRes({ ok: false, error: 'Database unavailable.' }, 503);
  const phraseDb = env.PHRASE_DB ?? db;
  const binaryWrites = isBinaryWriteEnabled(env);
  setDbBinaryWrites(db, binaryWrites);

  if (pathname === '/api/bootstrap' && isRead) {
    return await cachedJson('/api/bootstrap', { isoTtlMs: 30000, edgeTtlSec: 30, swrSec: 300 }, ctx, () =>
      computeBootstrapViaR2(db, ctx, env.FONT_BUCKET)
    );
  }
  if (pathname === '/api/atlas' && isRead) {
    const clean = Array.from(
      new Set(
        (url.searchParams.get('ids') || '')
          .split(',')
          .map((s) => s.trim())
          .filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id))
      )
    ).slice(0, 240);
    if (clean.length === 0) return jsonRes({ ok: true, atlas: {} }, 200, { 'Cache-Control': 'private, no-cache' });

    const cached: Record<string, import('$lib/types').AtlasEntry> = {};
    const missing: string[] = [];
    for (const id of clean) {
      const hit = getCachedAtlasEntry(id, false);
      if (hit) cached[id] = hit;
      else missing.push(id);
    }
    if (missing.length === 0) {
      return jsonRes({ ok: true, atlas: cached }, 200, {
        'Cache-Control': 'private, no-cache',
        'X-Cache': 'ISO-HIT',
      });
    }
    const cachePath = `/api/atlas?ids=${[...missing].sort().join(',')}`;
    try {
      const res = await cachedJson(cachePath, { isoTtlMs: 30000, edgeTtlSec: 60, swrSec: 300 }, ctx, async () => {
        const fetched = await queryAtlasBatch(db, missing);
        setCachedAtlasEntries(fetched.atlas);
        return fetched;
      });
      if (Object.keys(cached).length === 0) return res;
      const body = (await res.json()) as { ok?: boolean; atlas?: Record<string, import('$lib/types').AtlasEntry> };
      return jsonRes(
        { ok: true, atlas: mergeAtlasMap(cached, body.atlas) },
        200,
        {
          'Cache-Control': res.headers.get('Cache-Control') || 'private, no-cache',
          'X-Cache': res.headers.get('X-Cache') || 'MISS',
        }
      );
    } catch (err) {
      // Fallback to stale per-glyph isolate cache instead of returning 500 under transient D1 overload
      let recovered = false;
      for (const id of missing) {
        const stale = getCachedAtlasEntry(id, true);
        if (stale) { cached[id] = stale; recovered = true; }
      }
      if (recovered || Object.keys(cached).length > 0) {
        return jsonRes({ ok: true, atlas: cached }, 200, { 'Cache-Control': 'no-store', 'X-Cache': 'ISO-STALE-FALLBACK' });
      }
      throw err;
    }
  }
  if (pathname === '/api/font-pack' && isRead) {
    return await handleFontPackRequest(
      request,
      db,
      env.FONT_BUCKET,
      ctx,
      method,
      url.searchParams.get('download') === '1'
    );
  }
  if (pathname === '/api/letters' && method === 'POST') return handleLettersPost(request, db, env, url);
  if (pathname.startsWith('/api/letters/') && isRead) return handleLetterGet(db, pathname.slice('/api/letters/'.length), ctx, method === 'HEAD');

  if (pathname === '/api/metrics' && isRead) {
    const rawDays = url.searchParams.get('days');
    const [[mRes, lRes], daily] = await Promise.all([
      db.batch([db.prepare('SELECT key, count FROM site_metrics'), db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(views), 0) AS views FROM letters')]),
      queryDailyMetrics(db, rawDays ? Number.parseInt(rawDays, 10) : 14),
    ]);
    const map = Object.fromEntries(((mRes.results || []) as Array<{ key: string; count: number }>).map((r) => [r.key, Number(r.count) || 0]));
    const lRow = (lRes.results?.[0] || {}) as { total?: number; views?: number };
    const referrers = Object.fromEntries(REFERRER_BUCKETS.map((b) => [b, map[`ref_${b}`] || 0]));
    return jsonRes({
      ok: true,
      metrics: {
        lettersCreated: Number(lRow.total) || map.letters_created || 0, letterViews: Number(lRow.views) || map.letter_views || 0,
        fontDownloads: map.font_downloads || 0, replayShares: map.replay_share || 0,
        arrivals: { home: map.arrival_home || 0, char: map.arrival_char || 0, replay: map.arrival_replay || 0, letter: map.arrival_letter || 0, contributor: map.arrival_contributor || 0 },
        referrers, visitors: { new: map.visitor_new || 0, returning: map.visitor_returning || 0 }, daily,
      },
    }, 200, { 'Cache-Control': 'no-store' });
  }
  if (pathname === '/api/metrics/event' && method === 'POST') {
    if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
    const body = ((await request.json().catch(() => null)) || {}) as { event?: string; arrival?: string; referrer?: string; returning?: boolean };
    if (body.event === 'arrival') {
      const arrivalKey = ARRIVAL_KIND_SET.has(String(body.arrival || '')) ? String(body.arrival) : 'arrival_home';
      const refBucket = REFERRER_BUCKET_SET.has(String(body.referrer || '')) ? String(body.referrer) : classifyReferrerBucket(body.referrer, url.hostname);
      const visitorKey = body.returning ? 'visitor_returning' : 'visitor_new';
      writeAePoint(env, {
        indexes: ['ev:arrival'],
        blobs: ['arrival', arrivalKey, refBucket, visitorKey],
        doubles: [1],
      });
      await recordSiteMetricsBuffered(db, [arrivalKey, `ref_${refBucket}`, visitorKey], ctx);
      return jsonRes({ ok: true });
    }
    if (!body.event || !TRACKED_EVENTS.has(body.event)) return jsonRes({ ok: false, error: 'Unknown event.' }, 400);
    writeAePoint(env, { indexes: [`ev:${body.event}`], blobs: ['metric', body.event], doubles: [1] });
    await recordSiteMetricsBuffered(db, [body.event], ctx);
    return jsonRes({ ok: true });
  }
  if (pathname.startsWith('/api/glyphs/') && pathname.endsWith('/drawings') && isRead) {
    const resolved = resolveGlyphSubrouteParam(pathname, '/drawings');
    if (!resolved.ok) return resolved.response;
    const { meta } = resolved;

    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);

    const rawRegion = url.searchParams.get('region');
    let region: RegionId | null = null;
    if (rawRegion !== null && rawRegion.trim() !== '' && rawRegion.trim().toLowerCase() !== 'all') {
      region = normalizeGlyphDrawingsRegion(rawRegion);
      if (!region) return jsonRes({ ok: false, error: 'Invalid region.' }, 400);
    }

    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 24;
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(48, parsedLimit)) : 24;
    const payload = await queryGlyphDrawings(db, meta.id, { cursor, region, limit });
    return jsonRes(payload, 200, { 'Cache-Control': 'private, no-cache' });
  }
  if (pathname.startsWith('/api/glyphs/') && pathname.endsWith('/stroke-order') && isRead) {
    const resolved = resolveGlyphSubrouteParam(pathname, '/stroke-order');
    if (!resolved.ok) return resolved.response;
    const rawStrokes = (url.searchParams.get('strokes') || '').trim();
    if (!/^\d{1,3}$/.test(rawStrokes)) return jsonRes({ ok: false, error: 'Invalid stroke count.' }, 400);
    const strokes = Number.parseInt(rawStrokes, 10);
    if (!Number.isInteger(strokes) || strokes < 1 || strokes > 96) {
      return jsonRes({ ok: false, error: 'Invalid stroke count.' }, 400);
    }
    return handleGlyphStrokeOrderGet(db, resolved.meta.id, strokes, ctx);
  }
  if (pathname.startsWith('/api/glyphs/') && isRead) {
    return handleGlyphGet(db, decodeURIComponent(pathname.slice('/api/glyphs/'.length)), ctx, binaryWrites);
  }
  if (pathname === '/api/history' && isRead) {
    const rawCursor = url.searchParams.get('cursor'), rawLimit = url.searchParams.get('limit');
    if (!rawCursor && !rawLimit) return await cachedJson('/api/history', { isoTtlMs: 25000, edgeTtlSec: 30, swrSec: 120 }, ctx, () => queryHistoryPayload(db, { phraseDb }));
    const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 25;
    return jsonRes(await queryHistoryPayload(db, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 25, phraseDb }), 200, { 'Cache-Control': 'private, no-cache' });
  }
  if (pathname === '/api/contributors' && isRead) {
    const rawCursor = url.searchParams.get('cursor'), rawLimit = url.searchParams.get('limit');
    if (!rawCursor && !rawLimit) return await cachedJson('/api/contributors', { isoTtlMs: 45000, edgeTtlSec: 60, swrSec: 180 }, ctx, () => queryTopContributors(db, { limit: 50 }));
    const cursor = rawCursor ? parseContributorsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
    return jsonRes(await queryTopContributors(db, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 50 }), 200, { 'Cache-Control': 'private, no-cache' });
  }
  if (pathname === '/api/identity' && isRead) {
    const resolved = await resolveAnonId(db, request, url.searchParams.get('anonId') || '', url.searchParams.get('force') === '1');
    return jsonRes({ ok: true, anonId: resolved, ownerId: `anon_${resolved}` }, 200, { 'Cache-Control': 'no-store', ...uidCookie(resolved, request) });
  }
  if (pathname === '/api/rank' && isRead) {
    const cookieUid = parseCookieUid(request);
    let ownerId = String(url.searchParams.get('ownerId') || '').trim();
    if (!ownerId && cookieUid) ownerId = `anon_${cookieUid}`;
    if (!ownerId || ownerId.length > 64) return jsonRes({ ok: false, error: 'Invalid contributor.' }, 400);
    let res = await queryContributorRank(db, ownerId), resolvedOwnerId = ownerId, recovered = false;
    if (!res.ranked && cookieUid && `anon_${cookieUid}` !== ownerId) {
      const ckRes = await queryContributorRank(db, `anon_${cookieUid}`);
      if (ckRes.ranked) { res = ckRes; resolvedOwnerId = `anon_${cookieUid}`; recovered = true; }
    }
    const resolvedAnonId = resolvedOwnerId.startsWith('anon_') ? cleanOptAnon(resolvedOwnerId.slice(5)) : null;
    return jsonRes(recovered ? { ...res, resolvedOwnerId, ...(resolvedAnonId ? { resolvedAnonId } : {}) } : res, 200, { 'Cache-Control': 'no-store', ...(resolvedAnonId ? uidCookie(resolvedAnonId, request) : {}) });
  }
  if (pathname.startsWith('/api/contributors/') && isRead) {
    const rawTail = pathname.slice('/api/contributors/'.length);
    const ownerId = decodeURIComponent(rawTail.endsWith('/runs') ? rawTail.slice(0, -5) : rawTail);
    if (!ownerId || ownerId.length > 64 || ownerId.includes('/')) return jsonRes({ ok: false, error: 'Invalid contributor.' }, 400);
    const rawCursor = url.searchParams.get('cursor');
    const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 20;
    const data = await queryContributorRuns(db, ownerId, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 20, phraseDb });
    if (!data) return jsonRes({ ok: false, error: 'Contributor not found.' }, 404);
    return jsonRes(data, 200, { 'Cache-Control': 'private, no-cache' });
  }
  if (pathname === '/api/drawings/batch' && method === 'POST') return handleDrawingsBatchPost(request, db, ctx, binaryWrites);
  if (pathname === '/api/drawings' && method === 'POST') return handleDrawingsPost(request, db, ctx, binaryWrites);
  if (pathname === '/api/contributor-name' && method === 'POST') {
    if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
    const { anonId, displayName } = ((await request.json().catch(() => null)) || {}) as { anonId?: string; displayName?: string };
    const cleanedAnon = await resolveAnonId(db, request, anonId);
    const cleanedName = String(displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
    if (!cleanOptAnon(cleanedAnon) || !cleanedName) return jsonRes({ ok: false, error: 'Valid nickname required.' }, 400);
    const anonKey = `anon_${cleanedAnon}`;
    const nowIso = new Date().toISOString();
    await db.batch([
      db.prepare(`INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, 0, 'other', 0, ?) ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, is_anonymous = 0, updated_at = excluded.updated_at`).bind(anonKey, cleanedName, nowIso),
      db.prepare('UPDATE drawings SET contributor_name = ? WHERE owner_id = ?').bind(cleanedName, anonKey),
    ]);
    isoCache.delete('/api/contributors'); isoCache.delete('/api/history');
    return jsonRes({ ok: true, displayName: cleanedName, anonId: cleanedAnon }, 200, uidCookie(cleanedAnon, request));
  }
  if (pathname === '/api/admin/import' && method === 'POST') {
    const auth = request.headers.get('authorization') || '';
    const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!constantTimeEqual(supplied, env.ADMIN_IMPORT_TOKEN || '')) return jsonRes({ ok: false, error: 'Unauthorized.' }, 401);
    const result = await runAdminImport(db, await request.json().catch(() => null), binaryWrites);
    if (!result) return jsonRes({ ok: false, error: 'Unsupported import mode.' }, 400);
    isoCache.clear(); setLiveStatsCache(null);
    const edge = getEdgeCache();
    if (edge && ctx?.waitUntil) {
      const updatedIds = Array.isArray(result.updatedGlyphIds) ? (result.updatedGlyphIds as string[]) : [];
      ctx.waitUntil(
        Promise.all([
          edge.delete(edgeKey('/api/bootstrap')),
          edge.delete(edgeKey('/api/history')),
          ...updatedIds.slice(0, 60).map((gid) => edge.delete(edgeKey(`/api/glyphs/${encodeURIComponent(gid)}`))),
        ]).catch(() => {})
      );
    }
    return jsonRes(result);
  }
  return jsonRes({ ok: false, error: 'Not found.' }, 404);
}
