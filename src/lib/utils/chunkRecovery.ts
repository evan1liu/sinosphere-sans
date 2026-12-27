export const CHUNK_RELOAD_GUARD_KEY = 'sinosphere_chunk_reload_guard';
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const STALE_CHUNK_PATTERNS: readonly RegExp[] = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /unable to preload css/i,
  /\bchunkloaderror\b/i,
  /\bloading (?:css )?chunk\b/i,
  /failed to load module script/i,
  /dynamically imported module/i,
];

function matchesStaleChunkText(text: string): boolean {
  return STALE_CHUNK_PATTERNS.some((re) => re.test(text));
}

function inspectError(err: unknown, seen: Set<object>, depth: number): boolean {
  if (err == null || depth > 6) return false;
  if (typeof err === 'string') return matchesStaleChunkText(err);
  if (typeof err !== 'object' || seen.has(err)) return false;
  seen.add(err);

  const rec = err as Record<string, unknown>;
  if (rec.type === 'vite:preloadError') return true;
  if (typeof rec.name === 'string' && matchesStaleChunkText(rec.name)) return true;
  if (typeof rec.message === 'string' && matchesStaleChunkText(rec.message)) return true;

  for (const key of ['reason', 'cause', 'error', 'payload', 'detail'] as const) {
    if (key in rec && inspectError(rec[key], seen, depth + 1)) return true;
  }
  return false;
}

export function isStaleChunkError(err: unknown): boolean {
  return inspectError(err, new Set<object>(), 0);
}

export interface RecoverFromStaleChunkOptions {
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  now?: number;
  navigate?: (url: string) => void;
  currentHref?: string;
}

const failedStorageTimestamps = new WeakMap<object, number>();
let nullStorageLastReloadAt = 0;

export function resetChunkRecoveryForTest(): void {
  nullStorageLastReloadAt = 0;
}

function getDefaultStorage(): Pick<Storage, 'getItem' | 'setItem'> | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function resolveSafeSameOriginHref(targetHref: string | undefined, currentHref: string): string | null {
  let base: URL;
  try {
    base = new URL(currentHref);
  } catch {
    return null;
  }
  if (base.protocol !== 'http:' && base.protocol !== 'https:') return null;

  const trimmed = typeof targetHref === 'string' ? targetHref.trim() : '';
  if (!trimmed) return base.href;

  try {
    const resolved = new URL(trimmed, base);
    if (resolved.origin === base.origin && (resolved.protocol === 'http:' || resolved.protocol === 'https:')) {
      return resolved.href;
    }
  } catch {
    // malformed targetHref falls back to currentHref
  }
  return base.href;
}

function parseTimestamp(raw: string | null): number {
  const n = raw ? Number(raw) : 0;
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function recoverFromStaleChunk(targetHref?: string, opts?: RecoverFromStaleChunkOptions): boolean {
  const currentHref =
    opts?.currentHref ?? (typeof window !== 'undefined' && window.location?.href ? window.location.href : '');
  const resolvedHref = resolveSafeSameOriginHref(targetHref, currentHref);
  if (!resolvedHref) return false;

  const navigate =
    opts?.navigate ??
    (typeof window !== 'undefined' && window.location ? (u: string) => window.location.assign(u) : null);
  if (!navigate) return false;

  const now = opts?.now ?? Date.now();
  const storage = opts && 'storage' in opts ? (opts.storage ?? null) : getDefaultStorage();

  let lastReloadAt = 0;
  if (storage) {
    try {
      lastReloadAt = parseTimestamp(storage.getItem(CHUNK_RELOAD_GUARD_KEY));
    } catch {
      lastReloadAt = 0;
    }
    const fallbackTs = failedStorageTimestamps.get(storage) ?? 0;
    if (fallbackTs > lastReloadAt) lastReloadAt = fallbackTs;
  } else {
    lastReloadAt = nullStorageLastReloadAt;
  }

  if (lastReloadAt > 0 && now >= lastReloadAt && now - lastReloadAt < CHUNK_RELOAD_COOLDOWN_MS) {
    return false;
  }

  if (storage) {
    try {
      storage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
    } catch {
      failedStorageTimestamps.set(storage, now);
    }
  } else {
    nullStorageLastReloadAt = now;
  }

  navigate(resolvedHref);
  return true;
}

export interface ErrorPageCopy {
  title: string;
  desc: string;
  reloadLabel: string;
}

type SupportedErrorLang = 'en' | 'zh-TW' | 'zh-HK' | 'zh-CN' | 'ja' | 'ko';

const COPY_404: Record<SupportedErrorLang, ErrorPageCopy> = {
  en: { title: 'Page not found', desc: 'We could not find this character, letter, or page.', reloadLabel: 'Reload page' },
  'zh-TW': { title: '找不到頁面', desc: '找不到此字符、信件或頁面。', reloadLabel: '重新載入' },
  'zh-HK': { title: '找不到頁面', desc: '找不到此字符、信件或頁面。', reloadLabel: '重新載入' },
  'zh-CN': { title: '未找到页面', desc: '未找到此字符、信件或页面。', reloadLabel: '重新加载' },
  ja: { title: 'ページが見つかりません', desc: 'この文字、手紙、またはページは見つかりませんでした。', reloadLabel: '再読み込み' },
  ko: { title: '페이지를 찾을 수 없습니다', desc: '이 글자, 편지 또는 페이지를 찾을 수 없습니다.', reloadLabel: '페이지 새로고침' },
};

const COPY_GENERIC: Record<SupportedErrorLang, ErrorPageCopy> = {
  en: {
    title: 'Something went wrong',
    desc: 'A new version of the site may be available, or a temporary error occurred. Tap Reload page to refresh.',
    reloadLabel: 'Reload page',
  },
  'zh-TW': {
    title: '頁面載入發生錯誤',
    desc: '網站可能已更新至最新版本，或發生暫時性錯誤。請點擊「重新載入」以重新整理頁面。',
    reloadLabel: '重新載入',
  },
  'zh-HK': {
    title: '頁面載入發生錯誤',
    desc: '網站可能已更新至最新版本，或發生暫時性錯誤。請點擊「重新載入」以重新整理頁面。',
    reloadLabel: '重新載入',
  },
  'zh-CN': {
    title: '页面加载出错',
    desc: '网站可能已更新至最新版本，或发生了临时错误。请点击“重新加载”刷新页面。',
    reloadLabel: '重新加载',
  },
  ja: {
    title: 'ページの読み込みに失敗しました',
    desc: 'サイトが新しいバージョンに更新されたか、一時的なエラーが発生した可能性があります。「再読み込み」を押して更新してください。',
    reloadLabel: '再読み込み',
  },
  ko: {
    title: '페이지를 불러오는 중 오류가 발생했습니다',
    desc: '새 버전이 배포되었거나 일시적인 오류가 발생했을 수 있습니다. 페이지 새로고침을 눌러 다시 시도해 주세요.',
    reloadLabel: '페이지 새로고침',
  },
};

function normalizeLang(lang: string): SupportedErrorLang {
  if (lang === 'en' || lang === 'zh-TW' || lang === 'zh-HK' || lang === 'zh-CN' || lang === 'ja' || lang === 'ko') return lang;
  const lower = String(lang || '').toLowerCase();
  if (lower.startsWith('zh-hk') || lower.startsWith('zh-mo') || lower.startsWith('zh-hant-hk') || lower.startsWith('yue')) return 'zh-HK';
  if (lower.startsWith('zh-tw') || lower.startsWith('zh-hant')) return 'zh-TW';
  if (lower.startsWith('zh')) return 'zh-CN';
  if (lower.startsWith('ja')) return 'ja';
  if (lower.startsWith('ko')) return 'ko';
  return 'en';
}

export function getErrorPageCopy(lang: string, status: number): ErrorPageCopy {
  const key = normalizeLang(lang);
  return status === 404 ? COPY_404[key] : COPY_GENERIC[key];
}
