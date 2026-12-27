import type { RequestHandler } from './$types';

const ALLOWED_ASSETS: Readonly<Record<string, { contentType: string; cacheControl: string }>> = {
  'manifest_v4.json': { contentType: 'application/json; charset=utf-8', cacheControl: 'public, max-age=300, s-maxage=3600' },
  'encoder_int8.onnx': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'decoder_int8.onnx': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_core_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_bmp_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_reg_cn_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_reg_tw_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_reg_hk_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_reg_jp_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'skel_reg_kr_v4.bin': { contentType: 'application/octet-stream', cacheControl: 'public, max-age=31536000, immutable' },
  'ort-wasm-simd-threaded.wasm': { contentType: 'application/wasm', cacheControl: 'public, max-age=31536000, immutable' },
  'ort-wasm-simd-threaded.mjs': { contentType: 'application/javascript; charset=utf-8', cacheControl: 'public, max-age=31536000, immutable' },
};

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
};

async function serveAsset(
  name: string,
  method: 'GET' | 'HEAD',
  request: Request,
  bucket: App.Locals['bucket']
): Promise<Response> {
  const spec = ALLOWED_ASSETS[name];
  if (!spec) {
    return new Response(JSON.stringify({ ok: false, error: 'Asset not found.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
    });
  }
  if (!bucket) {
    return new Response(JSON.stringify({ ok: false, error: 'Asset storage unavailable.' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
    });
  }

  const key = `personal-font/v4/${name}`;
  const obj = method === 'HEAD' ? await bucket.head(key) : await bucket.get(key);
  if (!obj) {
    return new Response(JSON.stringify({ ok: false, error: 'Asset missing from bucket.' }), {
      status: 404,
      headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
    });
  }

  const etag = obj.httpEtag || (obj.etag ? `"${obj.etag}"` : '');
  const ifNoneMatch = request.headers.get('if-none-match');
  const headers = new Headers({
    'Content-Type': spec.contentType,
    'Cache-Control': spec.cacheControl,
    ...CORS_HEADERS,
  });
  if (etag) headers.set('ETag', etag);
  if (typeof obj.size === 'number' && obj.size >= 0) headers.set('Content-Length', String(obj.size));

  if (etag && ifNoneMatch && ifNoneMatch.replace(/^W\//, '') === etag.replace(/^W\//, '')) {
    return new Response(null, { status: 304, headers });
  }
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response((obj as unknown as { body: ReadableStream }).body, { status: 200, headers });
}

export const GET: RequestHandler = async ({ params, request, locals }) =>
  serveAsset(params.name, 'GET', request, locals.bucket);

export const HEAD: RequestHandler = async ({ params, request, locals }) =>
  serveAsset(params.name, 'HEAD', request, locals.bucket);

export const OPTIONS: RequestHandler = async () =>
  new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
