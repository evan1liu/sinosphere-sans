import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  CLIENT_CONTAINERS, MAX_TELEMETRY_BATCH, classifyClientContainer, getDailyRollupForEvent,
  normalizeRouteTemplate, sanitizeErrorCode, sanitizeTelemetryEvent, statusClassFromCode,
} from '../shared/telemetry.js';
import { handleTelemetryBatch, recordApiTelemetry, writeAePoint } from '../worker/telemetry.js';
import { handleApiRequest, resetWorkerCachesForTest } from '../worker/index.js';
import { flushTelemetry, initTelemetryListeners, isInAppWebView, resetTelemetryForTest, trackEvent } from '../src/utils/telemetry.js';

function createMockD1({ includeDailyMetrics = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  const files = ['0001_init.sql', '0002_sessions.sql', '0003_owner_idx.sql', '0004_letters_and_metrics.sql', '0005_perf_indexes.sql'];
  if (includeDailyMetrics) files.push('0006_daily_metrics.sql');
  for (const f of files) sqlite.exec(fs.readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  let batchCalls = 0, prepareCalls = 0;
  const makeStmt = (sql, params = []) => ({
    bind: (...args) => makeStmt(sql, args),
    first: async () => { const r = sqlite.prepare(sql).get(...params); return r === undefined ? null : r; },
    all: async () => ({ results: sqlite.prepare(sql).all(...params), success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) || 0 } }),
    _sql: sql,
  });
  return {
    sqlite,
    get batchCalls() { return batchCalls; },
    get prepareCalls() { return prepareCalls; },
    prepare(sql) { prepareCalls += 1; return makeStmt(sql); },
    async batch(stmts) {
      batchCalls += 1;
      const out = [];
      for (const s of stmts) out.push(/^\s*SELECT\b/i.test(s._sql) ? await s.all() : await s.run());
      return out;
    },
  };
}

const createMockAe = () => { const points = []; return { points, writeDataPoint: (pt) => points.push(pt) }; };

test('container classifier, route normalizer, error sanitizer, and event sanitizer enforce closed vocabulary', () => {
  const validSet = new Set(CLIENT_CONTAINERS);
  const uas = [
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21F79 Twitter for iPhone', 'x_ios'],
    ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36 TwitterAndroid', 'x_android'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1', 'kakaotalk'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.2.0', 'line'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21E219 Barcelona 324.0', 'threads'],
    ['Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 NAVER(inapp; search; 12.6)', 'naver'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 MicroMessenger/8.0.48', 'wechat'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/450.0]', 'facebook'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148', 'ios_webview'],
    ['Mozilla/5.0 (Linux; Android 14; SM-S918N; wv) AppleWebKit/537.36 Chrome/123.0 Mobile Safari/537.36', 'android_webview'],
    ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1', 'safari_ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/125.0 Safari/537.36', 'chrome_desktop'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0', 'firefox'],
    ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'bot'],
    ['', 'other_desktop'],
  ];
  for (const [ua, expected] of uas) {
    const got = classifyClientContainer(ua);
    assert.equal(got, expected, ua);
    assert.ok(validSet.has(got));
  }

  assert.equal(normalizeRouteTemplate('/api/bootstrap?x=1'), '/api/bootstrap');
  assert.equal(normalizeRouteTemplate('/char/%E6%84%9B'), '/char/:char');
  assert.equal(normalizeRouteTemplate('/char/%F0%B0%BB%9E?region=kr'), '/char/:char');
  assert.equal(normalizeRouteTemplate('/letter'), '/letter');
  assert.equal(normalizeRouteTemplate('/history/'), '/history');
  assert.equal(normalizeRouteTemplate('/contributors?contributor=anon_1'), '/contributors');
  assert.equal(normalizeRouteTemplate('/about'), '/about');
  assert.equal(normalizeRouteTemplate('/donations'), '/donations');
  assert.equal(normalizeRouteTemplate('/api/glyphs/U%2B5C71'), '/api/glyphs/:id');
  assert.equal(normalizeRouteTemplate('/api/letters/ab12cd34'), '/api/letters/:id');
  assert.equal(normalizeRouteTemplate('/api/contributors/anon_secret1/runs?cursor=c'), '/api/contributors/:id/runs');
  assert.equal(normalizeRouteTemplate('/sitemap-chars-2.xml'), '/seo');
  assert.equal(normalizeRouteTemplate('/secret/user@example.com'), '/other');

  assert.deepEqual([202, 429, 503].map(statusClassFromCode), ['2xx', '4xx', '5xx']);
  assert.equal(sanitizeErrorCode('window:TypeError'), 'window:TypeError');
  assert.equal(sanitizeErrorCode('window:user@example.com'), 'runtime:unknown');
  assert.equal(sanitizeErrorCode('https://evil.test/x'), 'runtime:unknown');

  assert.equal(sanitizeTelemetryEvent({ name: 'bogus_event' }), null);
  assert.equal(sanitizeTelemetryEvent({ name: 'drawing_input', dim: 'gamepad' }), null);
  assert.deepEqual(sanitizeTelemetryEvent({ name: 'drawing_input', ptr: 'pen', lang: 'ja' }), { name: 'drawing_input', dim: 'pen', ptr: 'pen', val: 0, lang: 'ja' });
  assert.deepEqual(sanitizeTelemetryEvent({ name: 'donate_click', dim: 'evil@a.com', lang: 'bad' }), { name: 'donate_click', dim: 'other', ptr: '', val: 0, lang: '' });
  assert.deepEqual(sanitizeTelemetryEvent({ name: 'api_retry', dim: '/api/contributors/anon_secret99/runs:503', val: 999999 }), { name: 'api_retry', dim: '/api/contributors/:id/runs:503', ptr: '', val: 60000, lang: '' });
  assert.equal(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'char_submitted', dim: 'kr', val: 5 })), null);
  assert.deepEqual(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'donate_click', dim: 'post_round' })), { metric: 'donate_click', dim: 'post_round' });
  assert.deepEqual(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'donate_click', dim: 'header_coffee', lang: 'ko' })), { metric: 'donate_click', dim: 'header_coffee' });
  assert.deepEqual(sanitizeTelemetryEvent({ name: 'round_abandoned', dim: '4', val: 4, lang: 'ja' }), { name: 'round_abandoned', dim: '4', ptr: '', val: 4, lang: 'ja' });
  assert.deepEqual(sanitizeTelemetryEvent({ name: 'round_abandoned', dim: '99', lang: 'en' }), { name: 'round_abandoned', dim: '', ptr: '', val: 0, lang: 'en' });
  assert.deepEqual(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'round_abandoned', dim: '4' })), { metric: 'round_abandoned', dim: '' });
  assert.deepEqual(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'view_change', dim: 'donations', lang: 'en' })), { metric: 'view_change', dim: 'donations' });
  assert.equal(getDailyRollupForEvent(sanitizeTelemetryEvent({ name: 'view_change', dim: 'matrix', lang: 'en' })), null);
});

test('POST /api/telemetry writes raw events to AE with ZERO D1 load and batches only daily rollups', async () => {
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
  assert.equal(rawRes.status, 202);
  assert.deepEqual(await rawRes.json(), { ok: true, accepted: 2, dropped: 0 });
  assert.equal(ae.points.length, 2);
  assert.equal(ae.points[0].blobs[3], 'x_ios');
  assert.equal(db.batchCalls, 0, 'Raw non-rollup events must incur ZERO D1 calls');
  assert.equal(db.prepareCalls, 0);

  const rollupBg = [];
  const mixReq = new Request('https://sinosphere-sans.com/api/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain', 'User-Agent': 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1' },
    body: JSON.stringify({
      events: [
        { name: 'start_drawing', dim: 'matrix', lang: 'ko' }, { name: 'start_drawing', dim: 'letter', lang: 'ko' },
        { name: 'drawing_input', ptr: 'touch' }, { name: 'drawing_input', ptr: 'touch' }, { name: 'drawing_input', ptr: 'pen' },
        { name: 'donate_click', dim: 'post_round' }, { name: 'donate_click', dim: 'header_coffee', lang: 'ko' },
        { name: 'round_completed', dim: 'kr', val: 48 }, { name: 'round_abandoned', dim: '3', val: 3, lang: 'ko' },
        { name: 'view_change', dim: 'donations', lang: 'ko' },
        { name: 'client_error', dim: 'window:TypeError' }, { name: 'invalid_ev' },
      ],
    }),
  });
  Object.defineProperty(mixReq, 'cf', { value: { country: 'KR' } });
  const mixRes = await handleTelemetryBatch(mixReq, env, { waitUntil: (p) => rollupBg.push(p) });
  assert.equal(mixRes.status, 202);
  assert.deepEqual(await mixRes.json(), { ok: true, accepted: 11, dropped: 1 });
  assert.equal(ae.points[2].blobs[3], 'kakaotalk');
  assert.equal(ae.points[2].blobs[4], 'KR');
  assert.equal(rollupBg.length, 1);
  await Promise.all(rollupBg);
  assert.equal(db.batchCalls, 1);
  assert.equal(db.prepareCalls, 9, 'Duplicate (metric, dim) rollups must coalesce before D1');

  const mBody = await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), env)).json();
  const today = new Date().toISOString().slice(0, 10);
  assert.equal(mBody.metrics.daily.days[today].start_drawing, 2);
  assert.equal(mBody.metrics.daily.days[today].round_completed, 1);
  assert.equal(mBody.metrics.daily.days[today].round_abandoned, 1);
  assert.deepEqual(mBody.metrics.daily.days[today].drawing_input, { pen: 1, touch: 2 });
  assert.deepEqual(mBody.metrics.daily.days[today].donate_click, { header_coffee: 1, post_round: 1 });
  assert.deepEqual(mBody.metrics.daily.days[today].view_change, { donations: 1 });

  const over = Array.from({ length: MAX_TELEMETRY_BATCH + 4 }, () => ({ name: 'view_change', dim: 'matrix' }));
  assert.deepEqual(await (await handleTelemetryBatch(new Request('https://sinosphere-sans.com/api/telemetry', { method: 'POST', body: JSON.stringify({ events: over }) }), env)).json(), { ok: true, accepted: MAX_TELEMETRY_BATCH, dropped: 4 });
  assert.equal((await handleTelemetryBatch(new Request('https://sinosphere-sans.com/api/telemetry', { method: 'POST', body: '{bad' }), env)).status, 400);
  assert.equal((await handleTelemetryBatch(new Request('https://sinosphere-sans.com/api/telemetry', { method: 'POST', body: 'x'.repeat(20000) }), env)).status, 413);
});

test('API latency/status AE writes, missing daily_metrics fallback, and zero-PII enforcement', async () => {
  resetWorkerCachesForTest();
  const dbNoDaily = createMockD1({ includeDailyMetrics: false });
  assert.equal(writeAePoint({}, { blobs: ['x'] }), false);
  const noMig = await handleApiRequest(
    new Request('https://sinosphere-sans.com/api/telemetry', { method: 'POST', body: JSON.stringify({ events: [{ name: 'donate_click', dim: 'header' }] }) }),
    { DB: dbNoDaily, AE: { writeDataPoint() { throw new Error('AE err'); } } }
  );
  assert.equal(noMig.status, 202);
  assert.deepEqual((await (await handleApiRequest(new Request('https://sinosphere-sans.com/api/metrics'), { DB: dbNoDaily })).json()).metrics.daily, { days: {}, totals: {}, windowDays: 14 });

  const noAeBg = [];
  recordApiTelemetry(new Request('https://sinosphere-sans.com/api/health'), { DB: dbNoDaily }, { waitUntil: (p) => noAeBg.push(p) }, { route: '/api/health', status: 200, durationMs: 1 });
  assert.equal(noAeBg.length, 0);

  const db = createMockD1({ includeDailyMetrics: true });
  const ae = createMockAe();
  const env = { DB: db, AE: ae };
  const bg = [];
  const ctx = { waitUntil: (p) => bg.push(p) };
  const lineUa = 'Mozilla/5.0 (iPhone; UniqueBuild999) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.2.0';
  const mkReq = (path, init = {}) => {
    const r = new Request(`https://sinosphere-sans.com${path}`, {
      ...init,
      headers: { 'User-Agent': lineUa, 'cf-connecting-ip': '203.0.113.77', cookie: 'ss_uid=secret_cookie_999', ...(init.headers || {}) },
    });
    Object.defineProperty(r, 'cf', { value: { country: 'JP' } });
    return r;
  };

  assert.equal((await handleApiRequest(mkReq('/api/bootstrap'), env, ctx)).headers.get('X-Cache'), 'MISS');
  assert.equal((await handleApiRequest(mkReq('/api/bootstrap'), env, ctx)).headers.get('X-Cache'), 'ISO-HIT');
  assert.equal((await handleApiRequest(mkReq('/api/glyphs/U%2B5C71'), env, ctx)).status, 200);
  assert.equal((await handleApiRequest(mkReq('/api/contributors/anon_secret_888/runs?q=SecretSearch'), env, ctx)).status, 404);
  assert.equal((await handleApiRequest(mkReq('/api/metrics'), { DB: { prepare() { throw new Error('db down'); }, batch() { throw new Error('db down'); } }, AE: ae }, ctx)).status, 500);
  await handleApiRequest(mkReq('/api/telemetry', {
    method: 'POST',
    body: JSON.stringify({
      ip: '203.0.113.77', nickname: 'SecretNick',
      events: [{ name: 'donate_click', dim: 'evan@secret.test', ptr: 'SecretNick' }, { name: 'client_error', dim: 'window:https://evil.test/secret' }],
    }),
  }), env, ctx);
  await Promise.all(bg);

  const apiPts = ae.points.filter((p) => p.blobs[0] === 'api');
  assert.deepEqual(apiPts[0].blobs, ['api', '/api/bootstrap', '2xx', 'line', 'JP', 'MISS', 'GET']);
  assert.deepEqual(apiPts[1].blobs, ['api', '/api/bootstrap', '2xx', 'line', 'JP', 'ISO-HIT', 'GET']);
  assert.deepEqual(apiPts[2].blobs, ['api', '/api/glyphs/:id', '2xx', 'line', 'JP', 'MISS', 'GET']);
  assert.deepEqual(apiPts[3].blobs, ['api', '/api/contributors/:id/runs', '4xx', 'line', 'JP', '', 'GET']);
  assert.deepEqual(apiPts[4].blobs, ['api', '/api/metrics', '5xx', 'line', 'JP', '', 'GET']);
  assert.ok(apiPts.every((p) => p.doubles[0] >= 0 && p.doubles[1] >= 200));

  const dump = JSON.stringify({ ae: ae.points, d1: db.sqlite.prepare('SELECT * FROM daily_metrics').all() });
  for (const pii of ['203.0.113.77', 'secret_cookie_999', 'anon_secret_888', 'UniqueBuild999', 'SecretSearch', 'SecretNick', 'evan@secret.test', 'https://evil.test']) {
    assert.ok(!dump.includes(pii), `PII leaked into telemetry: ${pii}`);
  }
});

test('Client telemetry queue batches, flushes via sendBeacon/fetch keepalive, and sanitizes passive errors', async () => {
  const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const winL = new Map(), docL = new Map(), beacons = [], fetches = [];
  let beaconOk = true;
  globalThis.window = { addEventListener: (t, fn) => winL.set(t, fn), removeEventListener: (t) => winL.delete(t) };
  globalThis.document = { visibilityState: 'visible', addEventListener: (t, fn) => docL.set(t, fn), removeEventListener: (t) => docL.delete(t) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { sendBeacon: (url, payload) => { beacons.push({ url, payload }); return beaconOk; } },
  });
  globalThis.fetch = async (url, init) => { fetches.push({ url, init }); return new Response(null, { status: 202 }); };

  try {
    resetTelemetryForTest();
    assert.equal(initTelemetryListeners(), true);
    assert.equal(trackEvent('unknown_event'), false);

    winL.get('error')({ error: new TypeError('secret evan@example.com'), message: 'secret evan@example.com' });
    winL.get('unhandledrejection')({ reason: { name: 'AbortError', message: 'secret token' } });
    winL.get('unhandledrejection')({ reason: { name: 'lowercase_secret_name' } });

    globalThis.document.visibilityState = 'hidden';
    docL.get('visibilitychange')();
    assert.equal(beacons.length, 1);
    const beaconText = typeof beacons[0].payload === 'string' ? beacons[0].payload : await beacons[0].payload.text();
    assert.deepEqual(JSON.parse(beaconText).events.map((e) => e.dim), ['window:TypeError', 'promise:AbortError', 'promise:Rejection']);
    assert.ok(!beaconText.includes('secret') && !beaconText.includes('evan@example.com'));

    beaconOk = false;
    trackEvent('donate_click', { dim: 'post_round', lang: 'en' });
    winL.get('pagehide')();
    assert.equal(fetches.length, 1);
    assert.equal(fetches[0].init.keepalive, true);

    for (let i = 0; i < MAX_TELEMETRY_BATCH; i++) trackEvent('view_change', { dim: 'matrix' });
    assert.equal(fetches.length, 2);
    assert.equal(JSON.parse(fetches[1].init.body).events.length, MAX_TELEMETRY_BATCH);
    assert.equal(flushTelemetry(false), false);
  } finally {
    resetTelemetryForTest();
    globalThis.window = prev.window;
    globalThis.document = prev.document;
    globalThis.fetch = prev.fetch;
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }
});

test('isInAppWebView detects social/messaging WebViews and ignores normal browsers, bots, and SSR', () => {
  const inAppUas = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/21F79 Twitter for iPhone',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124.0 Mobile Safari/537.36 TwitterAndroid',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 KAKAOTALK 10.6.1',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 Safari Line/14.2.0',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 [FBAN/FBIOS;FBAV/450.0]',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21F79 Instagram 330.0',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/21E219 Threads 324.0',
    'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 MicroMessenger/8.0.48',
    'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 NAVER(inapp; search; 12.6)',
  ];
  for (const ua of inAppUas) {
    assert.equal(isInAppWebView(ua), true, `Expected true for in-app UA: ${ua}`);
  }

  const normalUas = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 CriOS/125.0 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/125.0.0.0 Mobile Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 Version/17.5 Safari/605.1.15',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 Chrome/125.0 Safari/537.36',
    'Mozilla/5.0 (X11; Linux x86_64; rv:126.0) Gecko/20100101 Firefox/126.0',
    'Twitterbot/1.0',
    'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    '',
  ];
  for (const ua of normalUas) {
    assert.equal(isInAppWebView(ua), false, `Expected false for normal/bot UA: ${ua}`);
  }

  // Safe SSR / undefined navigator fallback
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  try {
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: undefined });
    assert.equal(isInAppWebView(), false);
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'KAKAOTALK 10.6.1' } });
    assert.equal(isInAppWebView(), true);
  } finally {
    if (navDesc) Object.defineProperty(globalThis, 'navigator', navDesc);
    else delete globalThis.navigator;
  }
});
