import {
  MAX_TELEMETRY_BATCH, classifyClientContainer, getDailyRollupForEvent,
  normalizeRouteTemplate, sanitizeTelemetryEvent, statusClassFromCode,
} from '../shared/telemetry.js';

const MAX_TELEMETRY_BYTES = 16384;
const SAFE_METHODS = new Set(['GET', 'POST', 'HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH']);
const SAFE_CACHE_TAGS = new Set(['ISO-HIT', 'ISO-STALE', 'EDGE-HIT', 'MISS', 'ISO-STALE-FALLBACK', 'BYPASS']);
const COUNTRY_RE = /^[A-Z]{2}$/;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};
const UPSERT_DAILY_SQL = `INSERT INTO daily_metrics (day, metric, dim, count, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(day, metric, dim) DO UPDATE SET count = daily_metrics.count + excluded.count, updated_at = excluded.updated_at`;

const extractCountry = (req) => {
  const c = String(req?.cf?.country || '').trim().toUpperCase();
  return COUNTRY_RE.test(c) ? c : '';
};
const jsonRes = (payload, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...CORS },
  });

export function writeAePoint(env, { blobs = [], doubles = [], indexes = [] } = {}) {
  const ae = env?.AE;
  if (!ae || typeof ae.writeDataPoint !== 'function') return false;
  try {
    ae.writeDataPoint({
      blobs: blobs.map((b) => String(b ?? '').slice(0, 128)),
      doubles: doubles.map((d) => (Number.isFinite(Number(d)) ? Number(d) : 0)),
      indexes: indexes.slice(0, 1).map((i) => String(i ?? '').slice(0, 96)),
    });
    return true;
  } catch { return false; }
}

export function recordApiTelemetry(request, env, ctx, { route, status = 200, durationMs = 0, cache = '' } = {}) {
  if (!env?.AE || typeof env.AE.writeDataPoint !== 'function') return;
  let pathname = route;
  if (!pathname) { try { pathname = new URL(request.url).pathname; } catch { pathname = '/other'; } }
  const normRoute = normalizeRouteTemplate(pathname);
  const code = Number.isFinite(Number(status)) ? Math.max(0, Math.min(999, Math.round(Number(status)))) : 0;
  const ms = Number.isFinite(Number(durationMs)) ? Math.max(0, Math.min(120000, Math.round(Number(durationMs) * 10) / 10)) : 0;
  const rawMethod = String(request?.method || '').toUpperCase();
  const point = {
    indexes: [`api:${normRoute}`],
    blobs: [
      'api', normRoute, statusClassFromCode(code),
      classifyClientContainer(request?.headers?.get('user-agent') || ''),
      extractCountry(request), SAFE_CACHE_TAGS.has(cache) ? cache : '',
      SAFE_METHODS.has(rawMethod) ? rawMethod : 'OTHER',
    ],
    doubles: [ms, code],
  };
  const emit = () => { writeAePoint(env, point); };
  if (ctx?.waitUntil) ctx.waitUntil(Promise.resolve().then(emit));
  else emit();
}

export async function handleTelemetryBatch(request, env, ctx = null) {
  let rawText = '';
  try { rawText = await request.text(); } catch { return jsonRes({ ok: false, error: 'Unable to read payload.' }, 400); }
  if (!rawText || rawText.length > MAX_TELEMETRY_BYTES) {
    return jsonRes({ ok: false, error: rawText ? 'Payload too large.' : 'Empty payload.' }, rawText ? 413 : 400);
  }
  let parsed;
  try { parsed = JSON.parse(rawText); } catch { return jsonRes({ ok: false, error: 'Invalid JSON.' }, 400); }
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.events) ? parsed.events : null;
  if (!list) return jsonRes({ ok: false, error: 'Expected events array.' }, 400);

  const container = classifyClientContainer(request?.headers?.get('user-agent') || '');
  const country = extractCountry(request);
  const rollups = new Map();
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
    const nowIso = new Date().toISOString();
    const day = nowIso.slice(0, 10);
    const persist = (async () => {
      try {
        const stmts = Array.from(rollups.values()).map((r) => env.DB.prepare(UPSERT_DAILY_SQL).bind(day, r.metric, r.dim, r.count, nowIso));
        await env.DB.batch(stmts);
      } catch { /* daily_metrics table may not be migrated yet */ }
    })();
    if (ctx?.waitUntil) ctx.waitUntil(persist);
    else await persist;
  }
  return jsonRes({ ok: true, accepted, dropped }, 202);
}

export async function queryDailyMetrics(db, days = 14) {
  const windowDays = Math.max(1, Math.min(90, Number(days) || 14));
  const empty = { days: {}, totals: {}, windowDays };
  if (!db) return empty;
  try {
    const since = new Date(Date.now() - (windowDays - 1) * 86400000).toISOString().slice(0, 10);
    const { results = [] } = await db
      .prepare('SELECT day, metric, dim, count FROM daily_metrics WHERE day >= ? ORDER BY day DESC, metric ASC, dim ASC LIMIT 1000')
      .bind(since).all();
    const byDay = {}, totals = {};
    const add = (t, m, d, n) => {
      if (!d) t[m] = t[m] && typeof t[m] === 'object' ? { ...t[m], default: (t[m].default || 0) + n } : (t[m] || 0) + n;
      else {
        if (typeof t[m] === 'number') t[m] = { default: t[m] };
        t[m] = t[m] || {};
        t[m][d] = (t[m][d] || 0) + n;
      }
    };
    for (const r of results) {
      const n = Number(r.count) || 0;
      if (!r.day || !r.metric || n <= 0) continue;
      add((byDay[r.day] ||= {}), r.metric, r.dim || '', n);
      add(totals, r.metric, r.dim || '', n);
    }
    return { days: byDay, totals, windowDays };
  } catch { return empty; }
}
