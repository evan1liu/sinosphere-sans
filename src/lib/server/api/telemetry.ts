import {
  MAX_TELEMETRY_BATCH,
  classifyClientContainer,
  getDailyRollupForEvent,
  normalizeRouteTemplate,
  sanitizeTelemetryEvent,
  statusClassFromCode,
} from '$lib/domain/telemetry';
import type { D1Database, ExecutionCtx, WorkerEnv } from './d1Types';

const MAX_TELEMETRY_BYTES = 16384;
const SAFE_METHODS = new Set(['GET', 'POST', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH']);
const SAFE_CACHE_TAGS = new Set(['ISO-HIT', 'ISO-STALE', 'EDGE-HIT', 'R2-HIT', 'MISS', 'ISO-STALE-FALLBACK', 'BYPASS']);
const COUNTRY_RE = /^[A-Z]{2}$/;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
const UPSERT_DAILY_SQL = `INSERT INTO daily_metrics (day, metric, dim, count, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(day, metric, dim) DO UPDATE SET count = daily_metrics.count + excluded.count, updated_at = excluded.updated_at`;

interface CfRequest extends Request {
  cf?: { country?: string };
}

const extractCountry = (req: Request | null | undefined): string => {
  const c = String((req as CfRequest | null | undefined)?.cf?.country || '').trim().toUpperCase();
  return COUNTRY_RE.test(c) ? c : '';
};

const jsonRes = (payload: unknown, status = 200): Response =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS },
  });

export function writeAePoint(
  env: WorkerEnv | null | undefined,
  { blobs = [], doubles = [], indexes = [] }: { blobs?: unknown[]; doubles?: unknown[]; indexes?: unknown[] } = {}
): boolean {
  const ae = env?.AE;
  if (!ae || typeof ae.writeDataPoint !== 'function') return false;
  try {
    ae.writeDataPoint({
      blobs: blobs.map((b) => String(b ?? '').slice(0, 128)),
      doubles: doubles.map((d) => (Number.isFinite(Number(d)) ? Number(d) : 0)),
      indexes: indexes.slice(0, 1).map((i) => String(i ?? '').slice(0, 96)),
    });
    return true;
  } catch {
    return false;
  }
}

export function recordApiTelemetry(
  request: Request | null | undefined,
  env: WorkerEnv | null | undefined,
  ctx: ExecutionCtx | null | undefined,
  { route, status = 200, durationMs = 0, cache = '' }: { route?: string; status?: number; durationMs?: number; cache?: string } = {}
): void {
  if (!env?.AE || typeof env.AE.writeDataPoint !== 'function') return;
  let pathname = route;
  if (!pathname) {
    try { pathname = new URL(request?.url || '/other').pathname; } catch { pathname = '/other'; }
  }
  const normRoute = normalizeRouteTemplate(pathname);
  const code = Number.isFinite(Number(status)) ? Math.max(0, Math.min(999, Math.round(Number(status)))) : 0;
  const ms = Number.isFinite(Number(durationMs)) ? Math.max(0, Math.min(120000, Math.round(Number(durationMs) * 10) / 10)) : 0;
  const rawMethod = String(request?.method || '').toUpperCase();
  const point = {
    indexes: [`api:${normRoute}`],
    blobs: [
      'api',
      normRoute,
      statusClassFromCode(code),
      classifyClientContainer(request?.headers?.get('user-agent') || ''),
      extractCountry(request),
      SAFE_CACHE_TAGS.has(cache) ? cache : '',
      SAFE_METHODS.has(rawMethod) ? rawMethod : 'OTHER',
    ],
    doubles: [ms, code],
  };
  const emit = () => { writeAePoint(env, point); };
  if (ctx?.waitUntil) ctx.waitUntil(Promise.resolve().then(emit));
  else emit();
}

export type DonateCheckoutOutcome = 'created' | 'fallback' | 'invalid' | 'rate_limited' | 'stripe_error';

export function recordDonateCheckoutTelemetry(
  request: Request | null | undefined,
  env: WorkerEnv | null | undefined,
  ctx: ExecutionCtx | null | undefined,
  {
    outcome,
    currency = 'unknown',
    status = 200,
    durationMs = 0,
    amount = 0,
    lang = '',
  }: {
    outcome: DonateCheckoutOutcome;
    currency?: string;
    status?: number;
    durationMs?: number;
    amount?: number;
    lang?: string;
  }
): void {
  const safeCur = String(currency || 'unknown').toLowerCase().replace(/[^a-z]/g, '').slice(0, 8) || 'unknown';
  const safeLang = String(lang || '').slice(0, 12);
  const container = classifyClientContainer(request?.headers?.get('user-agent') || '');
  const country = extractCountry(request);
  const ms = Number.isFinite(Number(durationMs)) ? Math.max(0, Math.min(120000, Math.round(Number(durationMs) * 10) / 10)) : 0;
  const val = Number.isFinite(Number(amount)) ? Math.max(0, Number(amount)) : 0;
  const dim = `${outcome}:${safeCur}`;

  const work = async () => {
    writeAePoint(env, {
      indexes: [`ev:donate_checkout`],
      blobs: ['server', 'donate_checkout', dim, container, country, safeCur, safeLang],
      doubles: [val, status, ms],
    });
    if (env?.DB) {
      const nowIso = new Date().toISOString();
      const day = nowIso.slice(0, 10);
      try {
        await env.DB.prepare(UPSERT_DAILY_SQL).bind(day, 'donate_checkout', dim, 1, nowIso).run();
      } catch { /* daily_metrics table may not exist in tests */ }
    }
  };

  if (ctx?.waitUntil) ctx.waitUntil(work());
  else void work();
}

export async function handleTelemetryBatch(
  request: Request,
  env: WorkerEnv | null | undefined,
  ctx: ExecutionCtx | null = null
): Promise<Response> {
  let rawText = '';
  try { rawText = await request.text(); } catch { return jsonRes({ ok: false, error: 'Unable to read payload.' }, 400); }
  if (!rawText || rawText.length > MAX_TELEMETRY_BYTES) {
    return jsonRes({ ok: false, error: rawText ? 'Payload too large.' : 'Empty payload.' }, rawText ? 413 : 400);
  }
  let parsed: unknown;
  try { parsed = JSON.parse(rawText); } catch { return jsonRes({ ok: false, error: 'Invalid JSON.' }, 400); }
  const list = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { events?: unknown[] } | null)?.events)
      ? (parsed as { events: unknown[] }).events
      : null;
  if (!list) return jsonRes({ ok: false, error: 'Expected events array.' }, 400);

  const container = classifyClientContainer(request?.headers?.get('user-agent') || '');
  const country = extractCountry(request);
  const rollups = new Map<string, { metric: string; dim: string; count: number }>();
  let accepted = 0;
  let dropped = Math.max(0, list.length - MAX_TELEMETRY_BATCH);

  for (const raw of list.slice(0, MAX_TELEMETRY_BATCH)) {
    const ev = sanitizeTelemetryEvent(raw);
    if (!ev) { dropped += 1; continue; }
    accepted += 1;
    writeAePoint(env, {
      indexes: [`ev:${ev.name}`],
      blobs: ['client', ev.name, ev.dim, container, country, ev.ptr, ev.lang],
      doubles: [ev.val, 1],
    });
    const r = getDailyRollupForEvent(ev);
    if (r) {
      const k = `${r.metric}\0${r.dim}`;
      const prev = rollups.get(k);
      if (prev) prev.count += 1;
      else rollups.set(k, { metric: r.metric, dim: r.dim, count: 1 });
    }
  }

  if (rollups.size > 0 && env?.DB) {
    const db = env.DB;
    const nowIso = new Date().toISOString();
    const day = nowIso.slice(0, 10);
    const persist = (async () => {
      try {
        const stmts = Array.from(rollups.values()).map((r) =>
          db.prepare(UPSERT_DAILY_SQL).bind(day, r.metric, r.dim, r.count, nowIso)
        );
        await db.batch(stmts);
      } catch { /* daily_metrics table may not be migrated yet */ }
    })();
    if (ctx?.waitUntil) ctx.waitUntil(persist);
    else await persist;
  }
  return jsonRes({ ok: true, accepted, dropped }, 202);
}

type MetricBucket = Record<string, number | Record<string, number>>;

export async function queryDailyMetrics(
  db: D1Database | null | undefined,
  days = 14
): Promise<{ days: Record<string, MetricBucket>; totals: MetricBucket; windowDays: number }> {
  const windowDays = Math.max(1, Math.min(90, Number(days) || 14));
  const empty = { days: {} as Record<string, MetricBucket>, totals: {} as MetricBucket, windowDays };
  if (!db) return empty;
  try {
    const since = new Date(Date.now() - (windowDays - 1) * 86400000).toISOString().slice(0, 10);
    const res = await db
      .prepare('SELECT day, metric, dim, count FROM daily_metrics WHERE day >= ? ORDER BY day DESC, metric ASC, dim ASC LIMIT 1000')
      .bind(since)
      .all<{ day?: string; metric?: string; dim?: string; count?: number }>();
    const byDay: Record<string, MetricBucket> = {};
    const totals: MetricBucket = {};
    const add = (t: MetricBucket, m: string, d: string, n: number) => {
      if (!d) {
        const cur = t[m];
        t[m] = cur && typeof cur === 'object' ? { ...cur, default: (cur.default || 0) + n } : (Number(cur) || 0) + n;
      } else {
        if (typeof t[m] === 'number') t[m] = { default: t[m] as number };
        const obj = ((t[m] as Record<string, number> | undefined) || {});
        obj[d] = (obj[d] || 0) + n;
        t[m] = obj;
      }
    };
    for (const r of res.results || []) {
      const n = Number(r.count) || 0;
      if (!r.day || !r.metric || n <= 0) continue;
      byDay[r.day] ||= {};
      add(byDay[r.day], r.metric, r.dim || '', n);
      add(totals, r.metric, r.dim || '', n);
    }
    return { days: byDay, totals, windowDays };
  } catch {
    return empty;
  }
}
