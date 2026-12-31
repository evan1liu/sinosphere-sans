import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export type TtsUpstreamLang = 'zh-TW' | 'zh-CN' | 'yue' | 'ja' | 'ko';

const TTS_CACHE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days
const TTS_MAX_TEXT_LENGTH = 200;
const TTS_MIN_AUDIO_BYTES = 128;
const UPSTREAM_TIMEOUT_MS = 8000;
const UPSTREAM_CLIENTS = ['tw-ob', 'gtx'] as const;

const LANG_MAP: Readonly<Record<string, TtsUpstreamLang>> = {
  'zh-tw': 'zh-TW',
  'zh-hant-tw': 'zh-TW',
  'zh-hant': 'zh-TW',
  tw: 'zh-TW',
  'zh-cn': 'zh-CN',
  'zh-hans-cn': 'zh-CN',
  'zh-hans': 'zh-CN',
  zh: 'zh-CN',
  cn: 'zh-CN',
  // Google Translate TTS maps `tl=zh-HK` identically to Mainland Mandarin `zh-CN`,
  // whereas `tl=yue` returns genuine Cantonese audio.
  'zh-hk': 'yue',
  'zh-hant-hk': 'yue',
  'zh-mo': 'yue',
  'zh-hant-mo': 'yue',
  'yue-hk': 'yue',
  yue: 'yue',
  hk: 'yue',
  'ja-jp': 'ja',
  ja: 'ja',
  jp: 'ja',
  'ko-kr': 'ko',
  ko: 'ko',
  kr: 'ko',
};

function normalizeTtsLang(raw: string | null | undefined): TtsUpstreamLang | null {
  const key = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  return Object.prototype.hasOwnProperty.call(LANG_MAP, key) ? LANG_MAP[key] : null;
}

function sanitizeTtsText(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildTtsCacheKey(tl: TtsUpstreamLang, text: string): Request {
  return new Request(
    `https://tts-cache.sinosphere-sans.internal/v1/${encodeURIComponent(tl)}/${encodeURIComponent(text)}`,
    { method: 'GET' }
  );
}

function parseByteRange(
  rangeHeader: string | null,
  totalLength: number
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!rangeHeader || totalLength <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return 'unsatisfiable';

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffixLen = Number.parseInt(rawEnd, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return 'unsatisfiable';
    start = Math.max(0, totalLength - suffixLen);
    end = totalLength - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalLength - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'unsatisfiable';
    if (start >= totalLength || start > end) return 'unsatisfiable';
    end = Math.min(end, totalLength - 1);
  }
  return { start, end };
}

function getEdgeCache(): Cache | null {
  if (typeof caches === 'undefined') return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function looksLikeValidAudio(bytes: Uint8Array): boolean {
  if (bytes.byteLength < TTS_MIN_AUDIO_BYTES) return false;
  // Reject accidental HTML / JSON error pages even if mislabeled as audio/mpeg.
  const b0 = bytes[0];
  if (b0 === 0x3c /* '<' */ || b0 === 0x7b /* '{' */) return false;
  return true;
}

function buildAudioResponse(
  bytes: Uint8Array,
  rangeHeader: string | null,
  cacheStatus: 'HIT' | 'MISS'
): Response {
  const baseHeaders: Record<string, string> = {
    'Content-Type': 'audio/mpeg',
    'Cache-Control': `public, max-age=${TTS_CACHE_MAX_AGE_SECONDS}, immutable`,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'X-Cache': cacheStatus,
  };

  const parsedRange = parseByteRange(rangeHeader, bytes.byteLength);
  if (parsedRange === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes */${bytes.byteLength}`,
      },
    });
  }
  if (parsedRange) {
    const slice = bytes.slice(parsedRange.start, parsedRange.end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${bytes.byteLength}`,
        'Content-Length': String(slice.byteLength),
      },
    });
  }

  return new Response(bytes.slice(), {
    status: 200,
    headers: {
      ...baseHeaders,
      'Content-Length': String(bytes.byteLength),
    },
  });
}

async function fetchUpstreamTts(tl: TtsUpstreamLang, text: string): Promise<Uint8Array | null> {
  for (const client of UPSTREAM_CLIENTS) {
    const upstreamUrl =
      `https://translate.google.com/translate_tts?ie=UTF-8&client=${client}` +
      `&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`;
    try {
      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(UPSTREAM_TIMEOUT_MS)
          : undefined;
      const res = await fetch(upstreamUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          Referer: 'https://translate.google.com/',
        },
        signal,
      });
      if (!res.ok) continue;
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      if (!ct.includes('audio/')) continue;
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (!looksLikeValidAudio(bytes)) continue;
      return bytes;
    } catch {
      // Try next client before returning 502 so the browser can fall back to speechSynthesis.
    }
  }
  return null;
}

export const GET: RequestHandler = async ({ url, request, platform }) => {
  const tl = normalizeTtsLang(url.searchParams.get('lang'));
  if (!tl) {
    return json(
      { ok: false, error: 'Unsupported language.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const text = sanitizeTtsText(url.searchParams.get('text'));
  if (!text) {
    return json(
      { ok: false, error: 'Missing text parameter.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (Array.from(text).length > TTS_MAX_TEXT_LENGTH) {
    return json(
      { ok: false, error: `Text exceeds maximum length of ${TTS_MAX_TEXT_LENGTH} characters.` },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const rangeHeader = request.headers.get('range');
  const cache = getEdgeCache();
  const cacheKey = cache ? buildTtsCacheKey(tl, text) : null;

  if (cache && cacheKey) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit && hit.status === 200 && (hit.headers.get('content-type') || '').toLowerCase().includes('audio/')) {
        const cachedBytes = new Uint8Array(await hit.arrayBuffer());
        if (looksLikeValidAudio(cachedBytes)) {
          return buildAudioResponse(cachedBytes, rangeHeader, 'HIT');
        }
      }
    } catch {
      // Ignore edge cache read failures and proceed to upstream.
    }
  }

  const audioBytes = await fetchUpstreamTts(tl, text);
  if (!audioBytes) {
    return json(
      { ok: false, error: 'TTS upstream unavailable.' },
      { status: 502, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  if (cache && cacheKey) {
    const cacheResponse = new Response(audioBytes.slice(), {
      status: 200,
      headers: {
        'Content-Type': 'audio/mpeg',
        'Content-Length': String(audioBytes.byteLength),
        'Cache-Control': `public, max-age=${TTS_CACHE_MAX_AGE_SECONDS}, immutable`,
        'X-Content-Type-Options': 'nosniff',
      },
    });
    const putPromise = cache.put(cacheKey, cacheResponse).catch(() => {});
    if (platform?.context?.waitUntil) {
      platform.context.waitUntil(putPromise);
    }
  }

  return buildAudioResponse(audioBytes, rangeHeader, 'MISS');
};

export {
  TTS_CACHE_MAX_AGE_SECONDS as _TTS_CACHE_MAX_AGE_SECONDS,
  TTS_MAX_TEXT_LENGTH as _TTS_MAX_TEXT_LENGTH,
  normalizeTtsLang as _normalizeTtsLang,
  sanitizeTtsText as _sanitizeTtsText,
  buildTtsCacheKey as _buildTtsCacheKey,
  parseByteRange as _parseByteRange,
};
