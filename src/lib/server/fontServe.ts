/**
 * Zero-copy R2 streaming handlers for `/api/font.ttf` and `/api/font-manifest`.
 */
import type { ExecutionCtx, R2Object, R2Range, WorkerEnv } from './api/d1Types';
import { bumpMetric, CORS_HEADERS, jsonRes } from './api/routerCache';
import { FONT_MANIFEST_KEY, FONT_REGULAR_KEY } from './fontCron';

const FONT_CACHE_CONTROL = 'public, max-age=300, s-maxage=3600';
const MANIFEST_CACHE_CONTROL = 'public, max-age=60, s-maxage=300';
const ALLOWED_EXT_PART_RE = /^ext([2-9])?$/i;

export function resolveFontObjectKey(url: URL): { key: string; filename: string } {
  const part = (url.searchParams.get('part') || '').trim();
  if (!part || part.toLowerCase() === 'regular') {
    return { key: FONT_REGULAR_KEY, filename: FONT_REGULAR_KEY };
  }
  const m = ALLOWED_EXT_PART_RE.exec(part);
  if (m) {
    const suffix = m[1] ? `Ext${m[1]}` : 'Ext';
    const name = `SinosphereSans-${suffix}.ttf`;
    return { key: name, filename: name };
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

function baseFontHeaders(filename: string, obj: R2Object): Headers {
  const headers = new Headers();
  headers.set('Content-Type', 'font/ttf');
  headers.set('Content-Disposition', `attachment; filename="${filename}"`);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', FONT_CACHE_CONTROL);
  headers.set('Access-Control-Allow-Origin', '*');
  headers.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, ETag, Content-Disposition');
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('ETag', etag);
  if (obj.uploaded instanceof Date) headers.set('Last-Modified', obj.uploaded.toUTCString());
  return headers;
}

export async function handleFontBinaryRequest(
  request: Request,
  env: WorkerEnv,
  ctx: ExecutionCtx | null = null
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

  const url = new URL(request.url);
  const { key, filename } = resolveFontObjectKey(url);
  const ifNoneMatch = request.headers.get('if-none-match');
  const rangeHeader = request.headers.get('range');

  if (method === 'HEAD') {
    const head = await bucket.head(key);
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    const headers = baseFontHeaders(filename, head);
    if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
      return new Response(null, { status: 304, headers });
    }
    headers.set('Content-Length', String(head.size));
    return new Response(null, { status: 200, headers });
  }

  if (rangeHeader) {
    const head = await bucket.head(key);
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    const parsedRange = parseSingleByteRange(rangeHeader, head.size);
    if (parsedRange === 'unsatisfiable') {
      const headers = baseFontHeaders(filename, head);
      headers.set('Content-Range', `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    if (parsedRange) {
      const partial = await bucket.get(key, { range: parsedRange.r2Range });
      if (!partial) {
        return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
      }
      const headers = baseFontHeaders(filename, partial);
      headers.set('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${head.size}`);
      headers.set('Content-Length', String(parsedRange.length));
      // Never count partial 206 range probes as a full font download.
      return new Response(partial.body, { status: 206, headers });
    }
  }

  if (ifNoneMatch) {
    const head = await bucket.head(key);
    if (!head) {
      return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
    }
    if (etagMatchesHeader(ifNoneMatch, head.httpEtag, head.etag)) {
      return new Response(null, { status: 304, headers: baseFontHeaders(filename, head) });
    }
  }

  const obj = await bucket.get(key);
  if (!obj) {
    return jsonRes({ ok: false, error: 'Font build not ready yet.' }, 404, { 'Cache-Control': 'no-store' });
  }

  if (env.DB) {
    const track = bumpMetric(env.DB, 'font_downloads').catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(track);
    else await track;
  }

  const headers = baseFontHeaders(filename, obj);
  headers.set('Content-Length', String(obj.size));
  return new Response(obj.body, { status: 200, headers });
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
  const obj = await bucket.get(FONT_MANIFEST_KEY);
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
    return new Response(null, { status: 304, headers });
  }
  if (method === 'HEAD') {
    headers.set('Content-Length', String(obj.size));
    return new Response(null, { status: 200, headers });
  }
  return new Response(obj.body, { status: 200, headers });
}
