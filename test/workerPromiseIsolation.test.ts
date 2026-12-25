import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as routerCache from '$lib/server/api/routerCache';
import {
  cachedJson, edgeKey, isRefreshActive, isoCache, rawJson,
  resetWorkerCachesForTest, runWithRefreshLease, setIsoCacheEntry, singleFlight,
} from '$lib/server/api/routerCache';
import { EMPTY_BOOTSTRAP, fetchBootstrapCached } from '$lib/server/upstream';
import { load as layoutLoad } from '../src/routes/+layout.server';
import { LOGO_CHARS } from '$lib/constants';
import type { D1Database, ExecutionCtx } from '$lib/server/api/d1Types';

function collectServerFiles(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, allTs: boolean) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, allTs);
      else if (e.isFile() && (allTs ? e.name.endsWith('.ts') : e.name.endsWith('.server.ts') || e.name === '+server.ts')) out.push(full);
    }
  };
  walk(path.join(rootDir, 'src/lib/server'), true);
  walk(path.join(rootDir, 'src/routes'), false);
  const hooks = path.join(rootDir, 'src/hooks.server.ts');
  if (fs.existsSync(hooks)) out.push(hooks);
  return out;
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetWorkerCachesForTest();
});

describe('Cloudflare Workers cross-request Promise isolation (#2766)', () => {
  it('contains zero module-level Promise collections anywhere in server code', () => {
    const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
    const serverFiles = collectServerFiles(repoRoot);
    expect(serverFiles.length).toBeGreaterThan(20);

    const forbidden = [
      { name: 'Map<..., Promise>', re: /\bMap<[^>\n]*Promise\b/ },
      { name: 'WeakMap<..., Promise>', re: /\bWeakMap<[^>\n]*Promise\b/ },
      { name: 'Set<Promise>', re: /\bSet<[^>\n]*Promise\b/ },
      { name: 'Record<..., Promise>', re: /\bRecord<[^>\n]*Promise\b/ },
      { name: 'module-level inFlight collection', re: /\binFlight\s*=\s*new\s+(?:Map|WeakMap|Set)\b/ },
    ];
    const violations: string[] = [];
    for (const file of serverFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const { name, re } of forbidden) {
        if (re.test(content)) violations.push(`${path.relative(repoRoot, file)}: ${name}`);
      }
    }
    expect(violations).toEqual([]);
    expect('inFlight' in routerCache).toBe(false);
  });

  it('gives concurrent singleFlight & runWithRefreshLease calls distinct Promises that execute independently', async () => {
    const d1 = deferred<string>();
    const d2 = deferred<string>();
    let calls = 0;
    const p1 = singleFlight('__bootstrap__', () => (++calls === 1 ? d1.promise : d2.promise));
    const p2 = singleFlight('__bootstrap__', () => (++calls === 1 ? d1.promise : d2.promise));

    expect(p1).not.toBe(p2);
    expect(calls).toBe(2);
    expect(isRefreshActive('__bootstrap__')).toBe(true);

    // Rejecting request 1 must not poison request 2's independent Promise
    d1.reject(new Error('Request 1 canceled'));
    d2.resolve('request-2-ok');
    await expect(p1).rejects.toThrow('Request 1 canceled');
    await expect(p2).resolves.toBe('request-2-ok');
    expect(isRefreshActive('__bootstrap__')).toBe(false);

    const r1 = deferred<number>();
    const r2 = deferred<number>();
    let lc = 0;
    const lp1 = runWithRefreshLease('__lease__', () => (++lc === 1 ? r1.promise : r2.promise));
    const lp2 = runWithRefreshLease('__lease__', () => (++lc === 1 ? r1.promise : r2.promise));
    expect(lp1).not.toBe(lp2);
    expect(lc).toBe(2);
    r1.resolve(101);
    r2.resolve(202);
    expect(await Promise.all([lp1, lp2])).toEqual([101, 202]);
  });

  it('deduplicates SWR scheduling via isRefreshActive, releases on settle, and auto-expires after TTL if canceled', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T12:00:00.000Z'));

    expect(isRefreshActive('swr:key')).toBe(false);
    const d = deferred<string>();
    const pending = runWithRefreshLease('swr:key', () => d.promise, 15_000);
    expect(isRefreshActive('swr:key')).toBe(true);
    d.resolve('done');
    await pending;
    expect(isRefreshActive('swr:key')).toBe(false);

    // Unsettled / canceled request must auto-expire after TTL (never permanently wedged)
    void runWithRefreshLease('swr:wedged', () => new Promise<void>(() => {}), 5_000);
    expect(isRefreshActive('swr:wedged')).toBe(true);
    vi.advanceTimersByTime(4_999);
    expect(isRefreshActive('swr:wedged')).toBe(true);
    vi.advanceTimersByTime(1);
    expect(isRefreshActive('swr:wedged')).toBe(false);

    const pathKey = '/api/test-swr';
    setIsoCacheEntry(pathKey, JSON.stringify({ ok: true, v: 1 }), 1_000, 60_000);
    vi.advanceTimersByTime(2_000);

    const bgTasks: Promise<unknown>[] = [];
    const ctx: ExecutionCtx = { waitUntil: (p) => { bgTasks.push(p); } };
    const stalled = deferred<{ ok: boolean; v: number }>();
    let computeCalls = 0;
    const compute = () => (++computeCalls === 1 ? stalled.promise : Promise.resolve({ ok: true, v: 2 }));

    const s1 = await cachedJson(pathKey, { isoTtlMs: 1_000, edgeTtlSec: 10, swrSec: 60 }, ctx, compute);
    const s2 = await cachedJson(pathKey, { isoTtlMs: 1_000, edgeTtlSec: 10, swrSec: 60 }, ctx, compute);
    expect(s1.headers.get('X-Cache')).toBe('ISO-STALE');
    expect(s2.headers.get('X-Cache')).toBe('ISO-STALE');
    expect(bgTasks.length).toBe(1);
    expect(computeCalls).toBe(1);

    // After default 15s lease TTL expires, a new SWR refresh can run even though bg #1 never settled
    vi.advanceTimersByTime(15_000);
    await cachedJson(pathKey, { isoTtlMs: 1_000, edgeTtlSec: 10, swrSec: 60 }, ctx, compute);
    expect(bgTasks.length).toBe(2);
    await bgTasks[1];
    expect(JSON.parse(isoCache.get(pathKey)!.body).v).toBe(2);
  });

  it('still checks Cloudflare Edge Cache on concurrent cold-isolate requests while a refresh lease is active', async () => {
    const bootPayload = { ...EMPTY_BOOTSTRAP, stats: { ...EMPTY_BOOTSTRAP.stats, totalDrawings: 777, updatedAt: '2026-12-25T12:00:00.000Z' } };
    const edgeStore = new Map<string, string>([
      [edgeKey('/api/bootstrap').url, JSON.stringify(bootPayload)],
      [edgeKey('/api/edge-test').url, JSON.stringify({ ok: true, source: 'edge' })],
    ]);
    let edgeMatchCalls = 0;
    const g = globalThis as { caches?: { default?: unknown } };
    const prevCaches = g.caches;
    g.caches = {
      default: {
        async match(req: Request) { edgeMatchCalls += 1; const b = edgeStore.get(req.url); return b ? rawJson(b) : undefined; },
        async put() {},
        async delete() { return true; },
      },
    };
    try {
      const holdBoot = deferred<void>();
      const holdCj = deferred<void>();
      const pA = runWithRefreshLease('__bootstrap__', () => holdBoot.promise, 15_000);
      const pB = runWithRefreshLease('cj:/api/edge-test', () => holdCj.promise, 15_000);
      const unusedDb = { prepare() { throw new Error('Should hit Edge Cache'); }, async batch() { throw new Error('Should hit Edge Cache'); } } as unknown as D1Database;

      expect((await fetchBootstrapCached('https://sinosphere-sans.com', unusedDb, null, null)).stats.totalDrawings).toBe(777);
      const cjRes = await cachedJson('/api/edge-test', { isoTtlMs: 10_000, edgeTtlSec: 30, swrSec: 60 }, null, async () => { throw new Error('Should hit Edge Cache'); });
      expect(cjRes.headers.get('X-Cache')).toBe('EDGE-HIT');
      expect(await cjRes.json()).toEqual({ ok: true, source: 'edge' });
      expect(edgeMatchCalls).toBe(2);

      holdBoot.resolve();
      holdCj.resolve();
      await Promise.all([pA, pB]);
    } finally {
      if (prevCaches === undefined) delete g.caches;
      else g.caches = prevCaches;
    }
  });

  it('degrades +layout.server.ts cleanly when getRequestBootstrap or fetchAtlasBatch rejects', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const rejectedBootstrap = Promise.reject(new Error('Simulated bootstrap failure'));
    rejectedBootstrap.catch(() => {});
    const fromBootErr = await layoutLoad({
      locals: {
        lang: 'en', upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com',
        isProductionHost: true, db: null, bucket: null, ctx: null, bootstrapPromise: rejectedBootstrap,
      },
    } as never);
    expect(fromBootErr?.stats.totalDrawings).toBe(0);
    expect(fromBootErr?.logoAtlas).toEqual({});
    expect(fromBootErr?.dict).toBeTruthy();

    vi.resetModules();
    const logoId = LOGO_CHARS[0].id;
    vi.doMock('$lib/server/upstream', () => ({
      EMPTY_BOOTSTRAP,
      getRequestBootstrap: vi.fn().mockResolvedValue({
        ...EMPTY_BOOTSTRAP, stats: { ...EMPTY_BOOTSTRAP.stats, totalDrawings: 1234 }, counts: { [logoId]: 5 }, atlas: {},
      }),
      fetchAtlasBatch: vi.fn().mockRejectedValue(new Error('Simulated atlas failure')),
    }));
    try {
      const { load: isolatedLoad } = await import('../src/routes/+layout.server');
      const fromAtlasErr = await isolatedLoad({
        locals: {
          lang: 'ja', upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com',
          isProductionHost: false, db: null, bucket: null, ctx: null,
        },
      } as never);
      expect(fromAtlasErr?.stats.totalDrawings).toBe(1234);
      expect(fromAtlasErr?.logoAtlas).toEqual({});
      expect(errSpy).toHaveBeenCalled();
    } finally {
      vi.doUnmock('$lib/server/upstream');
      vi.resetModules();
    }
  });
});
