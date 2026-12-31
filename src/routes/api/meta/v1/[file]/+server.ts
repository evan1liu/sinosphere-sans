import type { RequestHandler } from './$types';
import type { R2Object, R2ObjectBody } from '$lib/server/api/d1Types';
import { edgeKey, getEdgeCache } from '$lib/server/api/routerCache';

const META_V1_FILE_RE = /^(?:[0-9a-f]{5}\.json|hanzi-to-seal\.json)$/;
const CACHE_CONTROL_IMMUTABLE = 'public, max-age=31536000, immutable';
const JSON_CT = 'application/json; charset=utf-8';
const CORS = { 'Access-Control-Allow-Origin': '*' } as const;

function emptyJsonResponse(status: number, method: string): Response {
  return new Response(method === 'HEAD' ? null : '{}', {
    status,
    headers: { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store', 'X-Meta-Status': 'empty', ...CORS },
  });
}

function storageUnavailableResponse(method: string): Response {
  return new Response(method === 'HEAD' ? null : JSON.stringify({ ok: false, error: 'Meta storage unavailable.' }), {
    status: 503,
    headers: { 'Content-Type': JSON_CT, 'Cache-Control': 'no-store', ...CORS },
  });
}

function etagMatches(header: string | null, ...candidates: Array<string | undefined>): boolean {
  if (!header) return false;
  const norm = (s: string) => s.trim().replace(/^W\//i, '').replace(/^"|"$/g, '');
  const tokens = header.split(',').map((t) => norm(t));
  if (tokens.includes('*')) return true;
  for (const c of candidates) {
    if (c && tokens.includes(norm(c))) return true;
  }
  return false;
}

async function handleMetaV1(request: Request, file: string, locals: App.Locals, platform: App.Platform | undefined): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...CORS, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' },
    });
  }
  if (method !== 'GET' && method !== 'HEAD') {
    return new Response(JSON.stringify({ ok: false, error: 'Method not allowed.' }), {
      status: 405,
      headers: { 'Content-Type': JSON_CT, Allow: 'GET, HEAD, OPTIONS', ...CORS },
    });
  }
  if (!META_V1_FILE_RE.test(file)) {
    return emptyJsonResponse(404, method);
  }

  const ifNoneMatch = request.headers.get('if-none-match');
  const edge = getEdgeCache();
  const cacheKey = edge ? edgeKey(`/api/meta/v1/${file}`) : null;
  if (edge && cacheKey) {
    try {
      const hit = await edge.match(cacheKey);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('X-Cache', 'EDGE-HIT');
        const hitEtag = headers.get('etag') || '';
        if (hitEtag && etagMatches(ifNoneMatch, hitEtag)) {
          hit.body?.cancel().catch(() => {});
          return new Response(null, { status: 304, headers });
        }
        if (method === 'HEAD') {
          hit.body?.cancel().catch(() => {});
          return new Response(null, { status: hit.status, headers });
        }
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch { /* ignore edge read failure */ }
  }

  const bucket = platform?.env?.FONT_BUCKET ?? locals.bucket;
  if (!bucket) {
    return emptyJsonResponse(200, method);
  }

  const r2Key = `meta/v1/${file}`;
  if (method === 'HEAD') {
    let head: R2Object | null;
    try {
      head = await bucket.head(r2Key);
    } catch {
      return storageUnavailableResponse(method);
    }
    if (!head) return emptyJsonResponse(200, method);
    const headers = new Headers({ 'Content-Type': JSON_CT, 'Cache-Control': CACHE_CONTROL_IMMUTABLE, 'Content-Length': String(head.size), 'X-Cache': 'MISS', ...CORS });
    const etag = head.httpEtag || (head.etag ? `"${head.etag}"` : '');
    if (etag) headers.set('ETag', etag);
    if (etagMatches(ifNoneMatch, head.httpEtag, head.etag)) return new Response(null, { status: 304, headers });
    return new Response(null, { status: 200, headers });
  }

  let obj: R2ObjectBody | null;
  try {
    obj = await bucket.get(r2Key);
  } catch {
    return storageUnavailableResponse(method);
  }
  if (!obj) {
    return emptyJsonResponse(200, method);
  }
  const headers = new Headers({ 'Content-Type': JSON_CT, 'Cache-Control': CACHE_CONTROL_IMMUTABLE, 'Content-Length': String(obj.size), 'X-Cache': 'MISS', ...CORS });
  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  if (etag) headers.set('ETag', etag);
  if (etagMatches(ifNoneMatch, obj.httpEtag, obj.etag)) {
    obj.body?.cancel().catch(() => {});
    return new Response(null, { status: 304, headers });
  }

  let buf: ArrayBuffer;
  try {
    buf = await obj.arrayBuffer();
  } catch {
    return storageUnavailableResponse(method);
  }
  const ctx = platform?.context ?? locals.ctx;
  if (edge && cacheKey) {
    const cacheHeaders = new Headers(headers);
    cacheHeaders.delete('X-Cache');
    const putPromise = edge.put(cacheKey, new Response(buf.slice(0), { status: 200, headers: cacheHeaders })).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(putPromise);
    else await putPromise;
  }
  return new Response(buf, { status: 200, headers });
}

export const GET: RequestHandler = async ({ request, params, locals, platform }) => handleMetaV1(request, params.file, locals, platform);
export const HEAD: RequestHandler = async ({ request, params, locals, platform }) => handleMetaV1(request, params.file, locals, platform);
export const OPTIONS: RequestHandler = async ({ request, params, locals, platform }) => handleMetaV1(request, params.file, locals, platform);
