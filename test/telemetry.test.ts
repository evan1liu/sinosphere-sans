import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  CLIENT_CONTAINERS,
  MAX_TELEMETRY_BATCH,
  classifyClientContainer,
  getDailyRollupForEvent,
  normalizeRouteTemplate,
  sanitizeErrorCode,
  sanitizeTelemetryEvent,
  statusClassFromCode,
} from '$lib/domain/telemetry';
import { handleTelemetryBatch, recordApiTelemetry, writeAePoint } from '$lib/server/api/telemetry';
import { handleApiRequest, resetWorkerCachesForTest } from '$lib/server/api/router';
import { flushTelemetry, initTelemetryListeners, resetTelemetryForTest, trackEvent } from '$lib/utils/telemetry';
import type { AnalyticsEngineDataPoint, D1Database, D1PreparedStatement } from '$lib/server/api/d1Types';

function createMockD1({ includeDailyMetrics = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const files = ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql', '0007_drawing_stroke_count.sql', '0008_drawing_meta_blob.sql'];
  if (includeDailyMetrics) files.push('0006_daily_metrics.sql');
  for (const f of files) sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  let batchCalls = 0, prepareCalls = 0;
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement & { _sql: string } => ({
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async <T>() => { const r = sqlite.prepare(sql).get(...(params as never[])); return (r === undefined ? null : r) as T | null; },
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(params as never[])) as T[], success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...(params as never[])).changes) || 0 } }),
    _sql: sql,
  });
  const db: D1Database & { sqlite: DatabaseSync; batchCalls: number; prepareCalls: number } = {
    sqlite,
    get batchCalls() { return batchCalls; },
    get prepareCalls() { return prepareCalls; },
    prepare(sql: string) { prepareCalls += 1; return makeStmt(sql); },
    async batch<T>(stmts: D1PreparedStatement[]) {
      batchCalls += 1;
      const out = [];
      for (const s of stmts) {
        const sql = (s as D1PreparedStatement & { _sql: string })._sql;
        out.push(/^\s*SELECT\b/i.test(sql) ? await s.all<T>() : await s.run());
      }
      return out as never;
    },
  };
  return db;
}

const createMockAe = () => {
  const points: AnalyticsEngineDataPoint[] = [];
  return { points, writeDataPoint: (pt?: AnalyticsEngineDataPoint) => { if (pt) points.push(pt); } };
};

describe('telemetry domain, server AE/D1 rollup & client queue', () => {
  it('enforces closed container/route/event vocabulary and zero PII', () => {
    const validSet = new Set<string>(CLIENT_CONTAINERS);
    for (const [ua, expected] of [
      ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21F79 Twitter for iPhone', 'x_ios'],
      ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1', 'kakaotalk'],
      ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.2.0', 'line'],
      ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21E219 Barcelona 324.0', 'threads'],
      ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 NAVER(inapp; search; 12.6)', 'naver'],
      ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'bot'],
      ['', 'other_desktop'],
    ] as const) {
      const got = classifyClientContainer(ua);
      expect(got).toBe(expected);
      expect(validSet.has(got)).toBe(true);
    }

    expect(normalizeRouteTemplate('/api/bootstrap?x=1')).toBe('/api/bootstrap');
    expect(normalizeRouteTemplate('/char/%E6%84%9B')).toBe('/char/:char');
    expect(normalizeRouteTemplate('/api/contributors/anon_secret1/runs?cursor=c')).toBe('/api/contributors/:id/runs');
    expect(normalizeRouteTemplate('/r/k9m2p4x7')).toBe('/r/:id');
    expect(normalizeRouteTemplate('/api/replays/k9m2p4x7')).toBe('/api/replays/:id');
    expect(normalizeRouteTemplate('/api/og/run/k9m2p4x7.png')).toBe('/api/og/run/:file');
    expect(normalizeRouteTemplate('/api/og/letter/ab12cd34.png')).toBe('/api/og/letter/:file');
    expect(normalizeRouteTemplate('/secret/user@example.com')).toBe('/other');
    expect(sanitizeTelemetryEvent({ name: 'share_save_image', dim: 'results_card', lang: 'en' })).toEqual({ name: 'share_save_image', dim: 'results_card', ptr: '', val: 0, lang: 'en' });
    expect([202, 429, 503].map(statusClassFromCode)).toEqual(['2xx', '4xx', '5xx']);
    expect(sanitizeErrorCode('window:TypeError')).toBe('window:TypeError');
    expect(sanitizeErrorCode('window:user@example.com')).toBe('runtime:unknown');
    expect(sanitizeTelemetryEvent({ name: 'bogus_event' })).toBeNull();
    expect(sanitizeTelemetryEvent({ name: 'drawing_input', ptr: 'pen', lang: 'ja' })).toEqual({ name: 'drawing_input', dim: 'pen', ptr: 'pen', val: 0, lang: 'ja' });
    expect(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'donate_click', dim: 'top_bar', lang: 'ko' })!)).toEqual({ metric: 'donate_click', dim: 'top_bar' });
    expect(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'view_change', dim: 'donations', lang: 'en' })!)).toEqual({ metric: 'view_change', dim: 'donations' });
    expect(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'view_change', dim: 'matrix', lang: 'en' })!)).toBeNull();
  });

  it('writes raw events to AE with ZERO D1 load and coalesces daily rollups', async () => {
    resetWorkerCachesForTest();
    const db = createMockD1({ includeDailyMetrics: true });
    const ae = createMockAe();
    const env = { DB: db, AE: ae };

    const rawRes = await handleTelemetryBatch(
      new Request('https://sinosphere-sans.com/api/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Twitter for iPhone' },
        body: JSON.stringify({ events: [{ name: 'pad_opened', dim: 'jp', ptr: 'touch', lang: 'ja' }, { name: 'char_submitted', dim: 'jp', val: 2 }] }),
      }),
      env
    );
    expect(rawRes.status).toBe(202);
    expect(await rawRes.json()).toEqual({ ok: true, accepted: 2, dropped: 0 });
    expect(ae.points.length).toBe(2);
    expect(db.batchCalls).toBe(0);

    const bg: Promise<unknown>[] = [];
    const mixReq = new Request('https://sinosphere-sans.com/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', 'User-Agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1' },
      body: JSON.stringify({
        events: [
          { name: 'start_drawing', dim: 'matrix', lang: 'ko' }, { name: 'start_drawing', dim: 'letter', lang: 'ko' },
          { name: 'drawing_input', ptr: 'touch' }, { name: 'drawing_input', ptr: 'touch' }, { name: 'drawing_input', ptr: 'pen' },
          { name: 'donate_click', dim: 'post_round' }, { name: 'donate_click', dim: 'top_bar', lang: 'ko' },
          { name: 'donate_click', dim: 'donations_page', lang: 'en' }, { name: 'donate_click', dim: 'font_toast', lang: 'ja' },
          { name: 'round_completed', dim: 'kr', val: 48 }, { name: 'round_abandoned', dim: '3', val: 3, lang: 'ko' },
          { name: 'view_change', dim: 'donations', lang: 'ko' }, { name: 'client_error', dim: 'window:TypeError' }, { name: 'invalid_ev' },
        ],
      }),
    });
    Object.defineProperty(mixReq, 'cf', { value: { country: 'KR' } });
    const mixRes = await handleTelemetryBatch(mixReq, env, { waitUntil: (p) => { bg.push(p); } });
    expect(mixRes.status).toBe(202);
    expect(await mixRes.json()).toEqual({ ok: true, accepted: 13, dropped: 1 });
    await Promise.all(bg);
    expect(db.batchCalls).toBe(1);

    const mBody = (await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), env)).json()) as { metrics: { daily: { days: Record<string, Record<string, unknown>> } } };
    const today = new Date().toISOString().slice(0, 10);
    expect(mBody.metrics.daily.days[today].start_drawing).toBe(2);
    expect(mBody.metrics.daily.days[today].donate_click).toEqual({ donations_page: 1, font_toast: 1, post_round: 1, top_bar: 1 });

    expect(writeAePoint({}, { blobs: ['x'] })).toBe(false);
    recordApiTelemetry(new Request('https://sinosphere-sans.com/api/health'), { DB: db }, null, { route: '/api/health', status: 200, durationMs: 1 });
  });

  it('batches client telemetry queue, flushes via sendBeacon/fetch keepalive, and strips PII', async () => {
    const prev = { window: (globalThis as { window?: unknown }).window, document: (globalThis as { document?: unknown }).document, fetch: globalThis.fetch };
    const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const winL = new Map<string, (ev: unknown) => void>(), docL = new Map<string, () => void>();
    const beacons: Array<{ url: string; payload: Blob | string }> = [], fetches: Array<{ url: unknown; init: RequestInit | undefined }> = [];
    let beaconOk = true;
    (globalThis as { window?: unknown }).window = { addEventListener: (t: string, fn: (ev: unknown) => void) => winL.set(t, fn), removeEventListener: (t: string) => winL.delete(t) };
    (globalThis as { document?: unknown }).document = { visibilityState: 'visible', addEventListener: (t: string, fn: () => void) => docL.set(t, fn), removeEventListener: (t: string) => docL.delete(t) };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { sendBeacon: (url: string, payload: Blob | string) => { beacons.push({ url, payload }); return beaconOk; } } });
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => { fetches.push({ url, init }); return new Response(null, { status: 202 }); }) as typeof fetch;

    try {
      resetTelemetryForTest();
      expect(initTelemetryListeners()).toBe(true);
      expect(trackEvent('unknown_event')).toBe(false);
      winL.get('error')?.({ error: new TypeError('secret evan@example.com'), message: 'secret evan@example.com' });
      winL.get('unhandledrejection')?.({ reason: { name: 'AbortError', message: 'secret token' } });
      ((globalThis as { document: { visibilityState: string } }).document).visibilityState = 'hidden';
      docL.get('visibilitychange')?.();
      expect(beacons.length).toBe(1);
      const beaconText = typeof beacons[0].payload === 'string' ? beacons[0].payload : await beacons[0].payload.text();
      expect(beaconText.includes('secret')).toBe(false);
      expect(JSON.parse(beaconText).events.map((e: { dim: string }) => e.dim)).toEqual(['window:TypeError', 'promise:AbortError']);

      beaconOk = false;
      trackEvent('donate_click', { dim: 'post_round', lang: 'en' });
      winL.get('pagehide')?.({});
      expect(fetches.length).toBe(1);
      expect(fetches[0].init?.keepalive).toBe(true);

      for (let i = 0; i < MAX_TELEMETRY_BATCH; i++) trackEvent('view_change', { dim: 'matrix' });
      expect(fetches.length).toBe(2);
      expect(flushTelemetry(false)).toBe(false);
    } finally {
      resetTelemetryForTest();
      (globalThis as { window?: unknown }).window = prev.window;
      (globalThis as { document?: unknown }).document = prev.document;
      globalThis.fetch = prev.fetch;
      if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
      else delete (globalThis as { navigator?: unknown }).navigator;
    }
  });
});
