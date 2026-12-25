import { CATALOG_BY_ID } from '../shared/catalog.js';
import { ALGO_VERSION, orderKeyFromArray, recomputeGlyphFromDrawings, validateStrokes } from '../shared/averaging.js';
import { ARRIVAL_KIND_SET, REFERRER_BUCKETS, REFERRER_BUCKET_SET, classifyReferrerBucket } from '../shared/arrivalMetrics.js';
import { computeRegionalShowdown } from '../shared/regionalShowdown.js';
import {
  SITEMAP_PAGE_SIZE,
  buildCharSitemapXml,
  buildCoreSitemapXml,
  buildLlmsTxt,
  buildRobotsTxt,
  buildSitemapIndexXml,
  extractCharPathToken,
  injectDynamicHtmlMeta,
  resolveCatalogToken,
} from './seo.js';
import {
  applyDrawingWithCas,
  deserializeGlyphRow,
  emptyGlyphState,
  parseContributorsCursor,
  parseDrawingsCursor,
  persistHealedGlyph,
  queryAtlasBatch,
  queryBootstrapPayload,
  queryContributorRank,
  queryContributorRuns,
  queryFontPack,
  queryHistoryPayload,
  queryStatsSummary,
  queryTopContributors,
  sanitizeAnonId,
  sanitizeRegion,
  toAtlasEntry,
  toPublicGlyph,
} from './store.js';
import { runAdminImport } from './import.js';
import { handleTelemetryBatch, queryDailyMetrics, recordApiTelemetry } from './telemetry.js';

const CACHE_ORIGIN = 'https://cache.sinosphere.internal/v4';
const ISO_STALE_MS = 10 * 60 * 1000;
const ANON_RATE_WINDOW_MS = 10 * 60 * 1000;
const ANON_RATE_MAX = 150;
const MAX_SITEMAP_CHAR_PAGES = 15;

const anonHitsByIp = new Map();
const isoCache = new Map();
const inFlight = new Map();
let liveStatsCache = null; // { stats, expiresAt }
const LIVE_STATS_TTL_MS = 20000;
let topCharsCache = null; // { chars, expiresAt }
const TOP_CHARS_TTL_MS = 60000;

const normRegionBucket = (r) => (r === 'tw_hk' ? 'tw' : ['cn', 'jp', 'kr', 'tw', 'hk', 'other'].includes(r) ? r : 'other');

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const UID_COOKIE = 'ss_uid';
const VALID_ANON = /^[a-zA-Z0-9_-]{6,48}$/;
const LETTER_ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
const VALID_PAPERS = new Set(['washi', 'lined', 'genko', 'sakura', 'night']);
const VALID_INKS = new Set(['sumi', 'indigo', 'sepia', 'order']);
const VALID_SEALS = new Set(['gong', 'ai', 'fu', 'hua']);
const TRACKED_EVENTS = new Set(['replay_share']);
const makeShortId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => LETTER_ID_CHARS[b % LETTER_ID_CHARS.length]).join('');
const bumpMetric = (db, key, nowIso = new Date().toISOString()) =>
  db.prepare(`INSERT INTO site_metrics (key, count, updated_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`).bind(key, nowIso).run();
const cleanOptAnon = (v) => { const s = String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48); return VALID_ANON.test(s) ? s : null; };
const parseCookieUid = (req) => {
  const hit = String(req.headers.get('cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${UID_COOKIE}=`));
  return hit ? cleanOptAnon(decodeURIComponent(hit.slice(UID_COOKIE.length + 1))) : null;
};
const uidCookie = (id, req) => {
  const clean = cleanOptAnon(id);
  return clean ? { 'Set-Cookie': `${UID_COOKIE}=${encodeURIComponent(clean)}; Path=/; Max-Age=34560000; SameSite=Lax${req?.url?.startsWith('https://') ? '; Secure' : ''}` } : {};
};
async function resolveAnonId(db, req, suppliedRaw, force = false) {
  const sup = cleanOptAnon(suppliedRaw), ck = parseCookieUid(req);
  if (force && sup) return sup;
  if (ck && (!sup || sup === ck)) return ck;
  if (ck && sup && ck !== sup && db) {
    try {
      const rows = (await db.prepare('SELECT id, drawing_count FROM wall_credits WHERE id IN (?, ?)').bind(`anon_${sup}`, `anon_${ck}`).all()).results || [];
      const byId = new Map(rows.map((r) => [r.id, Number(r.drawing_count) || 0]));
      return (byId.get(`anon_${sup}`) || 0) > (byId.get(`anon_${ck}`) || 0) ? sup : ck;
    } catch { return ck; }
  }
  return sup || sanitizeAnonId(suppliedRaw || `g_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`);
}

const jsonRes = (payload, status = 200, headers = {}) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...headers },
  });

const rawJson = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...headers },
  });

const getEdgeCache = () => (typeof caches !== 'undefined' && caches.default ? caches.default : null);
const edgeKey = (path) => new Request(`${CACHE_ORIGIN}${path}`, { method: 'GET' });

function constantTimeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function checkAnonRateLimit(request) {
  const ip =
    String(request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown')
      .split(',')[0]
      .trim() || 'unknown';
  const now = Date.now();
  const recent = (anonHitsByIp.get(ip) || []).filter((ts) => now - ts < ANON_RATE_WINDOW_MS);
  if (recent.length >= ANON_RATE_MAX) {
    anonHitsByIp.set(ip, recent);
    return false;
  }
  recent.push(now);
  anonHitsByIp.set(ip, recent);
  if (anonHitsByIp.size > 4000) {
    for (const [k, list] of anonHitsByIp.entries()) {
      if (!list.length || now - list[list.length - 1] > ANON_RATE_WINDOW_MS) anonHitsByIp.delete(k);
    }
  }
  return true;
}

function setIsoCacheEntry(path, body, isoTtlMs, staleMs = ISO_STALE_MS) {
  const ts = Date.now();
  if (isoCache.size >= 400 && !isoCache.has(path)) {
    isoCache.delete(isoCache.keys().next().value);
  }
  isoCache.delete(path);
  isoCache.set(path, { body, expiresAt: ts + isoTtlMs, staleUntil: ts + staleMs });
}

async function cachedJson(path, { isoTtlMs, edgeTtlSec, swrSec, staleMs = ISO_STALE_MS }, ctx, computeFn) {
  const cc = `public, max-age=${edgeTtlSec}, stale-while-revalidate=${swrSec}`;
  const now = Date.now();
  const isoHit = isoCache.get(path);
  if (isoHit && now < isoHit.expiresAt) {
    return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-HIT' });
  }
  const edge = getEdgeCache();
  const key = edgeKey(path);
  const startRefresh = () => {
    if (!inFlight.has(path)) {
      const pending = (async () => {
        try {
          const body = JSON.stringify(await computeFn());
          setIsoCacheEntry(path, body, isoTtlMs, staleMs);
          if (edge && ctx?.waitUntil) {
            ctx.waitUntil(edge.put(key, rawJson(body, 200, { 'Cache-Control': `public, max-age=${edgeTtlSec}` })));
          }
          return body;
        } finally {
          inFlight.delete(path);
        }
      })();
      inFlight.set(path, pending);
    }
    return inFlight.get(path);
  };
  if (isoHit && now < isoHit.staleUntil) {
    if (!inFlight.has(path)) {
      const bg = startRefresh().catch((err) => {
        console.error(`Background cache refresh failed for ${path}:`, err?.message || err);
      });
      if (ctx?.waitUntil) ctx.waitUntil(bg);
    }
    return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE' });
  }
  if (edge && !inFlight.has(path)) {
    const hit = await edge.match(key);
    if (hit) {
      const body = await hit.text();
      setIsoCacheEntry(path, body, isoTtlMs, staleMs);
      return rawJson(body, 200, { 'Cache-Control': cc, 'X-Cache': 'EDGE-HIT' });
    }
  }
  try {
    return rawJson(await startRefresh(), 200, { 'Cache-Control': cc, 'X-Cache': 'MISS' });
  } catch (err) {
    if (isoHit?.body) {
      console.error(`Cache refresh failed for ${path}, serving stale fallback:`, err?.message || err);
      return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE-FALLBACK' });
    }
    throw err;
  }
}

const nowMs = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

export async function handleApiRequest(request, env, ctx = null) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const startedAt = nowMs();
  let response;
  try {
    response = await routeApiRequest(request, env, ctx, url, pathname, method);
  } catch (err) {
    console.error(`Worker error on ${method} ${pathname}:`, err?.message || err);
    response = jsonRes({ ok: false, error: 'Internal server error.' }, 500);
  }
  recordApiTelemetry(request, env, ctx, {
    route: pathname,
    status: response.status,
    durationMs: Math.max(0, nowMs() - startedAt),
    cache: response.headers.get('X-Cache') || '',
  });
  return response;
}

async function routeApiRequest(request, env, ctx, url, pathname, method) {
    if (method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
    }
    if (pathname === '/api/health' && (method === 'GET' || method === 'HEAD')) {
      return jsonRes({ ok: true, service: 'sinosphere-sans', runtime: 'cloudflare-workers-d1' });
    }
    if (pathname === '/api/bootstrap' && method === 'GET') {
      return await cachedJson('/api/bootstrap', { isoTtlMs: 30000, edgeTtlSec: 30, swrSec: 300 }, ctx, async () => {
        const data = await queryBootstrapPayload(env.DB);
        seedTopCharsFromCounts(data?.counts);
        return data;
      });
    }
    if (pathname === '/api/atlas' && method === 'GET') {
      const raw = new URL(request.url).searchParams.get('ids') || '';
      const ids = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (ids.length === 0) return jsonRes({ ok: true, atlas: {} });
      const data = await queryAtlasBatch(env.DB, ids);
      return jsonRes(data, 200, { 'Cache-Control': 'public, max-age=15, stale-while-revalidate=60' });
    }
    if (pathname === '/api/font-pack' && method === 'GET') {
      if (url.searchParams.get('download') === '1') {
        const track = bumpMetric(env.DB, 'font_downloads').catch(() => {});
        if (ctx?.waitUntil) ctx.waitUntil(track);
        else await track;
      }
      return await cachedJson('/api/font-pack', { isoTtlMs: 30000, edgeTtlSec: 60, swrSec: 300 }, ctx, () =>
        queryFontPack(env.DB)
      );
    }
    if (pathname === '/api/letters' && method === 'POST') {
      if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
      const b = (await request.json().catch(() => null)) || {};
      const body = String(b.text || '').replace(/\r\n?/g, '\n').slice(0, 600);
      if (!body.trim()) return jsonRes({ ok: false, error: 'Letter text is required.' }, 400);
      const toName = String(b.to || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
      const fromName = String(b.from || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
      const paper = VALID_PAPERS.has(b.paper) ? b.paper : 'washi';
      const ink = VALID_INKS.has(b.ink) ? b.ink : 'sumi';
      const dir = b.dir === 'v' ? 'v' : 'h';
      const seal = VALID_SEALS.has(b.seal) ? b.seal : 'gong';
      const effectiveAnon = await resolveAnonId(env.DB, request, b.anonId);
      const nowIso = new Date().toISOString();
      const id = makeShortId();
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO letters (id, owner_id, to_name, from_name, body, paper, ink, dir, seal, views, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)'
        ).bind(id, `anon_${effectiveAnon}`, toName, fromName, body, paper, ink, dir, seal, nowIso),
        env.DB.prepare(
          `INSERT INTO site_metrics (key, count, updated_at) VALUES ('letters_created', 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`
        ).bind(nowIso),
      ]);
      const origin = String(env?.CANONICAL_ORIGIN || url.origin).replace(/\/$/, '');
      return jsonRes({ ok: true, id, url: `${origin}/l/${id}`, anonId: effectiveAnon }, 201, uidCookie(effectiveAnon, request));
    }
    if (pathname.startsWith('/api/letters/') && method === 'GET') {
      const id = decodeURIComponent(pathname.slice('/api/letters/'.length)).trim();
      if (!/^[a-z0-9]{6,16}$/.test(id)) return jsonRes({ ok: false, error: 'Invalid letter link.' }, 400);
      const row = await env.DB.prepare('SELECT id, to_name, from_name, body, paper, ink, dir, seal, views, created_at FROM letters WHERE id = ?').bind(id).first();
      if (!row) return jsonRes({ ok: false, error: 'Letter not found.' }, 404);
      const nowIso = new Date().toISOString();
      const bump = env.DB.batch([
        env.DB.prepare('UPDATE letters SET views = views + 1 WHERE id = ?').bind(id),
        env.DB.prepare(`INSERT INTO site_metrics (key, count, updated_at) VALUES ('letter_views', 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`).bind(nowIso),
      ]).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(bump);
      else await bump;
      return jsonRes({
        ok: true,
        letter: {
          id: row.id, text: row.body, to: row.to_name || '', from: row.from_name || '',
          paper: row.paper || 'washi', ink: row.ink || 'sumi', dir: row.dir === 'v' ? 'v' : 'h',
          seal: row.seal || 'gong', colorByOrder: row.ink === 'order',
          views: (Number(row.views) || 0) + 1, createdAt: row.created_at,
        },
      }, 200, { 'Cache-Control': 'no-store' });
    }
    if (pathname === '/api/metrics' && method === 'GET') {
      const rawDays = url.searchParams.get('days');
      const days = rawDays ? Number.parseInt(rawDays, 10) : 14;
      const [[mRes, lRes], daily] = await Promise.all([
        env.DB.batch([
          env.DB.prepare('SELECT key, count FROM site_metrics'),
          env.DB.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(views), 0) AS views FROM letters'),
        ]),
        queryDailyMetrics(env.DB, days),
      ]);
      const map = Object.fromEntries((mRes.results || []).map((r) => [r.key, Number(r.count) || 0]));
      const lRow = lRes.results?.[0] || {};
      const referrers = Object.fromEntries(REFERRER_BUCKETS.map((b) => [b, map[`ref_${b}`] || 0]));
      return jsonRes({
        ok: true,
        metrics: {
          lettersCreated: Number(lRow.total) || map.letters_created || 0,
          letterViews: Number(lRow.views) || map.letter_views || 0,
          fontDownloads: map.font_downloads || 0,
          replayShares: map.replay_share || 0,
          arrivals: {
            home: map.arrival_home || 0,
            char: map.arrival_char || 0,
            replay: map.arrival_replay || 0,
            letter: map.arrival_letter || 0,
            contributor: map.arrival_contributor || 0,
          },
          referrers,
          visitors: {
            new: map.visitor_new || 0,
            returning: map.visitor_returning || 0,
          },
          daily,
        },
      }, 200, { 'Cache-Control': 'no-store' });
    }
    if (pathname === '/api/telemetry' && method === 'POST') {
      return await handleTelemetryBatch(request, env, ctx);
    }
    if (pathname === '/api/metrics/event' && method === 'POST') {
      if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
      const body = (await request.json().catch(() => null)) || {};
      const { event } = body;
      if (event === 'arrival') {
        const arrivalKey = ARRIVAL_KIND_SET.has(body.arrival) ? body.arrival : 'arrival_home';
        const refBucket = REFERRER_BUCKET_SET.has(body.referrer)
          ? body.referrer
          : classifyReferrerBucket(body.referrer, url.hostname);
        const isReturning = Boolean(body.returning);
        const visitorKey = isReturning ? 'visitor_returning' : 'visitor_new';
        const nowIso = new Date().toISOString();
        const sql = `INSERT INTO site_metrics (key, count, updated_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`;
        await env.DB.batch([
          env.DB.prepare(sql).bind(arrivalKey, nowIso),
          env.DB.prepare(sql).bind(`ref_${refBucket}`, nowIso),
          env.DB.prepare(sql).bind(visitorKey, nowIso),
        ]);
        return jsonRes({ ok: true });
      }
      if (!TRACKED_EVENTS.has(event)) return jsonRes({ ok: false, error: 'Unknown event.' }, 400);
      await bumpMetric(env.DB, event);
      return jsonRes({ ok: true });
    }
    if (pathname.startsWith('/api/glyphs/') && method === 'GET') {
      const glyphId = decodeURIComponent(pathname.slice('/api/glyphs/'.length));
      const meta = CATALOG_BY_ID[glyphId];
      if (!meta) return jsonRes({ ok: false, error: 'Unknown glyph.' }, 404);
      return await cachedJson(`/api/glyphs/${encodeURIComponent(glyphId)}`, { isoTtlMs: 8000, edgeTtlSec: 10, swrSec: 30 }, ctx, async () => {
        const [glyphRes, rawRes] = await env.DB.batch([
          env.DB.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(glyphId),
          env.DB.prepare(
            `SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings
             WHERE glyph_id = ? AND owner_id != 'migrated'
             ORDER BY created_at DESC LIMIT 200`
          ).bind(glyphId),
        ]);
        const row = glyphRes.results?.[0] || null;
        let state = row ? deserializeGlyphRow(row, meta) : emptyGlyphState(meta, null);
        const rawRows = rawRes.results || [];
        if (
          row &&
          (state.algoVersion || 0) < ALGO_VERSION &&
          state.drawingCount >= 2 &&
          rawRows.length >= 2 &&
          rawRows.length >= Math.min(20, Math.ceil(state.drawingCount * 0.5))
        ) {
          const healed = recomputeGlyphFromDrawings(meta, [...rawRows].reverse(), { drawingCount: state.drawingCount });
          if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
            state = healed;
            const persist = persistHealedGlyph(env.DB, healed, row.version).catch((err) => {
              console.error(`Lazy self-heal persist failed for ${glyphId}:`, err?.message || err);
            });
            if (ctx?.waitUntil) ctx.waitUntil(persist);
            else await persist;
          }
        }
        const pub = toPublicGlyph(state);
        if (rawRows.length > 0) {
          pub.regionalShowdown = computeRegionalShowdown(state, rawRows);
        }
        return { ok: true, glyph: pub };
      });
    }
    if (pathname === '/api/history' && method === 'GET') {
      const rawCursor = url.searchParams.get('cursor');
      const rawLimit = url.searchParams.get('limit');
      if (!rawCursor && !rawLimit) {
        return await cachedJson('/api/history', { isoTtlMs: 15000, edgeTtlSec: 20, swrSec: 60 }, ctx, () =>
          queryHistoryPayload(env.DB)
        );
      }
      const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
      if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 25;
      const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 25;
      const data = await queryHistoryPayload(env.DB, { cursor, limit });
      return jsonRes(data, 200, { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=120' });
    }
    if (pathname === '/api/contributors' && method === 'GET') {
      const rawCursor = url.searchParams.get('cursor');
      const rawLimit = url.searchParams.get('limit');
      if (!rawCursor && !rawLimit) {
        return await cachedJson('/api/contributors', { isoTtlMs: 20000, edgeTtlSec: 30, swrSec: 60 }, ctx, () =>
          queryTopContributors(env.DB, { limit: 50 })
        );
      }
      const cursor = rawCursor ? parseContributorsCursor(rawCursor) : null;
      if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
      const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 50;
      const data = await queryTopContributors(env.DB, { cursor, limit });
      return jsonRes(data, 200, { 'Cache-Control': 'public, max-age=20, stale-while-revalidate=60' });
    }
    if (pathname === '/api/identity' && method === 'GET') {
      const resolved = await resolveAnonId(env.DB, request, url.searchParams.get('anonId') || '', url.searchParams.get('force') === '1');
      return jsonRes({ ok: true, anonId: resolved, ownerId: `anon_${resolved}` }, 200, { 'Cache-Control': 'no-store', ...uidCookie(resolved, request) });
    }
    if (pathname === '/api/rank' && method === 'GET') {
      const rawOwnerId = url.searchParams.get('ownerId');
      const cookieUid = parseCookieUid(request);
      let ownerId = typeof rawOwnerId === 'string' ? rawOwnerId.trim() : '';
      if (!ownerId && cookieUid) ownerId = `anon_${cookieUid}`;
      if (!ownerId || ownerId.length > 64) return jsonRes({ ok: false, error: 'Invalid contributor.' }, 400);
      let res = await queryContributorRank(env.DB, ownerId);
      let resolvedOwnerId = ownerId;
      let recovered = false;
      if (!res.ranked && cookieUid && `anon_${cookieUid}` !== ownerId) {
        const ckRes = await queryContributorRank(env.DB, `anon_${cookieUid}`);
        if (ckRes.ranked) { res = ckRes; resolvedOwnerId = `anon_${cookieUid}`; recovered = true; }
      }
      const resolvedAnonId = resolvedOwnerId.startsWith('anon_') ? cleanOptAnon(resolvedOwnerId.slice(5)) : null;
      return jsonRes(
        recovered ? { ...res, resolvedOwnerId, ...(resolvedAnonId ? { resolvedAnonId } : {}) } : res,
        200,
        { 'Cache-Control': 'no-store', ...(resolvedAnonId ? uidCookie(resolvedAnonId, request) : {}) }
      );
    }
    if (pathname.startsWith('/api/contributors/') && method === 'GET') {
      const rawTail = pathname.slice('/api/contributors/'.length);
      const trimmedTail = rawTail.endsWith('/runs') ? rawTail.slice(0, -5) : rawTail;
      const ownerId = decodeURIComponent(trimmedTail);
      if (!ownerId || ownerId.length > 64 || ownerId.includes('/')) {
        return jsonRes({ ok: false, error: 'Invalid contributor.' }, 400);
      }
      const rawCursor = url.searchParams.get('cursor');
      const cursor = rawCursor ? parseDrawingsCursor(rawCursor) : null;
      if (rawCursor && !cursor) return jsonRes({ ok: false, error: 'Invalid cursor.' }, 400);
      const rawLimit = url.searchParams.get('limit');
      const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 20;
      const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(40, parsedLimit)) : 20;
      const data = await queryContributorRuns(env.DB, ownerId, { cursor, limit });
      if (!data) return jsonRes({ ok: false, error: 'Contributor not found.' }, 404);
      const cc = cursor
        ? 'public, max-age=30, stale-while-revalidate=120'
        : 'public, max-age=10, stale-while-revalidate=30';
      return jsonRes(data, 200, { 'Cache-Control': cc });
    }
    if (pathname === '/api/drawings' && method === 'POST') {
      if (!checkAnonRateLimit(request)) {
        return jsonRes({ ok: false, error: 'Too many drawings in a short time. Please pause a moment.' }, 429);
      }
      const { glyphId, strokes, region = 'other', displayName = '', anonId, sessionId = '' } =
        (await request.json().catch(() => null)) || {};
      const meta = CATALOG_BY_ID[glyphId];
      if (!meta) return jsonRes({ ok: false, error: 'Invalid character selected.' }, 400);
      const strokeCheck = validateStrokes(strokes);
      if (!strokeCheck.ok) return jsonRes({ ok: false, error: strokeCheck.reason }, 422);

      const cleanRegion = sanitizeRegion(region);
      const nowIso = new Date().toISOString();
      const effectiveAnon = await resolveAnonId(env.DB, request, anonId);
      const anonKey = `anon_${effectiveAnon}`;
      const cleanSessionId = String(sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
      const trimmedName = String(displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 48);
      const publicName = trimmedName || 'Anonymous';

      // Idempotent guard: ignore duplicate retries for the same (owner, session, glyph)
      if (cleanSessionId) {
        const dup = await env.DB
          .prepare(
            `SELECT id, matched_order FROM drawings
             WHERE session_id = ? AND owner_id = ? AND glyph_id = ?
             LIMIT 1`
          )
          .bind(cleanSessionId, anonKey, meta.id)
          .first();
        if (dup) {
          const existingRow = await env.DB.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first();
          const existingState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, nowIso);
          const freshStats = liveStatsCache?.stats || (await queryStatsSummary(env.DB));
          const consensusKey = orderKeyFromArray(existingState.consensusOrder || []);
          return jsonRes(
            {
              ok: true,
              accepted: true,
              deduplicated: true,
              glyph: toPublicGlyph(existingState),
              atlasEntry: toAtlasEntry(existingState),
              summary: {
                matchedOrder: dup.matched_order || consensusKey,
                consensusOrder: consensusKey,
                matchedConsensus: (dup.matched_order || consensusKey) === consensusKey,
                orderSwitched: false,
                dominantShare: existingState.dominantShare,
                avgDistance: 0,
              },
              stats: { ...freshStats, updatedAt: existingState.updatedAt || nowIso },
              drawingId: dup.id,
              anonId: effectiveAnon,
              contributorName: publicName,
            },
            200,
            uidCookie(effectiveAnon, request)
          );
        }
      }

      const cas = await applyDrawingWithCas(env.DB, meta, strokes, {
        region: cleanRegion,
        nowIso,
        ownerId: anonKey,
        sessionId: cleanSessionId,
      });
      if (!cas.accepted) return jsonRes({ ok: false, error: cas.reason }, 422);

      const drawingId = crypto.randomUUID();
      const cacheWarm = Boolean(liveStatsCache && Date.now() < liveStatsCache.expiresAt);
      const prevCredit = cacheWarm
        ? await env.DB.prepare('SELECT region, drawing_count FROM wall_credits WHERE id = ?').bind(anonKey).first()
        : null;

      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at)
           VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(id) DO UPDATE SET
             display_name = CASE WHEN excluded.is_anonymous = 0 THEN excluded.display_name ELSE wall_credits.display_name END,
             is_anonymous = CASE WHEN excluded.is_anonymous = 0 THEN 0 ELSE wall_credits.is_anonymous END,
             region = excluded.region, drawing_count = wall_credits.drawing_count + 1, updated_at = excluded.updated_at`
        ).bind(anonKey, publicName, trimmedName ? 0 : 1, cleanRegion, nowIso),
        env.DB.prepare(
          `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(drawingId, anonKey, cleanSessionId, publicName, meta.id, meta.char, cleanRegion, JSON.stringify(cas.summary.drawnNormalized), cas.summary.matchedOrder, nowIso),
      ]);

      let statsPayload;
      if (cacheWarm && liveStatsCache?.stats) {
        const s = liveStatsCache.stats;
        const nextBucket = normRegionBucket(cleanRegion);
        const prevCount = Number(prevCredit?.drawing_count) || 0;
        s.totalDrawings = Math.max(s.totalDrawings + 1, cas.nextState.drawingCount);
        if (cas.nextState.drawingCount === 1) {
          s.uniqueDrawn = (Number(s.uniqueDrawn) || 0) + 1;
        }
        if (prevCount <= 0) {
          s.totalContributors += 1;
          s.regionContributors[nextBucket] += 1;
          s.regionDrawings[nextBucket] += 1;
        } else {
          const prevBucket = normRegionBucket(prevCredit.region);
          if (prevBucket !== nextBucket) {
            s.regionContributors[prevBucket] = Math.max(0, s.regionContributors[prevBucket] - 1);
            s.regionContributors[nextBucket] += 1;
            s.regionDrawings[prevBucket] = Math.max(0, s.regionDrawings[prevBucket] - prevCount);
            s.regionDrawings[nextBucket] += prevCount + 1;
          } else {
            s.regionDrawings[nextBucket] += 1;
          }
        }
        statsPayload = {
          totalDrawings: s.totalDrawings,
          totalContributors: s.totalContributors,
          uniqueDrawn: Number(s.uniqueDrawn) || 0,
          regionContributors: { ...s.regionContributors },
          regionDrawings: { ...s.regionDrawings },
          updatedAt: nowIso,
        };
      } else {
        const fresh = await queryStatsSummary(env.DB);
        liveStatsCache = { stats: fresh, expiresAt: Date.now() + LIVE_STATS_TTL_MS };
        statsPayload = {
          totalDrawings: Math.max(fresh.totalDrawings, cas.nextState.drawingCount),
          totalContributors: fresh.totalContributors,
          uniqueDrawn: fresh.uniqueDrawn,
          regionContributors: { ...fresh.regionContributors },
          regionDrawings: { ...fresh.regionDrawings },
          updatedAt: nowIso,
        };
      }

      const publicGlyph = toPublicGlyph(cas.nextState);
      const glyphPath = `/api/glyphs/${encodeURIComponent(meta.id)}`;
      setIsoCacheEntry(glyphPath, JSON.stringify({ ok: true, glyph: publicGlyph }), 8000);
      const edge = getEdgeCache();
      if (edge && ctx?.waitUntil) ctx.waitUntil(edge.delete(edgeKey(glyphPath)));

      return jsonRes(
        {
          ok: true,
          accepted: true,
          glyph: publicGlyph,
          atlasEntry: cas.atlasEntry,
          summary: cas.summary,
          stats: statsPayload,
          drawingId,
          anonId: effectiveAnon,
          contributorName: publicName,
        },
        201,
        uidCookie(effectiveAnon, request)
      );
    }
    if (pathname === '/api/contributor-name' && method === 'POST') {
      if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
      const { anonId, displayName } = (await request.json().catch(() => null)) || {};
      const cleanedAnon = await resolveAnonId(env.DB, request, anonId);
      const cleanedName = String(displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
      if (!cleanOptAnon(cleanedAnon) || !cleanedName) return jsonRes({ ok: false, error: 'Valid nickname required.' }, 400);
      const anonKey = `anon_${cleanedAnon}`;
      const nowIso = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at)
           VALUES (?, ?, 0, 'other', 0, ?)
           ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, is_anonymous = 0, updated_at = excluded.updated_at`
        ).bind(anonKey, cleanedName, nowIso),
        env.DB.prepare('UPDATE drawings SET contributor_name = ? WHERE owner_id = ?').bind(cleanedName, anonKey),
      ]);
      isoCache.delete('/api/contributors');
      isoCache.delete('/api/history');
      return jsonRes({ ok: true, displayName: cleanedName, anonId: cleanedAnon }, 200, uidCookie(cleanedAnon, request));
    }
    if (pathname === '/api/admin/import' && method === 'POST') {
      const auth = request.headers.get('authorization') || '';
      const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!constantTimeEqual(supplied, env.ADMIN_IMPORT_TOKEN || '')) return jsonRes({ ok: false, error: 'Unauthorized.' }, 401);
      const result = await runAdminImport(env.DB, await request.json().catch(() => null));
      if (!result) return jsonRes({ ok: false, error: 'Unsupported import mode.' }, 400);
      isoCache.clear();
      liveStatsCache = null;
      const edge = getEdgeCache();
      if (edge && ctx?.waitUntil) {
        const purges = [edge.delete(edgeKey('/api/bootstrap')), edge.delete(edgeKey('/api/history'))];
        for (const gid of (result.updatedGlyphIds || []).slice(0, 60)) {
          purges.push(edge.delete(edgeKey(`/api/glyphs/${encodeURIComponent(gid)}`)));
        }
        ctx.waitUntil(Promise.all(purges));
      }
      return jsonRes(result);
    }
    return jsonRes({ ok: false, error: 'Not found.' }, 404);
}

export function resetWorkerCachesForTest() {
  isoCache.clear();
  inFlight.clear();
  anonHitsByIp.clear();
  liveStatsCache = null;
  topCharsCache = null;
}

function seedTopCharsFromCounts(counts) {
  if (!counts || typeof counts !== 'object') return [];
  const chars = Object.entries(counts)
    .map(([id, n]) => ({ id, char: CATALOG_BY_ID[id]?.char || '', n: Number(n) || 0 }))
    .filter((x) => x.n > 0 && x.char)
    .sort((a, b) => (b.n - a.n) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 80)
    .map((x) => x.char);
  if (chars.length > 0) topCharsCache = { chars, expiresAt: Date.now() + TOP_CHARS_TTL_MS };
  return chars;
}

async function getTopDrawnChars(db) {
  if (topCharsCache && Date.now() < topCharsCache.expiresAt) return topCharsCache.chars;
  const boot = isoCache.get('/api/bootstrap');
  if (boot?.body) {
    try { const c = seedTopCharsFromCounts(JSON.parse(boot.body)?.counts); if (c.length) return c; } catch {}
  }
  if (!db) return topCharsCache?.chars || [];
  if (!inFlight.has('__top_chars__')) {
    const p = db.prepare('SELECT char FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC, glyph_id ASC LIMIT 80').all()
      .then((r) => { const chars = (r?.results || []).map((x) => String(x?.char || '').trim()).filter(Boolean); topCharsCache = { chars, expiresAt: Date.now() + TOP_CHARS_TTL_MS }; return chars; })
      .catch(() => topCharsCache?.chars || [])
      .finally(() => inFlight.delete('__top_chars__'));
    inFlight.set('__top_chars__', p);
  }
  return inFlight.get('__top_chars__');
}

async function getLiveStats(db) {
  if (liveStatsCache && Date.now() < liveStatsCache.expiresAt) return liveStatsCache.stats;
  if (!db) return liveStatsCache?.stats || null;
  if (!inFlight.has('__live_stats__')) {
    const pending = (async () => {
      try {
        const fresh = await queryStatsSummary(db);
        liveStatsCache = { stats: fresh, expiresAt: Date.now() + LIVE_STATS_TTL_MS };
        return fresh;
      } catch {
        return liveStatsCache?.stats || null;
      } finally {
        inFlight.delete('__live_stats__');
      }
    })();
    inFlight.set('__live_stats__', pending);
  }
  return inFlight.get('__live_stats__');
}

async function cachedText(cachePath, contentType, ttlSec, computeFn, ctx = null) {
  const cc = `public, max-age=${ttlSec}, stale-while-revalidate=${ttlSec * 5}`;
  const staleMs = Math.max(ISO_STALE_MS, ttlSec * 2000);
  const now = Date.now();
  const hit = isoCache.get(cachePath);
  if (hit && now < hit.expiresAt) {
    return new Response(hit.body, { headers: { 'Content-Type': contentType, 'Cache-Control': cc, 'X-Cache': 'ISO-HIT' } });
  }
  const edge = getEdgeCache();
  const key = edge ? edgeKey(cachePath) : null;
  const startRefresh = () => {
    if (!inFlight.has(cachePath)) {
      const pending = (async () => {
        try {
          const body = await computeFn();
          if (body !== null && body !== undefined) {
            setIsoCacheEntry(cachePath, body, ttlSec * 1000, staleMs);
            if (edge && key && ctx?.waitUntil) {
              ctx.waitUntil(
                edge.put(key, new Response(body, { headers: { 'Content-Type': contentType, 'Cache-Control': `public, max-age=${ttlSec}` } }))
              );
            }
          }
          return body;
        } finally {
          inFlight.delete(cachePath);
        }
      })();
      inFlight.set(cachePath, pending);
    }
    return inFlight.get(cachePath);
  };
  if (hit && now < hit.staleUntil) {
    if (!inFlight.has(cachePath)) {
      const bg = startRefresh().catch((err) => {
        console.error(`Background cache refresh failed for ${cachePath}:`, err?.message || err);
      });
      if (ctx?.waitUntil) ctx.waitUntil(bg);
    }
    return new Response(hit.body, { headers: { 'Content-Type': contentType, 'Cache-Control': cc, 'X-Cache': 'ISO-STALE' } });
  }
  if (edge && key && !inFlight.has(cachePath)) {
    const edgeHit = await edge.match(key);
    if (edgeHit) {
      const body = await edgeHit.text();
      setIsoCacheEntry(cachePath, body, ttlSec * 1000, staleMs);
      return new Response(body, { headers: { 'Content-Type': contentType, 'Cache-Control': cc, 'X-Cache': 'EDGE-HIT' } });
    }
  }
  try {
    const body = await startRefresh();
    if (body === null || body === undefined) {
      return new Response('Not found', {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=60', 'X-Cache': 'MISS' },
      });
    }
    return new Response(body, { headers: { 'Content-Type': contentType, 'Cache-Control': cc, 'X-Cache': 'MISS' } });
  } catch (err) {
    if (hit?.body) {
      return new Response(hit.body, { headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=60', 'X-Cache': 'ISO-STALE-FALLBACK' } });
    }
    throw err;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApiRequest(request, env, ctx);
    const canonical = String(env?.CANONICAL_ORIGIN || '').replace(/\/$/, '');
    if (canonical && url.origin !== canonical && !url.pathname.startsWith('/assets/')) {
      return Response.redirect(`${canonical}${url.pathname}${url.search}`, 302);
    }
    const origin = canonical || url.origin;
    const isGetOrHead = request.method === 'GET' || request.method === 'HEAD';
    const maybeHead = (res) =>
      request.method === 'HEAD' ? new Response(null, { status: res.status, headers: res.headers }) : res;

    if (isGetOrHead && url.pathname === '/' && (url.searchParams.has('char') || url.searchParams.has('g'))) {
      const legacyMeta = resolveCatalogToken(url.searchParams.get('char') || url.searchParams.get('g') || '');
      if (legacyMeta) {
        const nextParams = new URLSearchParams(url.search);
        nextParams.delete('char'); nextParams.delete('g');
        const qs = nextParams.toString();
        return new Response(null, {
          status: 301,
          headers: { Location: `${origin}/char/${encodeURIComponent(legacyMeta.char)}${qs ? `?${qs}` : ''}`, 'Cache-Control': 'public, max-age=3600' },
        });
      }
    }

    if (isGetOrHead && url.pathname === '/robots.txt') {
      return maybeHead(
        new Response(buildRobotsTxt(origin), { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' } })
      );
    }
    if (isGetOrHead && url.pathname === '/llms.txt') {
      return maybeHead(
        await cachedText(`/seo/llms.txt?o=${encodeURIComponent(origin)}`, 'text/plain; charset=utf-8', 600, async () => {
          const stats = await getLiveStats(env?.DB);
          return buildLlmsTxt(origin, stats);
        }, ctx)
      );
    }
    if (isGetOrHead && url.pathname === '/sitemap.xml') {
      return maybeHead(
        await cachedText(`/seo/sitemap.xml?o=${encodeURIComponent(origin)}`, 'application/xml; charset=utf-8', 600, async () => {
          const row = env?.DB
            ? await env.DB.prepare('SELECT COUNT(*) AS n FROM glyphs WHERE drawing_count > 0').first()
            : null;
          return buildSitemapIndexXml(origin, Number(row?.n) || 0);
        }, ctx)
      );
    }
    if (isGetOrHead && url.pathname === '/sitemap-pages.xml') {
      return maybeHead(
        await cachedText(`/seo/sitemap-pages.xml?o=${encodeURIComponent(origin)}`, 'application/xml; charset=utf-8', 3600, () =>
          buildCoreSitemapXml(origin), ctx)
      );
    }
    if (isGetOrHead && url.pathname.startsWith('/sitemap-chars-') && url.pathname.endsWith('.xml')) {
      const match = /^\/sitemap-chars-([1-9]\d*)\.xml$/.exec(url.pathname);
      const page = match ? Number(match[1]) : 0;
      if (!Number.isInteger(page) || page < 1 || page > MAX_SITEMAP_CHAR_PAGES) {
        return maybeHead(
          new Response('Not found', {
            status: 404,
            headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
          })
        );
      }
      const offset = (page - 1) * SITEMAP_PAGE_SIZE;
      return maybeHead(
        await cachedText(`/seo/sitemap-chars-${page}.xml?o=${encodeURIComponent(origin)}`, 'application/xml; charset=utf-8', 900, async () => {
          const res = env?.DB
            ? await env.DB
                .prepare(
                  'SELECT glyph_id, char, drawing_count, updated_at FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC, glyph_id ASC LIMIT ? OFFSET ?'
                )
                .bind(SITEMAP_PAGE_SIZE, offset)
                .all()
            : { results: [] };
          const rows = res.results || [];
          if (rows.length === 0) return null;
          return buildCharSitemapXml(origin, rows);
        }, ctx)
      );
    }
    if (!env.ASSETS) return new Response('Not found', { status: 404 });
    let assetRes = await env.ASSETS.fetch(request);
    const normPath = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') || '/' : '/';
    const isSpaPath = /^\/(?:letter|history|contributors|about|donations|char\/[^/]+|l\/[a-z0-9]{6,16})?$/i.test(normPath);
    if (isGetOrHead && isSpaPath && !assetRes.ok) {
      assetRes = await env.ASSETS.fetch(new Request(new URL('/', request.url), { method: request.method }));
    }
    const ct = assetRes.headers.get('content-type') || '';
    if (request.method !== 'GET' || !assetRes.ok || !ct.includes('text/html') || url.pathname.startsWith('/assets/')) {
      return assetRes;
    }
    try {
      let glyphState = null, letter = null;
      const rawChar = extractCharPathToken(url.pathname) || (url.searchParams.get('char') || url.searchParams.get('g') || '').trim();
      const meta = rawChar ? resolveCatalogToken(rawChar) : null;
      if (meta) {
        const row = env?.DB ? await env.DB.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first() : null;
        glyphState = row ? toPublicGlyph(deserializeGlyphRow(row, meta)) : toPublicGlyph(emptyGlyphState(meta, null));
      }
      const letterMatch = /^\/l\/([a-z0-9]{6,16})$/i.exec(normPath);
      if (letterMatch && env?.DB) {
        const lr = await env.DB.prepare('SELECT id, to_name, from_name, body FROM letters WHERE id = ?').bind(letterMatch[1].toLowerCase()).first().catch(() => null);
        if (lr) letter = { id: lr.id, to: lr.to_name || '', from: lr.from_name || '', text: lr.body || '' };
      }
      const needsStats = !glyphState && !letterMatch && (normPath === '/' || normPath === '/history' || normPath === '/contributors' || normPath === '/donations');
      const [stats, topChars] = await Promise.all([
        needsStats ? getLiveStats(env?.DB) : Promise.resolve(liveStatsCache?.stats || null),
        normPath === '/' || Boolean(glyphState) ? getTopDrawnChars(env?.DB) : Promise.resolve([]),
      ]);
      const html = injectDynamicHtmlMeta(await assetRes.text(), { origin, url: url.toString(), glyphState, stats, letter, topChars });
      const headers = new Headers(assetRes.headers);
      headers.delete('content-length');
      headers.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
      return new Response(html, { status: assetRes.status, headers });
    } catch {
      return assetRes;
    }
  },
};
