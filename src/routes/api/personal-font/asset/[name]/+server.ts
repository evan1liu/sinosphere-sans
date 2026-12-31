import type { RequestHandler } from './$types';

interface AssetSpec {
  r2Key: string;
  contentType: string;
  cacheControl: string;
}

const IMMUTABLE_BIN = 'public, max-age=31536000, immutable';
const MANIFEST_CACHE = 'public, max-age=60, s-maxage=60';

const ALLOWED_ASSETS: Readonly<Record<string, AssetSpec>> = {
  // V5.2 isolated staging assets (never overwrites v5.1 or v4)
  'manifest_v5_2.json': { r2Key: 'personal-font/v5.2/manifest_v5_2.json', contentType: 'application/json; charset=utf-8', cacheControl: MANIFEST_CACHE },
  'encoder_v5_2_int8.onnx': { r2Key: 'personal-font/v5.2/encoder_v5_2_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'flow_base_v5_2.onnx': { r2Key: 'personal-font/v5.2/flow_base_v5_2.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'flow_step_v5_2_int8.onnx': { r2Key: 'personal-font/v5.2/flow_step_v5_2_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },

  // V5.1 isolated staging assets (retained intact for rollback)
  'manifest_v5_1.json': { r2Key: 'personal-font/v5.1/manifest_v5_1.json', contentType: 'application/json; charset=utf-8', cacheControl: MANIFEST_CACHE },
  'encoder_v5_1_int8.onnx': { r2Key: 'personal-font/v5.1/encoder_v5_1_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'flow_base_v5_1.onnx': { r2Key: 'personal-font/v5.1/flow_base_v5_1.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'flow_step_v5_1_int8.onnx': { r2Key: 'personal-font/v5.1/flow_step_v5_1_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },

  // Shared skeleton packs, ORT WASM runtime, and backwards-compatible V4 assets
  'manifest_v4.json': { r2Key: 'personal-font/v4/manifest_v4.json', contentType: 'application/json; charset=utf-8', cacheControl: MANIFEST_CACHE },
  'encoder_int8.onnx': { r2Key: 'personal-font/v4/encoder_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'decoder_int8.onnx': { r2Key: 'personal-font/v4/decoder_int8.onnx', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_core_v4.bin': { r2Key: 'personal-font/v4/skel_core_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_bmp_v4.bin': { r2Key: 'personal-font/v4/skel_bmp_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_reg_cn_v4.bin': { r2Key: 'personal-font/v4/skel_reg_cn_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_reg_tw_v4.bin': { r2Key: 'personal-font/v4/skel_reg_tw_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_reg_hk_v4.bin': { r2Key: 'personal-font/v4/skel_reg_hk_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_reg_jp_v4.bin': { r2Key: 'personal-font/v4/skel_reg_jp_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'skel_reg_kr_v4.bin': { r2Key: 'personal-font/v4/skel_reg_kr_v4.bin', contentType: 'application/octet-stream', cacheControl: IMMUTABLE_BIN },
  'ort-wasm-simd-threaded.wasm': { r2Key: 'personal-font/v4/ort-wasm-simd-threaded.wasm', contentType: 'application/wasm', cacheControl: IMMUTABLE_BIN },
  'ort-wasm-simd-threaded.mjs': { r2Key: 'personal-font/v4/ort-wasm-simd-threaded.mjs', contentType: 'application/javascript; charset=utf-8', cacheControl: IMMUTABLE_BIN },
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

  const key = spec.r2Key;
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

function notFoundResponse(): Response {
  return new Response(JSON.stringify({ ok: false, error: 'Not found.' }), {
    status: 404,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export const GET: RequestHandler = async ({ params, request, locals }) => {
  if (!locals.myFontEnabled) return notFoundResponse();
  return serveAsset(params.name, 'GET', request, locals.bucket);
};

export const HEAD: RequestHandler = async ({ params, request, locals }) => {
  if (!locals.myFontEnabled) return notFoundResponse();
  return serveAsset(params.name, 'HEAD', request, locals.bucket);
};

export const OPTIONS: RequestHandler = async ({ locals }) => {
  if (!locals.myFontEnabled) return notFoundResponse();
  return new Response(null, { status: 204, headers: { ...CORS_HEADERS, 'Access-Control-Max-Age': '86400' } });
};
