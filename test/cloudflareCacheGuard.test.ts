import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCloudflareWorkerWrapper, patchWorktopCacheHooks } from '../svelte.config.js';
import { isRetryableD1Error } from '$lib/server/api/storeCore';

vi.mock('$app/environment', () => ({ version: 'build-test-2782', browser: false, dev: false, building: false }));

const ROOT = path.resolve(import.meta.dirname, '..');
const readRepoFile = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const readRepoBuffer = (rel: string) => fs.readFileSync(path.join(ROOT, rel));

const SAMPLE_ADAPTER_WORKER = `var worker_default = {
  async fetch(req, env2, ctx) {
    if (!origin) origin = new URL(req.url).origin;
    await initialized;
    let pragma = req.headers.get("cache-control") || "";
    let res = !pragma.includes("no-cache") && await r2(req);
    if (res) return res;
    let { pathname } = new URL(req.url);
    res = pathname.startsWith("/_app/immutable/")
      ? await env2.ASSETS.fetch(req)
      : await server.respond(req, { platform: { env: env2, ctx, cf: req.cf } });
    pragma = res.headers.get("cache-control") || "";
    return pragma && res.status < 400 ? c(req, res, ctx) : res;
  }
};`;

afterEach(() => vi.restoreAllMocks());

describe('svelte.config.js Cloudflare worktop cache guard & immutable 404 wrapper (#2782)', () => {
  it('enforces source invariants, fail-fast assertions, and removal of unused renameSync', () => {
    const src = readRepoFile('svelte.config.js');
    expect(src).not.toContain('renameSync');
    expect(src).toContain('const __allowWorktopCache = false;');
    expect(src).not.toContain('pathname.startsWith("/api/")');
    expect(src).toContain('throw new Error(');
    expect(src).toContain("res.status >= 400 && new URL(request.url).pathname.startsWith('/_app/immutable/')");
    expect(src).toContain("headers.set('Cache-Control', 'no-store')");
    expect(src).toContain('scheduled: handleScheduled');

    expect(() => patchWorktopCacheHooks('return pragma && res.status < 400 ? c(req, res, ctx) : res;')).toThrow(/read hook/i);
    expect(() =>
      patchWorktopCacheHooks('let pragma = req.headers.get("cache-control") || "";\n    let res = !pragma.includes("no-cache") && await r2(req);')
    ).toThrow(/write hook/i);
  });

  it('disables worktop/cfw.cache across all routes (single caches.default layer owned by routes) while keeping req and req.cf intact', async () => {
    const patched = patchWorktopCacheHooks(SAMPLE_ADAPTER_WORKER);
    const r2 = vi.fn(async () => undefined);
    const c = vi.fn((_req: Request, res: Response) => res);
    let seenReq: Request | null = null;
    let seenCf: unknown = null;
    const server = {
      respond: vi.fn(async (req: Request, opts: { platform: { cf: unknown } }) => {
        seenReq = req;
        seenCf = opts.platform.cf;
        return new Response('ok', { status: 200, headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
      }),
    };
    const assetsFetch = vi.fn(async (req: Request) => {
      seenReq = req;
      return new Response('js', { status: 200, headers: { 'Cache-Control': 'public, immutable, max-age=31536000' } });
    });
    const worker = new Function('r2', 'c', 'server', `let origin; const initialized = Promise.resolve();\n${patched}\nreturn worker_default;`)(
      r2, c, server
    ) as { fetch: (r: Request, e: unknown, ctx: unknown) => Promise<Response> };

    const cf = { country: 'TW', colo: 'TPE' };
    const env = { ASSETS: { fetch: assetsFetch } };
    const ctx = { waitUntil: vi.fn() };

    const allUrls = [
      'https://sinosphere-sans.com/',
      'https://sinosphere-sans.com/about',
      'https://sinosphere-sans.com/_app/immutable/chunks/a.js',
      'https://sinosphere-sans.com/api/bootstrap',
      'https://sinosphere-sans.com/api/atlas?ids=U%2B611B',
      'https://sinosphere-sans.com/api/catalog-page?page=1',
      'https://sinosphere-sans.com/api/history',
      'https://sinosphere-sans.com/api/contributors',
      'https://sinosphere-sans.com/api/glyphs/U%2B611B',
      'https://sinosphere-sans.com/api/ext-font/v2/ext.css',
      'https://sinosphere-sans.com/api/ext-font/v1/20000.woff2',
      'https://sinosphere-sans.com/api/meta/v1/chunk.json',
    ];
    for (const url of allUrls) {
      const req = Object.assign(new Request(url), { cf });
      await worker.fetch(req, env, ctx);
      expect(r2, `worktop cache read must bypass ${url}`).not.toHaveBeenCalled();
      expect(c, `worktop cache write must bypass ${url}`).not.toHaveBeenCalled();
      expect(seenReq).toBe(req);
      if (!url.includes('/_app/immutable/')) expect(seenCf).toBe(cf);
    }
  });

  it('wraps _worker.js to force Cache-Control: no-store on /_app/immutable/* >= 400 and keep scheduled', async () => {
    const handleScheduled = vi.fn();
    let forwardedReq: Request | null = null;
    const svelteWorker = {
      fetch: vi.fn(async (req: Request) => {
        forwardedReq = req;
        const p = new URL(req.url).pathname;
        if (p === '/_app/immutable/nodes/stale.js') return new Response('Not Found', { status: 404, headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'public, immutable, max-age=31536000' } });
        if (p === '/_app/immutable/chunks/err.js') return new Response('Err', { status: 500, headers: { 'Cache-Control': 'public, max-age=3600' } });
        if (p === '/_app/immutable/nodes/fresh.js') return new Response('ok', { status: 200, headers: { 'Cache-Control': 'public, immutable, max-age=31536000' } });
        return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'private, no-cache' } });
      }),
    };
    const body = buildCloudflareWorkerWrapper().replace(/^import\s+.*$/gm, '').replace('export default', 'return');
    const worker = new Function('svelteWorker', 'handleScheduled', body)(svelteWorker, handleScheduled) as {
      fetch: (r: Request, e: unknown, ctx: unknown) => Promise<Response>;
      scheduled: unknown;
    };

    expect(worker.scheduled).toBe(handleScheduled);
    const cf = { country: 'JP' };
    const staleReq = Object.assign(new Request('https://sinosphere-sans.com/_app/immutable/nodes/stale.js'), { cf });
    const staleRes = await worker.fetch(staleReq, {}, {});
    expect(forwardedReq).toBe(staleReq);
    expect((forwardedReq as (Request & { cf?: unknown }) | null)?.cf).toBe(cf);
    expect(staleRes.status).toBe(404);
    expect(staleRes.headers.get('Cache-Control')).toBe('no-store');
    expect(staleRes.headers.get('Content-Type')).toBe('text/plain');
    expect((await worker.fetch(new Request('https://sinosphere-sans.com/_app/immutable/chunks/err.js'), {}, {})).headers.get('Cache-Control')).toBe('no-store');
    expect((await worker.fetch(new Request('https://sinosphere-sans.com/_app/immutable/nodes/fresh.js'), {}, {})).headers.get('Cache-Control')).toBe('public, immutable, max-age=31536000');
    expect((await worker.fetch(new Request('https://sinosphere-sans.com/missing'), {}, {})).headers.get('Cache-Control')).toBe('private, no-cache');
  });
});

describe('src/hooks.server.ts build-versioned home cache & HTML Cache-Control (#2782)', () => {
  it('imports version, includes it in homeCacheKey, and stamps private, no-cache on HTML SSR responses', async () => {
    const src = readRepoFile('src/hooks.server.ts');
    expect(src).toContain("import { version } from '$app/environment'");
    expect(src).toContain("/__ssr_home_html_v3__/${encodeURIComponent(version || 'dev')}/${event.locals.lang}");
    expect(src).toContain("if (isHtmlResponse && !response.headers.has('Cache-Control'))");
    expect(src).toContain("htmlHeaders.set('Cache-Control', 'private, no-cache')");

    const { handle } = await import('../src/hooks.server');
    const pending: Promise<unknown>[] = [];
    const makeEvent = (rawUrl: string, withDb = false) => ({
      url: new URL(rawUrl),
      request: new Request(rawUrl, { headers: { 'Accept-Language': 'en-US,en;q=0.9' } }),
      cookies: { get: () => undefined },
      locals: {} as Record<string, unknown>,
      isDataRequest: false,
      platform: withDb ? { env: { DB: {} }, context: { waitUntil: (p: Promise<unknown>) => { pending.push(p); } } } : undefined,
    });

    const htmlRes = await handle({
      event: makeEvent('https://sinosphere-sans.com/about') as never,
      resolve: async () => new Response('<html>About</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    });
    expect(htmlRes.headers.get('Cache-Control')).toBe('private, no-cache');

    const presetRes = await handle({
      event: makeEvent('https://sinosphere-sans.com/letter') as never,
      resolve: async () => new Response('<html></html>', { status: 200, headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }),
    });
    expect(presetRes.headers.get('Cache-Control')).toBe('no-store');

    const jsonRes = await handle({
      event: makeEvent('https://sinosphere-sans.com/about/__data.json') as never,
      resolve: async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });
    expect(jsonRes.headers.get('Cache-Control')).toBeNull();

    const edgeStore = new Map<string, Response>();
    const g = globalThis as { caches?: { default?: unknown } };
    const prevCaches = g.caches;
    g.caches = {
      default: {
        async match(req: Request) { const h = edgeStore.get(req.url); return h ? h.clone() : undefined; },
        async put(req: Request, res: Response) { edgeStore.set(req.url, res.clone()); },
        async delete(req: Request) { return edgeStore.delete(req.url); },
      },
    };
    try {
      const miss = await handle({
        event: makeEvent('https://sinosphere-sans.com/', true) as never,
        resolve: async () => new Response('<html>Home</html>', { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      });
      await Promise.all(pending);
      expect(miss.headers.get('Cache-Control')).toBe('private, no-cache');
      expect([...edgeStore.keys()]).toEqual([expect.stringContaining('/__ssr_home_html_v3__/build-test-2782/en')]);

      const hit = await handle({
        event: makeEvent('https://sinosphere-sans.com/', true) as never,
        resolve: async () => { throw new Error('Should hit versioned edge cache'); },
      });
      expect(hit.headers.get('X-Cache')).toBe('EDGE-HIT');
      expect(hit.headers.get('Cache-Control')).toBe('private, no-cache');
    } finally {
      if (prevCaches === undefined) delete g.caches;
      else g.caches = prevCaches;
    }
  });
});

describe('src/app.html guard, static icons/manifest & D1 retry (#2782)', () => {
  it('wires capture-phase /_app/immutable/ reload guard (15s cooldown) and icon/manifest links in src/app.html', () => {
    const html = readRepoFile('src/app.html');
    expect(html).toContain('<link rel="icon" href="/favicon.ico"');
    expect(html).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"');
    expect(html).toContain('<link rel="manifest" href="/site.webmanifest"');

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch).toBeTruthy();
    let listener: ((ev: { target?: { tagName?: string; src?: string; href?: string } }) => void) | null = null;
    let captureFlag: unknown = null;
    const reload = vi.fn();
    const store = new Map<string, string>();
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(100_000);
    new Function('window', 'sessionStorage', scriptMatch![1])(
      { addEventListener: (t: string, fn: typeof listener, cap: unknown) => { if (t === 'error') { listener = fn; captureFlag = cap; } }, location: { reload } },
      { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } }
    );

    expect(captureFlag).toBe(true);
    listener!({ target: { tagName: 'IMG', src: 'https://sinosphere-sans.com/_app/immutable/x.png' } });
    listener!({ target: { tagName: 'SCRIPT', src: 'https://sinosphere-sans.com/other.js' } });
    expect(reload).not.toHaveBeenCalled();
    listener!({ target: { tagName: 'SCRIPT', src: 'https://sinosphere-sans.com/_app/immutable/entry/app.old.js' } });
    expect(reload).toHaveBeenCalledTimes(1);
    nowSpy.mockReturnValue(105_000);
    listener!({ target: { tagName: 'LINK', href: 'https://sinosphere-sans.com/_app/immutable/assets/app.old.css' } });
    expect(reload).toHaveBeenCalledTimes(1);
    nowSpy.mockReturnValue(115_000);
    listener!({ target: { tagName: 'LINK', href: 'https://sinosphere-sans.com/_app/immutable/assets/app.old.css' } });
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('ships valid favicon.ico, 180x180 apple-touch-icon PNGs, site.webmanifest, and retryable D1 long-running import', () => {
    const ico = readRepoBuffer('static/favicon.ico');
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1]);
    expect(ico.readUInt16LE(4)).toBeGreaterThanOrEqual(1);

    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const rel of ['static/apple-touch-icon.png', 'static/apple-touch-icon-precomposed.png']) {
      const buf = readRepoBuffer(rel);
      expect(buf.subarray(0, 8).equals(pngMagic)).toBe(true);
      expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
      expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([180, 180]);
    }

    const manifest = JSON.parse(readRepoFile('static/site.webmanifest')) as {
      name?: string; short_name?: string; start_url?: string; icons?: Array<{ src?: string; sizes?: string; type?: string }>;
    };
    expect(manifest.name && manifest.short_name).toBeTruthy();
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons).toEqual(expect.arrayContaining([expect.objectContaining({ src: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' })]));

    expect(isRetryableD1Error(new Error('D1_ERROR: Currently processing a long-running import.'))).toBe(true);
    expect(isRetryableD1Error(new Error('SQLITE_CONSTRAINT: UNIQUE constraint failed'))).toBe(false);
  });
});

describe('Worker hardening: single-layer route caching, stream cancel, 503 R2 guards & waitUntil resilience (#3617)', () => {
  it('strips X-Cache before edge.put, cancels bodies on 304/HEAD, returns 503 no-store on R2 failure, and swallows waitUntil cache rejections', async () => {
    const { GET: extV2Get, HEAD: extV2Head } = await import('../src/routes/api/ext-font/v2/[file]/+server');
    const { GET: metaV1Get, HEAD: metaV1Head } = await import('../src/routes/api/meta/v1/[file]/+server');
    const { cachedJson, resetWorkerCachesForTest } = await import('$lib/server/api/routerCache');

    const edgeStore = new Map<string, Response>();
    let failPut = false;
    let cancelCount = 0;
    const trackBody = (bytes: Uint8Array) =>
      new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(bytes); },
        cancel() { cancelCount++; },
      });

    const g = globalThis as { caches?: { default?: unknown } };
    const prevCaches = g.caches;
    g.caches = {
      default: {
        async match(req: Request) {
          const hit = edgeStore.get(req.url);
          if (!hit) return undefined;
          const buf = new Uint8Array(await hit.clone().arrayBuffer());
          return new Response(trackBody(buf), { status: hit.status, headers: new Headers(hit.headers) });
        },
        async put(req: Request, res: Response) {
          if (failPut) throw new Error('edge put failure');
          edgeStore.set(req.url, res.clone());
        },
        async delete(req: Request) { return edgeStore.delete(req.url); },
      },
    };

    const r2Payloads = new Map<string, Uint8Array>([
      ['ext-font/v2/ext.css', new TextEncoder().encode('@font-face{}')],
      ['meta/v1/20000.json', new TextEncoder().encode('{"ok":1}')],
    ]);
    let failR2 = false;
    const mockBucket = {
      async head(k: string) {
        if (failR2) throw new Error('R2 timeout');
        const v = r2Payloads.get(k);
        return v ? { key: k, size: v.byteLength, etag: 'et1', httpEtag: '"et1"', uploaded: new Date() } : null;
      },
      async get(k: string) {
        if (failR2) throw new Error('R2 timeout');
        const v = r2Payloads.get(k);
        if (!v) return null;
        return {
          key: k, size: v.byteLength, etag: 'et1', httpEtag: '"et1"', uploaded: new Date(),
          body: trackBody(v),
          async arrayBuffer() { return v.slice().buffer; },
          async text() { return new TextDecoder().decode(v); },
          async json() { return JSON.parse(new TextDecoder().decode(v)); },
        };
      },
      async put() { throw new Error('unused'); },
      async createMultipartUpload() { throw new Error('unused'); },
    };

    try {
      const pending: Promise<unknown>[] = [];
      const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
      const mkEvt = (url: string, file: string, init?: RequestInit) => ({
        request: new Request(url, init),
        params: { file },
        locals: { bucket: mockBucket, ctx } as never,
        platform: { env: { FONT_BUCKET: mockBucket }, context: ctx } as never,
      });

      // 1. ext-font/v2 & meta/v1: MISS response has X-Cache: MISS, cached entry has NO X-Cache baked in, 2nd GET is EDGE-HIT
      for (const [fnGet, fnHead, url, file] of [
        [extV2Get, extV2Head, 'https://sinosphere-sans.com/api/ext-font/v2/ext.css', 'ext.css'],
        [metaV1Get, metaV1Head, 'https://sinosphere-sans.com/api/meta/v1/20000.json', '20000.json'],
      ] as const) {
        const miss = await fnGet(mkEvt(url, file) as never);
        expect([miss.status, miss.headers.get('x-cache')]).toEqual([200, 'MISS']);
        await Promise.all(pending.splice(0));
        const stored = [...edgeStore.entries()].find(([k]) => k.endsWith(file))?.[1];
        expect(stored?.headers.get('x-cache')).toBeNull();

        const hit = await fnGet(mkEvt(url, file) as never);
        expect([hit.status, hit.headers.get('x-cache')]).toEqual([200, 'EDGE-HIT']);

        const beforeCancel = cancelCount;
        const notMod = await fnGet(mkEvt(url, file, { headers: { 'If-None-Match': '"et1"' } }) as never);
        expect([notMod.status, notMod.headers.get('x-cache')]).toEqual([304, 'EDGE-HIT']);
        const headHit = await fnHead(mkEvt(url, file, { method: 'HEAD' }) as never);
        expect([headHit.status, headHit.headers.get('x-cache')]).toEqual([200, 'EDGE-HIT']);
        expect(cancelCount).toBe(beforeCancel + 2);
      }

      // 2. R2 get() 304 cancels obj.body; R2 errors return 503 Cache-Control: no-store
      edgeStore.clear();
      const beforeObjCancel = cancelCount;
      expect((await extV2Get(mkEvt('https://sinosphere-sans.com/api/ext-font/v2/ext.css', 'ext.css', { headers: { 'If-None-Match': '"et1"' } }) as never)).status).toBe(304);
      expect((await metaV1Get(mkEvt('https://sinosphere-sans.com/api/meta/v1/20000.json', '20000.json', { headers: { 'If-None-Match': '"et1"' } }) as never)).status).toBe(304);
      expect(cancelCount).toBe(beforeObjCancel + 2);

      failR2 = true;
      for (const res of [
        await extV2Get(mkEvt('https://sinosphere-sans.com/api/ext-font/v2/ext.css', 'ext.css') as never),
        await extV2Head(mkEvt('https://sinosphere-sans.com/api/ext-font/v2/ext.css', 'ext.css', { method: 'HEAD' }) as never),
        await metaV1Get(mkEvt('https://sinosphere-sans.com/api/meta/v1/20000.json', '20000.json') as never),
        await metaV1Head(mkEvt('https://sinosphere-sans.com/api/meta/v1/20000.json', '20000.json', { method: 'HEAD' }) as never),
      ]) {
        expect([res.status, res.headers.get('cache-control')]).toEqual([503, 'no-store']);
      }

      // 3. Rejecting edge.put inside waitUntil never produces an unhandled rejection
      failR2 = false;
      failPut = true;
      resetWorkerCachesForTest();
      await cachedJson('/api/test-waituntil', { isoTtlMs: 1000, edgeTtlSec: 10 }, ctx, async () => ({ ok: true }));
      await extV2Get(mkEvt('https://sinosphere-sans.com/api/ext-font/v2/ext.css', 'ext.css') as never);
      await expect(Promise.all(pending.splice(0))).resolves.toBeDefined();
    } finally {
      if (prevCaches === undefined) delete g.caches;
      else g.caches = prevCaches;
    }
  });
});
