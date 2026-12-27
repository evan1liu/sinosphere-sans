/**
 * Zero-PII telemetry taxonomy, WebView container classifier, route normalizer,
 * and closed-vocabulary event sanitizer shared by server and client.
 */

export const CLIENT_CONTAINERS = Object.freeze([
  'x_ios', 'x_android', 'kakaotalk', 'line', 'threads', 'instagram', 'naver',
  'wechat', 'facebook', 'ios_webview', 'android_webview', 'safari_ios',
  'chrome_mobile', 'safari_desktop', 'chrome_desktop', 'firefox', 'bot',
  'other_mobile', 'other_desktop',
] as const);

export type ClientContainer = (typeof CLIENT_CONTAINERS)[number];
export const MAX_TELEMETRY_BATCH = 25;

export const VALID_CLIENT_EVENTS = Object.freeze(new Set<string>([
  'start_drawing', 'pad_opened', 'char_submitted', 'round_completed', 'round_abandoned',
  'quick_draw_opened', 'quick_draw_submitted',
  'donate_click', 'share_click', 'share_success', 'share_save_image', 'font_download_start', 'font_download_done',
  'view_change', 'modal_open', 'showdown_region_click', 'letter_created', 'search_query', 'qr_banner_dismiss',
  'client_error', 'api_retry', 'drawing_input',
]));

export interface RawTelemetryEvent { name?: unknown; dim?: unknown; ptr?: unknown; val?: unknown; lang?: unknown; }
export interface SanitizedTelemetryEvent { name: string; dim: string; ptr: string; val: number; lang: string; }
export interface DailyRollupKey { metric: string; dim: string; }

const POINTER_SET = new Set<string>(['touch', 'pen', 'mouse']);
const LANG_SET = new Set<string>(['en', 'zh-TW', 'zh-HK', 'zh-CN', 'ja', 'ko']);
const REGION_SET = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk', 'other']);
const ROUND_ABANDONED_DIMS = new Set<string>(['1', '2', '3', '4', '5', '6', '7', '8', '9', ...REGION_SET]);
const ERROR_SOURCES = new Set<string>(['window', 'promise', 'font', 'canvas', 'api', 'runtime']);

const ENUM_DIMS: Record<string, [Set<string>, string]> = {
  donate_click: [new Set(['post_round', 'top_bar', 'font_toast', 'donations_page', 'about_page', 'header', 'header_coffee']), 'other'],
  share_click: [new Set(['results_card', 'letter_link', 'replay']), 'other'],
  share_success: [new Set(['results_card', 'letter_link', 'replay']), 'other'],
  share_save_image: [new Set(['results_card', 'letter_card']), 'other'],
  view_change: [new Set(['matrix', 'letter', 'history', 'contributors', 'notes', 'donations']), 'other'],
  start_drawing: [new Set(['matrix', 'letter', 'history', 'contributors', 'notes', 'donations', 'replay']), ''],
  modal_open: [new Set(['glyph_studio', 'drawing_session', 'replay', 'quick_draw', 'nav_drawer']), 'other'],
  showdown_region_click: [new Set(['all', 'cn', 'jp', 'kr', 'tw', 'hk', 'other']), 'other'],
  search_query: [new Set(['hit', 'miss']), 'other'],
  qr_banner_dismiss: [new Set(['close_btn', 'continue_btn', 'backdrop', 'esc', 'dismiss']), 'dismiss'],
  letter_created: [new Set([
    'washi_h', 'washi_v', 'lined_h', 'lined_v', 'genko_h', 'genko_v',
    'sakura_h', 'sakura_v', 'night_h', 'night_v', 'short', 'hash',
  ]), 'other'],
  pad_opened: [REGION_SET, ''],
  quick_draw_opened: [REGION_SET, ''],
  quick_draw_submitted: [REGION_SET, ''],
  char_submitted: [REGION_SET, ''],
  round_abandoned: [ROUND_ABANDONED_DIMS, ''],
  round_completed: [REGION_SET, ''],
};

const BOT_RE = /(?:bot\b|crawler|spider|slurp|facebookexternalhit|facebot|twitterbot|kakaotalk-scrap|yeti\/|bingpreview|applebot|oai-searchbot|gptbot|claudebot|bytespider|discordbot|slackbot|telegrambot|whatsapp\/|curl\/|wget\/|python-requests|python-urllib|undici|node-fetch|go-http-client|headlesschrome|lighthouse)/i;
const WEBVIEW_MATCHERS: ReadonlyArray<[ClientContainer, RegExp]> = [
  ['kakaotalk', /kakaotalk/i],
  ['line', /\bline\/[\d.]+/i],
  ['threads', /\b(?:barcelona|threads)\b/i],
  ['instagram', /\binstagram\b/i],
  ['naver', /\bnaver(?:\(|\/|\b)/i],
  ['wechat', /\bmicromessenger\b/i],
  ['facebook', /\b(?:fban\/|fbav\/|fb_iab|fbiab|fbios|messengerforios)\b/i],
];

export function classifyClientContainer(userAgent: string | null | undefined): ClientContainer {
  const ua = String(userAgent || '').trim();
  if (!ua) return 'other_desktop';
  if (BOT_RE.test(ua)) return 'bot';
  for (const [id, re] of WEBVIEW_MATCHERS) { if (re.test(ua)) return id; }
  const isAndroid = /android/i.test(ua);
  if (/twitterandroid/i.test(ua) || (isAndroid && /\btwitter\b/i.test(ua))) return 'x_android';
  if (/\btwitter\b/i.test(ua) || /\bx-ios\b/i.test(ua) || /\bxapp\/[\d.]+/i.test(ua) || /(?:^|[^A-Za-z0-9])X\//.test(ua)) return isAndroid ? 'x_android' : 'x_ios';
  if (/\b(?:firefox|fxios)\//i.test(ua)) return 'firefox';
  if (isAndroid && /;\s*wv\)/i.test(ua)) return 'android_webview';
  if (/(?:iphone|ipad|ipod)/i.test(ua)) {
    if (/\b(?:crios|edgios)\//i.test(ua)) return 'chrome_mobile';
    if (/\bsafari\//i.test(ua) && !/\b(?:opios|duckduckgo)\//i.test(ua)) return 'safari_ios';
    return /applewebkit/i.test(ua) ? 'ios_webview' : 'other_mobile';
  }
  if (isAndroid || /(?:mobile|windows phone|harmonyos)/i.test(ua)) {
    return /\b(?:chrome|crios|edga|edgios)\//i.test(ua) ? 'chrome_mobile' : 'other_mobile';
  }
  if (/\b(?:chrome|chromium|edg|opr)\//i.test(ua)) return 'chrome_desktop';
  if (/\bsafari\//i.test(ua)) return 'safari_desktop';
  return 'other_desktop';
}

const EXACT_ROUTES = new Set<string>([
  '/', '/play', '/letter', '/my-font', '/history', '/contributors', '/about', '/donations',
  '/api/bootstrap', '/api/drawings', '/api/atlas', '/api/letters', '/api/replays', '/api/rank',
  '/api/history', '/api/contributors', '/api/metrics', '/api/metrics/event',
  '/api/telemetry', '/api/font-pack', '/api/health', '/api/identity',
  '/api/contributor-name', '/api/admin/import', '/api/donate/checkout',
]);

export function normalizeRouteTemplate(rawPath: string | null | undefined): string {
  let p = String(rawPath || '/').trim().split(/[?#]/, 1)[0];
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
  if (EXACT_ROUTES.has(p)) return p;
  if (p.startsWith('/char/') && p.length > 6) return '/char/:char';
  if (p.startsWith('/api/glyphs/') && p.length > 12) {
    return p.slice(12).endsWith('/drawings') ? '/api/glyphs/:id/drawings' : '/api/glyphs/:id';
  }
  if (p.startsWith('/api/letters/') && p.length > 13) return '/api/letters/:id';
  if (p.startsWith('/api/contributors/') && p.length > 18) return '/api/contributors/:id/runs';
  if (p.startsWith('/l/') && p.length > 3) return '/l/:id';
  if (p.startsWith('/r/') && p.length > 3) return '/r/:id';
  if (p.startsWith('/api/replays/') && p.length > 13) return '/api/replays/:id';
  if (p.startsWith('/api/og/run/') && p.length > 12) return '/api/og/run/:file';
  if (p.startsWith('/api/og/letter/') && p.length > 15) return '/api/og/letter/:file';
  if (p === '/assets' || p.startsWith('/assets/')) return '/assets';
  if (p === '/robots.txt' || p === '/llms.txt' || p === '/sitemap.xml' || p === '/sitemap-pages.xml' || /^\/sitemap-chars-\d+\.xml$/.test(p)) {
    return '/seo';
  }
  return '/other';
}

export function statusClassFromCode(code: unknown): '2xx' | '3xx' | '4xx' | '5xx' | 'other' {
  const n = Number(code) || 0;
  return n >= 500 ? '5xx' : n >= 400 ? '4xx' : n >= 300 ? '3xx' : n >= 200 ? '2xx' : 'other';
}

export function sanitizeErrorCode(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s || s.length > 64 || /\s|@|https?:\/\//i.test(s)) return 'runtime:unknown';
  const [a, b] = s.split(':');
  if (b !== undefined) {
    const src = ERROR_SOURCES.has(a) ? a : 'runtime';
    const type = b.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
    return `${src}:${type || 'unknown'}`;
  }
  const clean = a.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 32);
  return `runtime:${clean || 'unknown'}`;
}

const clampInt = (v: unknown, min: number, max: number): number =>
  Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : 0;

export function sanitizeTelemetryEvent(raw: unknown): SanitizedTelemetryEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as RawTelemetryEvent;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!VALID_CLIENT_EVENTS.has(name)) return null;
  const rawDim = typeof obj.dim === 'string' ? obj.dim.trim() : '';
  const ptr = typeof obj.ptr === 'string' && POINTER_SET.has(obj.ptr) ? obj.ptr : '';
  const lang = typeof obj.lang === 'string' && LANG_SET.has(obj.lang) ? obj.lang : '';
  let dim = '';
  let val = 0;

  if (name === 'drawing_input') {
    dim = POINTER_SET.has(rawDim) ? rawDim : ptr;
    if (!dim) return null;
  } else if (name === 'client_error') {
    dim = sanitizeErrorCode(rawDim);
  } else if (name === 'api_retry') {
    const idx = rawDim.lastIndexOf(':');
    const route = normalizeRouteTemplate(idx > 0 ? rawDim.slice(0, idx) : rawDim);
    const st = idx > 0 ? rawDim.slice(idx + 1) : '0';
    dim = `${route}:${/^(?:0|[45]\d\d|[45]xx)$/.test(st) ? st : '0'}`;
    val = clampInt(obj.val, 0, 60000);
  } else if (name === 'font_download_start' || name === 'font_download_done') {
    val = clampInt(obj.val, 0, 120000);
  } else if (Object.hasOwn(ENUM_DIMS, name)) {
    const [allowed, fallback] = ENUM_DIMS[name];
    dim = allowed.has(rawDim) ? rawDim : fallback;
    if (name === 'char_submitted' || name === 'round_abandoned') val = clampInt(obj.val, 0, 9);
    else if (name === 'round_completed') val = clampInt(obj.val, 0, 86400);
  }
  return { name, dim, ptr: name === 'drawing_input' ? dim : ptr, val, lang };
}

const DAILY_ROLLUP_FIXED = new Set<string>(['start_drawing', 'round_completed', 'round_abandoned', 'font_download_done', 'client_error']);
const DAILY_ROLLUP_DIM = new Set<string>(['donate_click', 'share_click', 'share_success', 'share_save_image', 'drawing_input']);
const DAILY_ROLLUP_VIEWS = new Set<string>(['donations', 'letter', 'history', 'contributors', 'notes']);

export function getDailyRollupForEvent(ev: SanitizedTelemetryEvent | null | undefined): DailyRollupKey | null {
  if (!ev?.name) return null;
  if (DAILY_ROLLUP_FIXED.has(ev.name)) return { metric: ev.name, dim: '' };
  if (DAILY_ROLLUP_DIM.has(ev.name)) return { metric: ev.name, dim: ev.dim || ev.ptr || 'other' };
  if (ev.name === 'view_change' && DAILY_ROLLUP_VIEWS.has(ev.dim)) return { metric: 'view_change', dim: ev.dim };
  return null;
}
