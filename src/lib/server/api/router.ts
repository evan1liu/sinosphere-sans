import { ARRIVAL_KIND_SET, REFERRER_BUCKETS, REFERRER_BUCKET_SET, classifyReferrerBucket } from '$lib/domain/arrivalMetrics';
import type { ExecutionCtx, WorkerEnv } from './d1Types';
import { runAdminImport } from './import';
import { queryAtlasBatch, queryBootstrapPayload, queryFontPack } from './storeQueries';
import {
  parseContributorsCursor,
  parseDrawingsCursor,
  queryContributorRank,
  queryContributorRuns,
  queryHistoryPayload,
  queryTopContributors,
} from './storeFeeds';
import { handleTelemetryBatch, queryDailyMetrics, recordApiTelemetry } from './telemetry';
import { handleDrawingsPost, handleGlyphGet, handleLetterGet, handleLettersPost } from './routerDrawings';
import {
  CORS_HEADERS,
  bumpMetric,
  cachedJson,
  checkAnonRateLimit,
  cleanOptAnon,
  constantTimeEqual,
  edgeKey,
  getEdgeCache,
  isoCache,
  jsonRes,
  parseCookieUid,
  resetWorkerCachesForTest,
  resolveAnonId,
  setLiveStatsCache,
  uidCookie,
} from './routerCache';

export { resetWorkerCachesForTest };

const TRACKED_EVENTS = new Set(['replay_share']);
const nowMs = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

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

  if (pathname === '/api/bootstrap' && isRead) {
    return await cachedJson('/api/bootstrap', { isoTtlMs: 30000, edgeTtlSec: 30, swrSec: 300 }, ctx, () => queryBootstrapPayload(db));
  }
  if (pathname === '/api/atlas' && isRead) {
    const ids = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (ids.length === 0) return jsonRes({ ok: true, atlas: {} });
    return jsonRes(await queryAtlasBatch(db, ids), 200, { 'Cache-Control': 'public, max-age=15, stale-while-revalidate=60' });
  }
  if (pathname === '/api/font-pack' && isRead) {
    if (method === 'GET' && url.searchParams.get('download') === '1') {
      const track = bumpMetric(db, 'font_downloads').catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(track); else await track;
    }
    return await cachedJson('/api/font-pack', { isoTtlMs: 30000, edgeTtlSec: 60, swrSec: 300 }, ctx, () => queryFontPack(db));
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
      const nowIso = new Date().toISOString();
      const sql = `INSERT INTO site_metrics (key, count, updated_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`;
      await db.batch([db.prepare(sql).bind(arrivalKey, nowIso), db.prepare(sql).bind(`ref_${refBucket}`, nowIso), db.prepare(sql).bind(body.returning ? 'visitor_returning' : 'visitor_new', nowIso)]);
      return jsonRes({ ok: true });
    }
    if (!body.event || !TRACKED_EVENTS.has(body.event)) return jsonRes({ ok: false, error: 'Unknown event.' }, 400);
    await bumpMetric(db, body.event);
    return jsonRes({ ok: true });
  }
  if (pathname.startsWith('/api/glyphs/') && isRead) {
    return handleGlyphGet(db, decodeURIComponent(pathname.slice('/api/glyphs/'.length)), ctx);
  }
  if (pathname === '/api/history' && isRead) {
    const rawCursor = url.searchParams.get('cursor'), rawLimit = url.searchParams.get('limit');
    if (!rawCursor && !rawLimit) return await cachedJson('/api/history', { isoTtlMs: 15000, edgeTtlSec: 20, swrSec: 60 }, ctx, () => queryHistoryPayload(db));
    const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 25;
    return jsonRes(await queryHistoryPayload(db, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 25 }), 200, { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=120' });
  }
  if (pathname === '/api/contributors' && isRead) {
    const rawCursor = url.searchParams.get('cursor'), rawLimit = url.searchParams.get('limit');
    if (!rawCursor && !rawLimit) return await cachedJson('/api/contributors', { isoTtlMs: 20000, edgeTtlSec: 30, swrSec: 60 }, ctx, () => queryTopContributors(db, { limit: 50 }));
    const cursor = rawCursor ? parseContributorsCursor(rawCursor) : null;
    if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
    return jsonRes(await queryTopContributors(db, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 50 }), 200, { 'Cache-Control': 'public, max-age=20, stale-while-revalidate=60' });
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
    const data = await queryContributorRuns(db, ownerId, { cursor, limit: Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 20 });
    if (!data) return jsonRes({ ok: false, error: 'Contributor not found.' }, 404);
    return jsonRes(data, 200, { 'Cache-Control': cursor ? 'public, max-age=30, stale-while-revalidate=120' : 'public, max-age=10, stale-while-revalidate=30' });
  }
  if (pathname === '/api/drawings' && method === 'POST') return handleDrawingsPost(request, db, ctx);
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
    const result = await runAdminImport(db, await request.json().catch(() => null));
    if (!result) return jsonRes({ ok: false, error: 'Unsupported import mode.' }, 400);
    isoCache.clear(); setLiveStatsCache(null);
    const edge = getEdgeCache();
    if (edge && ctx?.waitUntil) {
      const updatedIds = Array.isArray(result.updatedGlyphIds) ? (result.updatedGlyphIds as string[]) : [];
      ctx.waitUntil(Promise.all([edge.delete(edgeKey('/api/bootstrap')), edge.delete(edgeKey('/api/history')), ...updatedIds.slice(0, 60).map((gid) => edge.delete(edgeKey(`/api/glyphs/${encodeURIComponent(gid)}`)))] ));
    }
    return jsonRes(result);
  }
  return jsonRes({ ok: false, error: 'Not found.' }, 404);
}
