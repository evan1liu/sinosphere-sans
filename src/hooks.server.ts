import type { Handle, HandleServerError } from '@sveltejs/kit';
import { version } from '$app/environment';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { detectRequestLanguage } from '$lib/server/i18n';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import { resolveUpstreamOrigin, UPSTREAM_UA } from '$lib/server/upstream';
import { handleApiRequest } from '$lib/server/api/router';
import { isBinaryWriteEnabled, setDbBinaryWrites } from '$lib/server/api/d1Types';
import { isMyFontEnabled } from '$lib/server/featureFlags';
import { edgeKey, getEdgeCache } from '$lib/server/api/routerCache';

const LOCAL_API_PATHS = new Set([
  '/api/catalog-page',
  '/api/round',
  '/api/glyph-meta',
  '/api/i18n',
  '/api/font.ttf',
  '/api/font.zip',
  '/api/font.css',
  '/api/font-manifest',
  '/api/admin/rebuild-font',
  '/api/donate/checkout',
  '/api/tts',
]);

const LEGACY_REDIRECT_HOSTS = new Set(['www.sinosphere-sans.com', 'sinosphere-sans.pages.dev']);
const WORKERS_DEV_REDIRECT_RE = /^sinosphere-sans\.[^.]+\.workers\.dev$/i;

function isPreviewHostname(hostname: string): boolean {
  return hostname.endsWith('.pages.dev') || hostname.endsWith('.workers.dev');
}

function decorateResponse(
  res: Response,
  isPreviewHost: boolean,
  backendTag?: 'sveltekit-d1' | 'upstream-proxy'
): Response {
  const needsNoindex = isPreviewHost;
  const needsBackend = Boolean(backendTag && !res.headers.has('X-Sinosphere-Backend'));
  if (!needsNoindex && !needsBackend) return res;
  const headers = new Headers(res.headers);
  if (needsNoindex) headers.set('X-Robots-Tag', 'noindex, nofollow');
  if (needsBackend && backendTag) headers.set('X-Sinosphere-Backend', backendTag);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

async function proxyUpstreamApi(
  request: Request,
  url: URL,
  upstreamOrigin: string,
  isPreviewHost: boolean
): Promise<Response> {
  let upstreamHost = '';
  try {
    upstreamHost = new URL(upstreamOrigin).hostname.toLowerCase();
  } catch {
    upstreamHost = '';
  }
  if (!upstreamHost || upstreamHost === url.hostname.toLowerCase()) {
    return new Response(JSON.stringify({ ok: false, error: 'Database unavailable.' }), {
      status: 503,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        ...(isPreviewHost ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
      },
    });
  }

  const targetUrl = `${upstreamOrigin}${url.pathname}${url.search}`;
  const reqHeaders = new Headers();
  reqHeaders.set('User-Agent', UPSTREAM_UA);

  for (const name of ['content-type', 'accept', 'accept-language', 'cookie', 'authorization']) {
    const val = request.headers.get(name);
    if (val) reqHeaders.set(name, val);
  }

  const method = request.method.toUpperCase();
  const hasBody = method !== 'GET' && method !== 'HEAD';

  try {
    const upstreamRes = await fetch(targetUrl, {
      method,
      headers: reqHeaders,
      body: hasBody ? await request.arrayBuffer() : undefined,
      redirect: 'manual',
    });

    const outHeaders = new Headers();
    for (const name of ['content-type', 'cache-control', 'etag', 'vary', 'x-cache']) {
      const val = upstreamRes.headers.get(name);
      if (val) outHeaders.set(name, val);
    }

    const isHttps = url.protocol === 'https:';
    const setCookies =
      typeof upstreamRes.headers.getSetCookie === 'function'
        ? upstreamRes.headers.getSetCookie()
        : upstreamRes.headers.get('set-cookie')
          ? [upstreamRes.headers.get('set-cookie')!]
          : [];
    for (const rawCookie of setCookies) {
      const adjusted = isHttps ? rawCookie : rawCookie.replace(/;\s*Secure\b/gi, '');
      outHeaders.append('set-cookie', adjusted);
    }

    if (isPreviewHost) outHeaders.set('X-Robots-Tag', 'noindex, nofollow');
    outHeaders.set('X-Sinosphere-Backend', 'upstream-proxy');

    return new Response(method === 'HEAD' ? null : upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  } catch {
    return new Response(JSON.stringify({ ok: false, error: 'Upstream API unavailable.' }), {
      status: 502,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Sinosphere-Backend': 'upstream-proxy',
        ...(isPreviewHost ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
      },
    });
  }
}

export const handle: Handle = async ({ event, resolve }) => {
  const { url, request, cookies, platform } = event;
  const hostname = url.hostname.toLowerCase();
  const isProdHost = hostname === 'sinosphere-sans.com';
  const isPreviewHost = !isProdHost && isPreviewHostname(hostname);
  const canonicalOrigin = String(platform?.env?.CANONICAL_ORIGIN || (isProdHost ? CANONICAL_ORIGIN : url.origin)).replace(/\/+$/, '');
  const upstreamOrigin = resolveUpstreamOrigin(platform);
  const db = platform?.env?.DB ?? null;
  const backendTag: 'sveltekit-d1' | 'upstream-proxy' = db ? 'sveltekit-d1' : 'upstream-proxy';

  const myFontEnabled = isMyFontEnabled(platform?.env);

  event.locals.isProductionHost = isProdHost;
  event.locals.myFontEnabled = myFontEnabled;
  event.locals.upstreamOrigin = upstreamOrigin;
  event.locals.canonicalOrigin = canonicalOrigin;
  event.locals.db = db;
  event.locals.phraseDb = platform?.env?.PHRASE_DB ?? db;
  event.locals.bucket = platform?.env?.FONT_BUCKET ?? null;
  event.locals.ctx = platform?.context ?? null;
  const binaryWrites = isBinaryWriteEnabled(platform?.env);
  event.locals.binaryWrites = binaryWrites;
  setDbBinaryWrites(db, binaryWrites);
  event.locals.lang = detectRequestLanguage(cookies.get('ss_lang'), request.headers.get('accept-language'));

  // 0. Staging-only gate for `/api/personal-font/*`: fail closed with HTTP 404 when ENABLE_MY_FONT !== '1'.
  if (
    !myFontEnabled &&
    (url.pathname === '/api/personal-font' || url.pathname.startsWith('/api/personal-font/'))
  ) {
    return decorateResponse(
      new Response(JSON.stringify({ ok: false, error: 'Not found.' }), {
        status: 404,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      isPreviewHost,
      backendTag
    );
  }

  // 1. Handle /api/* (except SvelteKit-local catalog/round/glyph-meta/i18n/font/ext-font/meta endpoints)
  if (
    url.pathname.startsWith('/api/') &&
    !LOCAL_API_PATHS.has(url.pathname) &&
    !url.pathname.startsWith('/api/font/') &&
    !url.pathname.startsWith('/api/ext-font/') &&
    !url.pathname.startsWith('/api/meta/') &&
    !url.pathname.startsWith('/api/phrases/') &&
    !url.pathname.startsWith('/api/personal-font/') &&
    !url.pathname.startsWith('/api/replays') &&
    !url.pathname.startsWith('/api/og/')
  ) {
    if (db || (url.pathname === '/api/telemetry' && platform?.env?.AE)) {
      const res = await handleApiRequest(request, platform?.env || {}, platform?.context ?? null);
      return decorateResponse(res, isPreviewHost, db ? 'sveltekit-d1' : undefined);
    }
    return proxyUpstreamApi(request, url, upstreamOrigin, isPreviewHost);
  }

  const isGetOrHead = request.method === 'GET' || request.method === 'HEAD';

  // 2. Clean 301 canonical host redirects (www, legacy sinosphere-sans.pages.dev, sinosphere-sans.*.workers.dev -> sinosphere-sans.com)
  // NOTE: Never redirect /api/*, /_app/*, or sinosphere-sans-svelte.pages.dev staging.
  const shouldCanonicalRedirect =
    LEGACY_REDIRECT_HOSTS.has(hostname) || WORKERS_DEV_REDIRECT_RE.test(hostname);
  if (
    isGetOrHead &&
    shouldCanonicalRedirect &&
    !url.pathname.startsWith('/_app/') &&
    !url.pathname.startsWith('/api/')
  ) {
    return decorateResponse(
      new Response(null, {
        status: 301,
        headers: {
          Location: `${CANONICAL_ORIGIN}${url.pathname}${url.search}`,
          'Cache-Control': 'public, max-age=3600',
        },
      }),
      isPreviewHost
    );
  }

  // 3. Clean 301 redirects for legacy query-param URLs: /?char=X, /?g=U+..., /?contributor=ID, /contributors?contributor=ID
  if (isGetOrHead && url.pathname === '/' && (url.searchParams.has('char') || url.searchParams.has('g'))) {
    const legacyMeta = resolveGlyphParam(url.searchParams.get('char') || url.searchParams.get('g') || '');
    if (legacyMeta) {
      const nextParams = new URLSearchParams(url.search);
      nextParams.delete('char');
      nextParams.delete('g');
      const qs = nextParams.toString();
      const targetOrigin = isProdHost ? canonicalOrigin : url.origin;
      return decorateResponse(
        new Response(null, {
          status: 301,
          headers: {
            Location: `${targetOrigin}/char/${encodeURIComponent(legacyMeta.char)}${qs ? `?${qs}` : ''}`,
            'Cache-Control': 'public, max-age=3600',
          },
        }),
        isPreviewHost,
        backendTag
      );
    }
  }

  if (isGetOrHead && (url.pathname === '/' || url.pathname === '/contributors') && url.searchParams.has('contributor')) {
    const ownerId = String(url.searchParams.get('contributor') || '').trim();
    if (ownerId && ownerId.length <= 64 && !ownerId.includes('/')) {
      const targetOrigin = isProdHost ? canonicalOrigin : url.origin;
      return decorateResponse(
        new Response(null, {
          status: 301,
          headers: {
            Location: `${targetOrigin}/contributors/${encodeURIComponent(ownerId)}`,
            'Cache-Control': 'public, max-age=3600',
          },
        }),
        isPreviewHost,
        backendTag
      );
    }
  }

  // 4. Edge-cache anonymous homepage SSR HTML per language (15s TTL + 60s SWR) to absorb viral surges.
  // CRITICAL: Exclude SvelteKit client-navigation data requests (`event.isDataRequest` / `/__data.json`),
  // where `url.pathname` is normalized to `/` but the response is JSON, and verify `text/html` on both put and hit!
  const isDataReq = Boolean(event.isDataRequest) || request.url.includes('__data.json');
  const canEdgeCacheHome =
    request.method === 'GET' &&
    !isDataReq &&
    url.pathname === '/' &&
    !url.search &&
    Boolean(db) &&
    !isPreviewHost;
  const homeCacheKey = canEdgeCacheHome
    ? edgeKey(`/__ssr_home_html_v3__/${encodeURIComponent(version || 'dev')}/${event.locals.lang}`)
    : null;
  const edge = canEdgeCacheHome ? getEdgeCache() : null;
  if (edge && homeCacheKey) {
    try {
      const hit = await edge.match(homeCacheKey);
      if (hit && (hit.headers.get('content-type') || '').toLowerCase().includes('text/html')) {
        const headers = new Headers(hit.headers);
        headers.set('Cache-Control', 'private, no-cache');
        headers.set('X-Cache', 'EDGE-HIT');
        return decorateResponse(new Response(hit.body, { status: hit.status, headers }), isPreviewHost, backendTag);
      }
    } catch { /* ignore edge read failure */ }
  }

  const response = await resolve(event, {
    transformPageChunk: ({ html }) => html.replace('%sveltekit.lang%', event.locals.lang),
  });

  const isHtmlResponse = (response.headers.get('content-type') || '').toLowerCase().includes('text/html');
  if (edge && homeCacheKey && response.status === 200 && isHtmlResponse) {
    const htmlBody = await response.text();
    const outHeaders = new Headers(response.headers);
    // Keep browser/front-CDN non-sticky (so Cloudflare Browser Cache TTL never pins / for 4h),
    // while our Worker-internal `caches.default` serves 15s build-versioned edge-cached HTML per PoP.
    outHeaders.set('Cache-Control', 'private, no-cache');
    outHeaders.set('Vary', 'Cookie, Accept-Language');
    if (platform?.context?.waitUntil) {
      const storeHeaders = new Headers(outHeaders);
      storeHeaders.set('Cache-Control', 'public, max-age=15');
      platform.context.waitUntil(
        edge.put(homeCacheKey, new Response(htmlBody, { status: 200, headers: storeHeaders })).catch(() => {})
      );
    }
    return decorateResponse(new Response(htmlBody, { status: 200, headers: outHeaders }), isPreviewHost, backendTag);
  }

  // Ensure ALL non-root HTML SSR responses (/about, /donations, /char/*, /letter, /?...) never get
  // pinned by Cloudflare Browser Cache TTL or mobile WebViews across immutable chunk deploys.
  if (isHtmlResponse && !response.headers.has('Cache-Control')) {
    const htmlHeaders = new Headers(response.headers);
    htmlHeaders.set('Cache-Control', 'private, no-cache');
    return decorateResponse(
      new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: htmlHeaders,
      }),
      isPreviewHost,
      backendTag
    );
  }

  return decorateResponse(response, isPreviewHost, backendTag);
};

export const handleError: HandleServerError = ({ error, event }) => {
  console.error(`SSR error on ${event.request.method} ${event.url.pathname}:`, (error as Error)?.stack || error);
  return { message: 'Internal Error' };
};
