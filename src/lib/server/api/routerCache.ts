import type { D1Database, ExecutionCtx } from './d1Types';
import { sanitizeAnonId } from './storeCore';
import type { StatsSummary } from './storeQueries';

export const CACHE_ORIGIN = 'https://cache.sinosphere.internal/v4';
const ISO_STALE_MS = 10 * 60 * 1000;
const ANON_RATE_WINDOW_MS = 10 * 60 * 1000;
const ANON_RATE_MAX = 150;
export const LIVE_STATS_TTL_MS = 20000;

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const UID_COOKIE = 'ss_uid';
const VALID_ANON = /^[a-zA-Z0-9_-]{6,48}$/;
const LETTER_ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

interface IsoEntry { body: string; expiresAt: number; staleUntil: number }

export const isoCache = new Map<string, IsoEntry>();
const anonHitsByIp = new Map<string, number[]>();
export let liveStatsCache: { stats: StatsSummary; expiresAt: number } | null = null;

export function setLiveStatsCache(val: { stats: StatsSummary; expiresAt: number } | null): void {
  liveStatsCache = val;
}

export const normRegionBucket = (r: string | null | undefined): string =>
  r === 'tw_hk' ? 'tw' : ['cn', 'jp', 'kr', 'tw', 'hk', 'other'].includes(String(r || '')) ? String(r) : 'other';

export const makeShortId = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => LETTER_ID_CHARS[b % LETTER_ID_CHARS.length]).join('');

export const bumpMetric = (db: D1Database, key: string, nowIso = new Date().toISOString()) =>
  db.prepare(`INSERT INTO site_metrics (key, count, updated_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`)
    .bind(key, nowIso)
    .run();

export function cleanOptAnon(v: unknown): string | null {
  const s = String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  return VALID_ANON.test(s) ? s : null;
}

export function parseCookieUid(req: Request): string | null {
  const hit = String(req.headers.get('cookie') || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${UID_COOKIE}=`));
  return hit ? cleanOptAnon(decodeURIComponent(hit.slice(UID_COOKIE.length + 1))) : null;
}

export function uidCookie(id: unknown, req?: Request): Record<string, string> {
  const clean = cleanOptAnon(id);
  return clean ? { 'Set-Cookie': `${UID_COOKIE}=${encodeURIComponent(clean)}; Path=/; Max-Age=34560000; SameSite=Lax${req?.url?.startsWith('https://') ? '; Secure' : ''}` } : {};
}

export async function resolveAnonId(db: D1Database | undefined, req: Request, suppliedRaw: unknown, force = false): Promise<string> {
  const sup = cleanOptAnon(suppliedRaw), ck = parseCookieUid(req);
  if (force && sup) return sup;
  if (ck && (!sup || sup === ck)) return ck;
  if (ck && sup && ck !== sup && db) {
    try {
      const rows = (await db.prepare('SELECT id, drawing_count FROM wall_credits WHERE id IN (?, ?)').bind(`anon_${sup}`, `anon_${ck}`).all<{ id: string; drawing_count: number }>()).results || [];
      const byId = new Map(rows.map((r) => [r.id, Number(r.drawing_count) || 0]));
      return (byId.get(`anon_${sup}`) || 0) > (byId.get(`anon_${ck}`) || 0) ? sup : ck;
    } catch { return ck; }
  }
  return sup || sanitizeAnonId(suppliedRaw || `g_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`);
}

export const jsonRes = (payload: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...headers } });

export const rawJson = (body: string, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...headers } });

export function getEdgeCache(): Cache | null {
  const c = (globalThis as { caches?: { default?: Cache } }).caches;
  return c?.default || null;
}

export const edgeKey = (path: string): Request => new Request(`${CACHE_ORIGIN}${path}`, { method: 'GET' });

export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function checkAnonRateLimit(request: Request): boolean {
  const ip = String(request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (anonHitsByIp.get(ip) || []).filter((ts) => now - ts < ANON_RATE_WINDOW_MS);
  if (recent.length >= ANON_RATE_MAX) { anonHitsByIp.set(ip, recent); return false; }
  recent.push(now);
  anonHitsByIp.set(ip, recent);
  if (anonHitsByIp.size > 4000) {
    for (const [k, list] of anonHitsByIp.entries()) {
      if (!list.length || now - list[list.length - 1] > ANON_RATE_WINDOW_MS) anonHitsByIp.delete(k);
    }
  }
  return true;
}

export function setIsoCacheEntry(path: string, body: string, isoTtlMs: number, staleMs = ISO_STALE_MS): void {
  const ts = Date.now();
  if (isoCache.size >= 400 && !isoCache.has(path)) {
    const oldest = isoCache.keys().next().value;
    if (oldest) isoCache.delete(oldest);
  }
  isoCache.delete(path);
  isoCache.set(path, { body, expiresAt: ts + isoTtlMs, staleUntil: ts + staleMs });
}

export async function cachedJson(
  path: string,
  { isoTtlMs, edgeTtlSec, swrSec, staleMs = ISO_STALE_MS }: { isoTtlMs: number; edgeTtlSec: number; swrSec: number; staleMs?: number },
  ctx: ExecutionCtx | null | undefined,
  computeFn: () => Promise<unknown>
): Promise<Response> {
  const cc = `public, max-age=${edgeTtlSec}, stale-while-revalidate=${swrSec}`;
  const now = Date.now();
  const isoHit = isoCache.get(path);
  if (isoHit && now < isoHit.expiresAt) return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-HIT' });
  const edge = getEdgeCache();
  const key = edgeKey(path);
  const runRefresh = async (): Promise<string> => {
    const body = JSON.stringify(await computeFn());
    setIsoCacheEntry(path, body, isoTtlMs, staleMs);
    if (edge && ctx?.waitUntil) {
      ctx.waitUntil(edge.put(key, rawJson(body, 200, { 'Cache-Control': `public, max-age=${edgeTtlSec}` })));
    }
    return body;
  };
  if (isoHit && now < isoHit.staleUntil) {
    if (ctx?.waitUntil) {
      ctx.waitUntil(runRefresh().catch(() => {}));
      return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE' });
    }
  }
  if (edge) {
    try {
      const hit = await edge.match(key);
      if (hit) {
        const body = await hit.text();
        setIsoCacheEntry(path, body, isoTtlMs, staleMs);
        return rawJson(body, 200, { 'Cache-Control': cc, 'X-Cache': 'EDGE-HIT' });
      }
    } catch { /* ignore edge cache read failure */ }
  }
  try {
    return rawJson(await runRefresh(), 200, { 'Cache-Control': cc, 'X-Cache': 'MISS' });
  } catch (err) {
    if (isoHit?.body) return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE-FALLBACK' });
    throw err;
  }
}

export function resetWorkerCachesForTest(): void {
  isoCache.clear();
  anonHitsByIp.clear();
  liveStatsCache = null;
}
