/**
 * Zero-copy R2 streaming handlers for `/api/font.ttf`, `/api/font.zip`, `/api/font.css`,
 * `/api/font/[file]`, `/api/font-manifest`, and `/api/ext-font/v1/[file]`.
 */
import {
  FONT_CSS_KEY, FONT_MANIFEST_KEY, FONT_PART_BY_FILENAME, FONT_PART_BY_ID, FONT_REGULAR_KEY, FONT_ZIP_KEY,
} from '../domain/fontParts';
import type { ExecutionCtx, R2Object, R2ObjectBody, R2Range, WorkerEnv } from './api/d1Types';
import { bumpMetric, CORS_HEADERS, edgeKey, getEdgeCache, jsonRes } from './api/routerCache';

const FONT_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';
const MANIFEST_CACHE_CONTROL = 'private, no-cache';
const EXT_FONT_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const EXT_FONT_FILE_RE = /^([0-9a-f]{5}\.woff2|ext\.css|OFL\.txt)$/;
export const MAX_EDGE_CACHE_BYTES = 4 * 1024 * 1024;

function r2UnavailableRes(extra?: Record<string, unknown>): Response {
  return jsonRes({ ok: false, ...extra, error: 'Font bucket unavailable.' }, 503, { 'Cache-Control': 'no-store' });
}

export function resolveFontObjectKey(url: URL): { key: string; filename: string } {
  const part = (url.searchParams.get('part') || '').trim().toLowerCase();
  if (!part || part === 'regular') {
    return { key: FONT_REGULAR_KEY, filename: FONT_REGULAR_KEY };
  }
  if (part === 'ext-a' || part === 'exta' || part === 'ext') {
    const p = FONT_PART_BY_ID['ext-a'];
    return { key: p.key, filename: p.filename };
  }
  if (part === 'ext-b' || part === 'extb' || part === 'ext2') {
    const p = FONT_PART_BY_ID['ext-b'];
    return { key: p.key, filename: p.filename };
  }
  if (part === 'historical') {
    const p = FONT_PART_BY_ID.historical;
    return { key: p.key, filename: p.filename };
  }
  return { key: FONT_REGULAR_KEY, filename: FONT_REGULAR_KEY };
}

function normalizeEtag(raw: string): string {
  return raw.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
}

export function etagMatchesHeader(ifNoneMatch: string | null, httpEtag: string, rawEtag?: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const target = normalizeEtag(httpEtag || rawEtag || '');
  if (!target) return false;
  for (const candidate of trimmed.split(',')) {
    if (normalizeEtag(candidate) === target) return true;
  }
  return false;
}

export interface ParsedByteRange {
  start: number;
  end: number;
  length: number;
  r2Range: R2Range;
}

export function parseSingleByteRange(rangeHeader: string, totalSize: number): ParsedByteRange | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!m) return null;
  const [, rawStart, rawEnd] = m;
  if (!rawStart && !rawEnd) return null;
  if (totalSize <= 0) return 'unsatisfiable';

  let start: number;
  let end: number;
  if (!rawStart && rawEnd) {
    const suffix = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'unsatisfiable';
    const clamped = Math.min(suffix, totalSize);
    start = totalSize - clamped;
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    if (!Number.isFinite(start) || start < 0 || start >= totalSize) return 'unsatisfiable';
    end = rawEnd ? Math.min(totalSize - 1, Number.parseInt(rawEnd, 10)) : totalSize - 1;
    if (!Number.isFinite(end) || end < start) return 'unsatisfiable';
  }
  const length = end - start + 1;
  return { start, end, length, r2Range: { offset: start, length } };
}

interface R2StreamServeOpts {
  key: string;
  filename: string;
  contentType: string;
  cacheControl: string;
  disposition?: 'attachment';
  edgeCachePath?: string;
  trackDownload?: boolean;
}

function buildAssetHeaders(opts: R2StreamServeOpts, obj: R2Object): Headers {
  const headers = new Headers();
  headers.set('Content-Type', opts.contentType);
  if (opts.disposition === 'attachment') {
    headers.set('Content-Disposition', `attachment; filename="${opts.filename}"`);
  }
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', opts.cacheControl);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, ETag, Content-Disposition');
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('ETag', etag);
  if (obj.uploaded instanceof Date) headers.set('Last-Modified', obj.uploaded.toUTCString());
  return headers;
}

async function trackFontDownload(env: WorkerEnv, ctx: ExecutionCtx | null): Promise<void> {
  if (!env.DB) return;
  const track = bumpMetric(env.DB, 'font_downloads').catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(track);
  else await track;
}

async function serveR2FontAsset(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null,
  opts: R2StreamServeOpts
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonRes({ ok: false, error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
  }
  const bucket = env.FONT_BUCKET;
  if (!bucket) {
    return jsonRes({ ok: false, error: 'Font bucket unavailable.' }, 503, { 'Cache-Control': 'no-store' });
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  const rangeHeader = request.headers.get('range');

  if (method === 'HEAD') {
    let head: R2Object | null;
    try {
      head = await bucket.head(opts.key);
    } catch {
      return r2UnavailableRes();
    }
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    const headers = buildAssetHeaders(opts, head);
    if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Length', String(head.size));
    return new Response(null, { status: 200, headers });
  }

  if (rangeHeader) {
    let head: R2Object | null;
    try {
      head = await bucket.head(opts.key);
    } catch {
      return r2UnavailableRes();
    }
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    const parsedRange = parseSingleByteRange(rangeHeader, head.size);
    if (parsedRange === 'unsatisfiable') {
      const headers = buildAssetHeaders(opts, head);
      headers.set('Content-Range', `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (parsedRange) {
      let partial: R2ObjectBody | null;
      try {
        partial = await bucket.get(opts.key, { range: parsedRange.r2Range });
      } catch {
        return r2UnavailableRes();
      }
      if (!partial) {
        return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
      }
      const headers = buildAssetHeaders(opts, partial);
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
      headers.set('Content-Length', String(parsedRange.length));
      // Never count partial 206 range probes as a full font download.
      return new Response(partial.body, { status: 206, headers });
    }
  }

  const edge = opts.edgeCachePath ? getEdgeCache() : null;
  const cacheKey = edge && opts.edgeCachePath ? edgeKey(opts.edgeCachePath) : null;
  if (edge && cacheKey) {
    try {
      const hit = await edge.match(cacheKey);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('X-Cache', 'EDGE-HIT');
        const hitEtag = headers.get('etag') || '';
        if (hitEtag && etagMatchesHeader(ifNoneMatch, hitEtag)) {
          hit.body?.cancel().catch(() => {});
          return new Response(null, { status: 304, headers });
        }
        if (opts.trackDownload) await trackFontDownload(env, ctx);
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch { /* ignore edge cache read failure */ }
  }

  if (ifNoneMatch) {
    let head: R2Object | null;
    try {
      head = await bucket.head(opts.key);
    } catch {
      return r2UnavailableRes();
    }
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
      return new Response(null, { status: 304, headers: buildAssetHeaders(opts, head) });
    }
  }

  let obj: R2ObjectBody | null;
  try {
    obj = await bucket.get(opts.key);
  } catch {
    return r2UnavailableRes();
  }
  if (!obj) {
    return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
  }

  if (opts.trackDownload) await trackFontDownload(env, ctx);

  const headers = buildAssetHeaders(opts, obj);
  headers.set('Content-Length', String(obj.size));

  if (edge && cacheKey && obj.size <= MAX_EDGE_CACHE_BYTES) {
    const [clientBody, cacheBody] = obj.body.tee();
    const cacheHeaders = new Headers(headers);
    cacheHeaders.delete('X-Cache');
    const putPromise = edge.put(cacheKey, new Response(cacheBody, { status: 200, headers: cacheHeaders })).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    else await putPromise;
    headers.set('X-Cache', 'MISS');
    return new Response(clientBody, { status: 200, headers });
  }

  if (edge && cacheKey) headers.set('X-Cache', 'BYPASS');
  return new Response(obj.body, { status: 200, headers });
}

export async function handleFontBinaryRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null
): Promise<Response> {
  const { key, filename } = resolveFontObjectKey(new URL(request.url));
  return serveR2FontAsset(request, env, ctx, {
    key,
    filename,
    contentType: 'font/ttf',
    cacheControl: FONT_CACHE_CONTROL,
    disposition: 'attachment',
    edgeCachePath: `/api/font/${key}`,
    trackDownload: true,
  });
}

export async function handleFontZipRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null
): Promise<Response> {
  return serveR2FontAsset(request, env, ctx, {
    key: FONT_ZIP_KEY,
    filename: FONT_ZIP_KEY,
    contentType: 'application/zip',
    cacheControl: FONT_CACHE_CONTROL,
    disposition: 'attachment',
    edgeCachePath: '/api/font.zip',
    trackDownload: true,
  });
}

export async function handleFontCssRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null
): Promise<Response> {
  return serveR2FontAsset(request, env, ctx, {
    key: FONT_CSS_KEY,
    filename: FONT_CSS_KEY,
    contentType: 'text/css; charset=utf-8',
    cacheControl: FONT_CACHE_CONTROL,
    edgeCachePath: '/api/font.css',
    trackDownload: false,
  });
}

export async function handleFontFileRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null,
  file: string
): Promise<Response> {
  if (file === FONT_MANIFEST_KEY) {
    return handleFontManifestRequest(request, env);
  }
  if (file === FONT_CSS_KEY) {
    return serveR2FontAsset(request, env, ctx, {
      key: FONT_CSS_KEY,
      filename: FONT_CSS_KEY,
      contentType: 'text/css; charset=utf-8',
      cacheControl: FONT_CACHE_CONTROL,
      edgeCachePath: `/api/font/${FONT_CSS_KEY}`,
      trackDownload: false,
    });
  }
  const part = FONT_PART_BY_FILENAME.get(file);
  if (part) {
    return serveR2FontAsset(request, env, ctx, {
      key: part.key,
      filename: part.filename,
      contentType: 'font/ttf',
      cacheControl: FONT_CACHE_CONTROL,
      disposition: 'attachment',
      edgeCachePath: `/api/font/${part.filename}`,
      trackDownload: true,
    });
  }
  return new Response('Not found', {
    status: 404,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

export async function handleFontManifestRequest(request: Request, env: WorkerEnv): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonRes({ ok: false, error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
  }
  const bucket = env.FONT_BUCKET;
  if (!bucket) {
    return jsonRes({ ok: false, ready: false, error: 'Font bucket unavailable.' }, 503, { 'Cache-Control': 'no-store' });
  }
  let obj: R2ObjectBody | null;
  try {
    obj = await bucket.get(FONT_MANIFEST_KEY);
  } catch {
    return r2UnavailableRes({ ready: false });
  }
  if (!obj) {
    return jsonRes({ ok: false, ready: false }, 404, { 'Cache-Control': 'no-store' });
  }
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': MANIFEST_CACHE_CONTROL,
    ...CORS_HEADERS,
  });
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('ETag', etag);
  if (etagMatchesHeader(request.headers.get('if-none-match'), obj.httpEtag, obj.etag)) {
    obj.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }
  if (method === 'HEAD') {
    obj.body?.cancel().catch(() => {});
    headers.set('Content-Length', String(obj.size));
    return new Response(null, { status: 200, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}

function extFontContentType(file: string): string {
  if (file.endsWith('.woff2')) return 'font/woff2';
  if (file === 'ext.css') return 'text/css; charset=utf-8';
  return 'text/plain; charset=utf-8';
}

export async function handleExtFontRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null,
  file: string
): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '86400',
      },
    });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonRes({ ok: false, error: 'Method not allowed.' }, 405, { Allow: 'GET, HEAD, OPTIONS' });
  }
  if (!EXT_FONT_FILE_RE.test(file)) {
    return new Response('Not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  const edge = getEdgeCache();
  const cacheKey = edge ? edgeKey(`/api/ext-font/v1/${file}`) : null;
  if (edge && cacheKey) {
    try {
      const hit = await edge.match(cacheKey);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('X-Cache', 'EDGE-HIT');
        const hitEtag = headers.get('etag') || '';
        if (hitEtag && etagMatchesHeader(ifNoneMatch, hitEtag)) {
          hit.body?.cancel().catch(() => {});
          return new Response(null, { status: 304, headers });
        }
        if (method === 'HEAD') {
          hit.body?.cancel().catch(() => {});
          return new Response(null, { status: hit.status, headers });
        }
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch { /* ignore edge cache read failure */ }
  }

  const bucket = env.FONT_BUCKET;
  if (!bucket) {
    return r2UnavailableRes();
  }

  const r2Key = `ext-font/v1/${file}`;
  const contentType = extFontContentType(file);

  if (method === 'HEAD') {
    let head: R2Object | null;
    try {
      head = await bucket.head(r2Key);
    } catch {
      return r2UnavailableRes();
    }
    if (!head) {
      return new Response('Not found', {
        status: 404,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }
    const headers = new Headers({
      'Content-Type': contentType,
      'Cache-Control': EXT_FONT_CACHE_CONTROL,
      'Access-Control-Allow-Origin': '*',
      'Content-Length': String(head.size),
      'X-Cache': 'MISS',
    });
    const etag = head.httpEtag || (head.etag ? `"${head.etag}"` : '');
    if (etag) headers.set('ETag', etag);
    if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(null, { status: 200, headers });
  }

  let obj: R2ObjectBody | null;
  try {
    obj = await bucket.get(r2Key);
  } catch {
    return r2UnavailableRes();
  }
  if (!obj) {
    return new Response('Not found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': EXT_FONT_CACHE_CONTROL,
    'Access-Control-Allow-Origin': '*',
    'Content-Length': String(obj.size),
    'X-Cache': 'MISS',
  });
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('ETag', etag);
  if (etagMatchesHeader(ifNoneMatch, obj.httpEtag, obj.etag)) {
    obj.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await obj.arrayBuffer();
  } catch {
    return r2UnavailableRes();
  }
  if (edge && cacheKey) {
    const cacheHeaders = new Headers(headers);
    cacheHeaders.delete('X-Cache');
    const putPromise = edge.put(cacheKey, new Response(bytes.slice(0), { status: 200, headers: cacheHeaders })).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    else await putPromise;
  }

  return new Response(bytes, { status: 200, headers });
}
