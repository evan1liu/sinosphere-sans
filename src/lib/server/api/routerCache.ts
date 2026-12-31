import type { AtlasEntry, BootstrapPayload } from '$lib/types';
import type { D1Database, ExecutionCtx, R2Bucket } from './d1Types';
import { sanitizeAnonId } from './storeCore';
import { queryBootstrapPayload, type StatsSummary } from './storeQueries';

export const CACHE_ORIGIN = 'https://cache.sinosphere.internal/v4';
export const ISO_CACHE_MAX_ENTRY_CHARS = 4 * 1024 * 1024;
export const ISO_CACHE_MAX_TOTAL_CHARS = 16 * 1024 * 1024;
const ISO_CACHE_MAX_ENTRIES = 400;
const ISO_STALE_MS = 2 * 60 * 1000;
const BOOTSTRAP_ISO_STALE_MS = 90 * 1000;
const ANON_RATE_WINDOW_MS = 10 * 60 * 1000;
const ANON_RATE_MAX = 150;
const DONATE_RATE_WINDOW_MS = 10 * 60 * 1000;
const DONATE_RATE_MAX = 60;
export const LIVE_STATS_TTL_MS = 60_000;
const ATLAS_ENTRY_TTL_MS = 60_000;
const ATLAS_ENTRY_STALE_MS = 15 * 60_000;
const ATLAS_ENTRY_CACHE_MAX = 4000;

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const UID_COOKIE = 'ss_uid';
const VALID_ANON = /^[a-zA-Z0-9_-]{6,48}$/;
const LETTER_ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

interface BootstrapFreshness { totalDrawings: number; updatedAt: string | null }
interface IsoEntry { body: string; expiresAt: number; staleUntil: number; bootstrapFreshness?: BootstrapFreshness }
interface CachedAtlasItem { entry: AtlasEntry; expiresAt: number; staleUntil: number }

function isOlderIsoTimestamp(candidate: string | null | undefined, current: string | null | undefined): boolean {
  if (!candidate || !current) return false;
  const cMs = Date.parse(candidate);
  const pMs = Date.parse(current);
  if (Number.isFinite(cMs) && Number.isFinite(pMs)) return cMs < pMs;
  return candidate < current;
}

function isOlderBootstrapStats(
  candidate: { totalDrawings?: number; updatedAt?: string | null } | null | undefined,
  current: { totalDrawings?: number; updatedAt?: string | null } | null | undefined
): boolean {
  if (!candidate || !current) return false;
  const curDrawings = Number(current.totalDrawings) || 0;
  const candDrawings = candidate.totalDrawings !== undefined ? Number(candidate.totalDrawings) || 0 : undefined;
  if (candDrawings !== undefined && curDrawings > 0 && candDrawings < curDrawings) return true;
  if (isOlderIsoTimestamp(candidate.updatedAt, current.updatedAt)) return true;
  return false;
}

function parseBootstrapFreshness(body: string): BootstrapFreshness | undefined {
  try {
    const parsed = JSON.parse(body) as { ok?: boolean; stats?: { totalDrawings?: number; updatedAt?: string | null } } | null;
    if (!parsed?.ok || !parsed.stats) return undefined;
    return {
      totalDrawings: Number(parsed.stats.totalDrawings) || 0,
      updatedAt: parsed.stats.updatedAt ?? null,
    };
  } catch {
    return undefined;
  }
}

function getCachedBootstrapPayload(): BootstrapPayload | null {
  const hit = isoCache.get('/api/bootstrap');
  if (!hit?.body) return null;
  try {
    const parsed = JSON.parse(hit.body) as BootstrapPayload | null;
    return parsed?.ok ? parsed : null;
  } catch {
    return null;
  }
}

export const isoCache = new Map<string, IsoEntry>();
const DEFAULT_REFRESH_LEASE_TTL_MS = 15_000;
const REFRESH_LEASES_MAX = 256;
const refreshLeases = new Map<string, number>();
export const STALE_MAJORITY_COOLDOWN_MS = 10 * 60 * 1000;
const STALE_MAJORITY_CHECK_MAX = 500;
export const staleMajorityCheckAt = new Map<string, number>();
export const REPEAT_OWNER_HEAL_COOLDOWN_MS = 15_000;
const REPEAT_OWNER_HEAL_MAX = 500;
export const repeatOwnerHealAt = new Map<string, number>();
const atlasEntryCache = new Map<string, CachedAtlasItem>();
const anonHitsByIp = new Map<string, number[]>();
const donateHitsByIp = new Map<string, number[]>();
export let liveStatsCache: { stats: StatsSummary; expiresAt: number } | null = null;

export function setLiveStatsCache(val: { stats: StatsSummary; expiresAt: number } | null): void {
  liveStatsCache = val;
}

export function seedLiveStatsFromBootstrap(stats: Partial<StatsSummary> | null | undefined): void {
  if (!stats || typeof stats.totalDrawings !== 'number') return;
  if (liveStatsCache && Date.now() < liveStatsCache.expiresAt) return;
  if (liveStatsCache && (Number(stats.totalDrawings) || 0) < (liveStatsCache.stats.totalDrawings || 0)) return;
  liveStatsCache = {
    stats: {
      totalDrawings: Number(stats.totalDrawings) || 0,
      totalContributors: Number(stats.totalContributors) || 0,
      uniqueDrawn: Number(stats.uniqueDrawn) || 0,
      coreDrawn: Number(stats.coreDrawn) || 0,
      extDrawn: Number(stats.extDrawn) || 0,
      regionContributors: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0, ...(stats.regionContributors || {}) },
      regionDrawings: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0, ...(stats.regionDrawings || {}) },
    },
    expiresAt: Date.now() + LIVE_STATS_TTL_MS,
  };
}

/**
 * Returns true iff a non-expired background refresh lease is currently held for `key`.
 * Lazily purges expired leases so canceled Worker requests can never wedge a key.
 */
export function isRefreshActive(key: string, now = Date.now()): boolean {
  const expiresAt = refreshLeases.get(key);
  if (expiresAt === undefined) return false;
  if (now >= expiresAt) {
    refreshLeases.delete(key);
    return false;
  }
  return true;
}

/**
 * Runs `fn()` inside the caller's own Cloudflare Workers IoContext while recording
 * a bounded timestamp lease in `refreshLeases` to deduplicate background SWR scheduling.
 * NEVER stores or returns a `Promise` across requests.
 */
export async function runWithRefreshLease<T>(
  key: string,
  fn: () => Promise<T>,
  ttlMs = DEFAULT_REFRESH_LEASE_TTL_MS
): Promise<T> {
  const now = Date.now();
  if (refreshLeases.size >= REFRESH_LEASES_MAX && !refreshLeases.has(key)) {
    for (const [k, exp] of refreshLeases.entries()) {
      if (now >= exp) refreshLeases.delete(k);
    }
    if (refreshLeases.size >= REFRESH_LEASES_MAX) {
      const oldest = refreshLeases.keys().next().value;
      if (oldest !== undefined) refreshLeases.delete(oldest);
    }
  }
  const expiresAt = now + Math.max(0, ttlMs);
  refreshLeases.delete(key);
  refreshLeases.set(key, expiresAt);
  try {
    return await fn();
  } finally {
    if (refreshLeases.get(key) === expiresAt) refreshLeases.delete(key);
  }
}

export function markStaleMajorityChecked(glyphId: string, now = Date.now()): void {
  if (staleMajorityCheckAt.size >= STALE_MAJORITY_CHECK_MAX && !staleMajorityCheckAt.has(glyphId)) {
    for (const [k, ts] of staleMajorityCheckAt.entries()) {
      if (now - ts >= STALE_MAJORITY_COOLDOWN_MS) staleMajorityCheckAt.delete(k);
    }
    if (staleMajorityCheckAt.size >= STALE_MAJORITY_CHECK_MAX) {
      const oldest = staleMajorityCheckAt.keys().next().value;
      if (oldest !== undefined) staleMajorityCheckAt.delete(oldest);
    }
  }
  staleMajorityCheckAt.delete(glyphId);
  staleMajorityCheckAt.set(glyphId, now);
}

/**
 * Request-isolated compatibility wrapper around `runWithRefreshLease`.
 * Always executes `fn()` in the caller's own IoContext — never shares a `Promise` across requests.
 */
export function singleFlight<T>(key: string, fn: () => Promise<T>, ttlMs = DEFAULT_REFRESH_LEASE_TTL_MS): Promise<T> {
  return runWithRefreshLease(key, fn, ttlMs);
}

export function getCachedAtlasEntry(id: string, allowStale = false): AtlasEntry | null {
  const hit = atlasEntryCache.get(id);
  if (!hit) return null;
  const now = Date.now();
  if (now < hit.expiresAt) return hit.entry;
  if (allowStale && now < hit.staleUntil) return hit.entry;
  return null;
}

export function markRepeatOwnerHeal(glyphId: string, now = Date.now()): void {
  if (repeatOwnerHealAt.size >= REPEAT_OWNER_HEAL_MAX && !repeatOwnerHealAt.has(glyphId)) {
    for (const [k, ts] of repeatOwnerHealAt.entries()) {
      if (now - ts >= REPEAT_OWNER_HEAL_COOLDOWN_MS) repeatOwnerHealAt.delete(k);
    }
    if (repeatOwnerHealAt.size >= REPEAT_OWNER_HEAL_MAX) {
      const oldest = repeatOwnerHealAt.keys().next().value;
      if (oldest !== undefined) repeatOwnerHealAt.delete(oldest);
    }
  }
  repeatOwnerHealAt.delete(glyphId);
  repeatOwnerHealAt.set(glyphId, now);
}

export function setCachedAtlasEntry(id: string, entry: AtlasEntry | null | undefined, force = false): void {
  if (!id || !entry || !Array.isArray(entry.s) || entry.s.length === 0) return;
  const ts = Date.now();
  const existing = atlasEntryCache.get(id);
  if (!force && existing && ts < existing.staleUntil && (entry.n || 0) < (existing.entry.n || 0)) {
    return;
  }
  if (atlasEntryCache.size >= ATLAS_ENTRY_CACHE_MAX && !atlasEntryCache.has(id)) {
    const oldest = atlasEntryCache.keys().next().value;
    if (oldest) atlasEntryCache.delete(oldest);
  }
  atlasEntryCache.delete(id);
  atlasEntryCache.set(id, { entry, expiresAt: ts + ATLAS_ENTRY_TTL_MS, staleUntil: ts + ATLAS_ENTRY_STALE_MS });
}

export function setCachedAtlasEntries(map: Record<string, AtlasEntry> | null | undefined): void {
  if (!map) return;
  for (const [id, entry] of Object.entries(map)) {
    setCachedAtlasEntry(id, entry);
  }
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

function checkIpBucketRateLimit(
  request: Request,
  bucket: Map<string, number[]>,
  windowMs: number,
  maxHits: number
): boolean {
  const ip = String(request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const recent = (bucket.get(ip) || []).filter((ts) => now - ts < windowMs);
  if (recent.length >= maxHits) { bucket.set(ip, recent); return false; }
  recent.push(now);
  bucket.set(ip, recent);
  if (bucket.size > 4000) {
    for (const [k, list] of bucket.entries()) {
      if (!list.length || now - list[list.length - 1] > windowMs) bucket.delete(k);
    }
  }
  return true;
}

export function checkAnonRateLimit(request: Request): boolean {
  return checkIpBucketRateLimit(request, anonHitsByIp, ANON_RATE_WINDOW_MS, ANON_RATE_MAX);
}

export function checkDonateCheckoutRateLimit(request: Request): boolean {
  return checkIpBucketRateLimit(request, donateHitsByIp, DONATE_RATE_WINDOW_MS, DONATE_RATE_MAX);
}

export function setIsoCacheEntry(path: string, body: string, isoTtlMs: number, staleMs = ISO_STALE_MS): boolean {
  const ts = Date.now();
  const effectiveStaleMs = path === '/api/bootstrap' ? Math.min(staleMs, BOOTSTRAP_ISO_STALE_MS) : staleMs;
  let bootstrapFreshness: BootstrapFreshness | undefined;
  if (path === '/api/bootstrap') {
    bootstrapFreshness = parseBootstrapFreshness(body);
    const existing = isoCache.get(path);
    const existingFreshness = existing?.bootstrapFreshness || (existing?.body ? parseBootstrapFreshness(existing.body) : undefined);
    if (existing && existingFreshness && bootstrapFreshness && isOlderBootstrapStats(bootstrapFreshness, existingFreshness)) {
      return false;
    }
  }
  if (body.length > ISO_CACHE_MAX_ENTRY_CHARS) {
    isoCache.delete(path);
    return false;
  }
  isoCache.delete(path);
  let totalChars = 0;
  for (const entry of isoCache.values()) totalChars += entry.body.length;
  while (isoCache.size >= ISO_CACHE_MAX_ENTRIES || (totalChars + body.length > ISO_CACHE_MAX_TOTAL_CHARS && isoCache.size > 0)) {
    const oldestKey = isoCache.keys().next().value;
    if (oldestKey === undefined) break;
    const evicted = isoCache.get(oldestKey);
    isoCache.delete(oldestKey);
    if (evicted) totalChars -= evicted.body.length;
  }
  isoCache.set(path, { body, expiresAt: ts + isoTtlMs, staleUntil: ts + effectiveStaleMs, bootstrapFreshness });
  return true;
}

export async function cachedJson(
  path: string,
  {
    isoTtlMs,
    edgeTtlSec,
    swrSec: _swrSec,
    staleMs = ISO_STALE_MS,
    shouldCache,
  }: {
    isoTtlMs: number;
    edgeTtlSec: number;
    swrSec?: number;
    staleMs?: number;
    shouldCache?: (value: unknown) => boolean;
  },
  ctx: ExecutionCtx | null | undefined,
  computeFn: () => Promise<unknown>
): Promise<Response> {
  void _swrSec;
  // External HTTP responses always use `private, no-cache` so Cloudflare's 4-hour zone Browser Cache TTL
  // never upgrades short-lived dynamic JSON APIs to `max-age=14400` in browsers or front-CDN.
  // Internal per-PoP caching still stores `public, max-age=${edgeTtlSec}` under `cache.sinosphere.internal`.
  const cc = 'private, no-cache';
  const now = Date.now();
  const isoHit = isoCache.get(path);
  if (isoHit && now < isoHit.expiresAt) return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-HIT' });
  const edge = getEdgeCache();
  const key = edgeKey(path);
  const leaseKey = `cj:${path}`;
  const runRefresh = () =>
    runWithRefreshLease<{ body: string; cacheable: boolean }>(leaseKey, async () => {
      const value = await computeFn();
      const cacheable = shouldCache ? Boolean(shouldCache(value)) : true;
      const body = JSON.stringify(value);
      if (cacheable) {
        setIsoCacheEntry(path, body, isoTtlMs, staleMs);
        const storedBody = isoCache.get(path)?.body || body;
        if (edge && ctx?.waitUntil) {
          ctx.waitUntil(
            edge.put(key, rawJson(storedBody, 200, { 'Cache-Control': `public, max-age=${edgeTtlSec}` })).catch(() => {})
          );
        }
        return { body: storedBody, cacheable };
      }
      return { body, cacheable };
    });

  if (isoHit && now < isoHit.staleUntil) {
    if (ctx?.waitUntil && !isRefreshActive(leaseKey, now)) {
      ctx.waitUntil(runRefresh().catch(() => {}));
    }
    return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE' });
  }
  if (edge) {
    try {
      const hit = await edge.match(key);
      if (hit) {
        const body = await hit.text();
        const stored = setIsoCacheEntry(path, body, isoTtlMs, staleMs);
        if (stored || (path !== '/api/bootstrap' && body.length > ISO_CACHE_MAX_ENTRY_CHARS)) {
          return rawJson(body, 200, { 'Cache-Control': cc, 'X-Cache': 'EDGE-HIT' });
        }
      }
    } catch { /* ignore edge cache read failure */ }
  }
  try {
    const { body, cacheable } = await runRefresh();
    if (!cacheable) {
      if (isoHit?.body) return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE-FALLBACK' });
      return rawJson(body, 200, { 'Cache-Control': 'no-store', 'X-Cache': 'BYPASS' });
    }
    return rawJson(body, 200, { 'Cache-Control': cc, 'X-Cache': 'MISS' });
  } catch (err) {
    if (isoHit?.body) return rawJson(isoHit.body, 200, { 'Cache-Control': cc, 'X-Cache': 'ISO-STALE-FALLBACK' });
    throw err;
  }
}

const pendingSiteMetrics = new Map<string, number>();
let lastMetricsFlushMs = 0;
const METRICS_FLUSH_INTERVAL_MS = 5000;
const METRICS_FLUSH_BATCH_THRESHOLD = 25;

/**
 * Coalesces site_metrics increments in-memory under Workers traffic and flushes asynchronously
 * via ctx.waitUntil so visitor arrivals never contend with D1 drawing write locks or 500.
 * When ctx is null (e.g. unit tests), flushes immediately and non-fatally.
 */
export async function recordSiteMetricsBuffered(
  db: D1Database,
  keys: string[],
  ctx: ExecutionCtx | null | undefined
): Promise<void> {
  if (keys.length === 0) return;
  const sql = `INSERT INTO site_metrics (key, count, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + excluded.count, updated_at = excluded.updated_at`;

  if (!ctx?.waitUntil) {
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(k, (counts.get(k) || 0) + 1);
    const nowIso = new Date().toISOString();
    try {
      await db.batch(Array.from(counts.entries()).map(([k, delta]) => db.prepare(sql).bind(k, delta, nowIso)));
    } catch { /* non-fatal metrics write */ }
    return;
  }

  for (const k of keys) pendingSiteMetrics.set(k, (pendingSiteMetrics.get(k) || 0) + 1);
  let totalPending = 0;
  for (const v of pendingSiteMetrics.values()) totalPending += v;
  const now = Date.now();
  if (totalPending < METRICS_FLUSH_BATCH_THRESHOLD && now - lastMetricsFlushMs < METRICS_FLUSH_INTERVAL_MS) return;

  lastMetricsFlushMs = now;
  const snapshot = Array.from(pendingSiteMetrics.entries());
  pendingSiteMetrics.clear();
  const nowIso = new Date(now).toISOString();
  ctx.waitUntil(
    db.batch(snapshot.map(([k, delta]) => db.prepare(sql).bind(k, delta, nowIso))).catch(() => {
      // Re-queue dropped deltas (bounded) only if still small
      if (pendingSiteMetrics.size < 64) {
        for (const [k, delta] of snapshot) pendingSiteMetrics.set(k, (pendingSiteMetrics.get(k) || 0) + delta);
      }
    })
  );
}

export const BOOTSTRAP_R2_KEY = 'cache/bootstrap-v2.json';
const BOOTSTRAP_R2_TTL_MS = 60_000;

/**
 * Global R2-backed bootstrap compute shared across all 300+ Cloudflare PoPs:
 * reads `cache/bootstrap-v2.json` from FONT_BUCKET (60s global TTL) before ever touching D1,
 * cutting full-table D1 bootstrap scans by ~150x and serving stale R2 snapshot if D1 is busy.
 */
export async function computeBootstrapViaR2(
  db: D1Database,
  ctx: ExecutionCtx | null | undefined,
  bucket?: R2Bucket | null
): Promise<BootstrapPayload> {
  const existingIso = getCachedBootstrapPayload();
  let staleR2: BootstrapPayload | null = null;
  if (bucket) {
    try {
      const obj = await bucket.get(BOOTSTRAP_R2_KEY);
      if (obj) {
        const parsed = (await obj.json().catch(() => null)) as { generatedAt?: number; data?: BootstrapPayload } | BootstrapPayload | null;
        const wrapped = parsed && typeof parsed === 'object' && 'data' in parsed && parsed.data?.ok
          ? { generatedAt: Number(parsed.generatedAt) || obj.uploaded?.getTime() || 0, data: parsed.data }
          : parsed && typeof parsed === 'object' && 'ok' in parsed && (parsed as BootstrapPayload).ok
            ? { generatedAt: obj.uploaded?.getTime() || 0, data: parsed as BootstrapPayload }
            : null;
        if (wrapped?.data?.ok) {
          staleR2 = wrapped.data;
          if (Date.now() - wrapped.generatedAt < BOOTSTRAP_R2_TTL_MS) {
            if (existingIso && isOlderBootstrapStats(wrapped.data.stats, existingIso.stats)) {
              return existingIso;
            }
            seedLiveStatsFromBootstrap(wrapped.data.stats);
            setCachedAtlasEntries(wrapped.data.atlas);
            return wrapped.data;
          }
        }
      }
    } catch { /* non-fatal R2 read failure; fall through to D1 */ }
  }

  try {
    const fresh = await queryBootstrapPayload(db);
    if (existingIso && isOlderBootstrapStats(fresh.stats, existingIso.stats)) {
      return existingIso;
    }
    seedLiveStatsFromBootstrap(fresh.stats);
    setCachedAtlasEntries(fresh.atlas);
    if (bucket) {
      const putPromise = bucket
        .put(BOOTSTRAP_R2_KEY, JSON.stringify({ generatedAt: Date.now(), data: fresh }), {
          httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'public, max-age=60' },
        })
        .catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(putPromise);
      else await putPromise;
    }
    return fresh;
  } catch (err) {
    if (existingIso && (!staleR2 || isOlderBootstrapStats(staleR2.stats, existingIso.stats))) {
      return existingIso;
    }
    if (staleR2) {
      seedLiveStatsFromBootstrap(staleR2.stats);
      setCachedAtlasEntries(staleR2.atlas);
      return staleR2;
    }
    throw err;
  }
}

export function resetWorkerCachesForTest(): void {
  isoCache.clear();
  refreshLeases.clear();
  staleMajorityCheckAt.clear();
  repeatOwnerHealAt.clear();
  atlasEntryCache.clear();
  anonHitsByIp.clear();
  donateHitsByIp.clear();
  pendingSiteMetrics.clear();
  lastMetricsFlushMs = 0;
  liveStatsCache = null;
}
