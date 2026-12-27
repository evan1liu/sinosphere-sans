import type { LangCode } from '$lib/types';
import type { Dict } from '$lib/i18n';
import stringsRaw from './data/i18nData.json';

export const LANGUAGES: ReadonlyArray<{ code: LangCode; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'zh-CN', label: '🇨🇳 简体中文' },
  { code: 'ja', label: '🇯🇵 日本語' },
  { code: 'ko', label: '🇰🇷 한국어' },
  { code: 'zh-TW', label: '🇹🇼 繁體中文（臺灣）' },
  { code: 'zh-HK', label: '🇭🇰 繁體中文（香港）' },
];

export const STRINGS = stringsRaw as Record<LangCode, Dict>;

export function matchLanguageTag(rawTag: string | null | undefined): LangCode | null {
  const low = String(rawTag || '').toLowerCase();
  if (!low) return null;
  if (low.startsWith('ja')) return 'ja';
  if (low.startsWith('ko')) return 'ko';
  if (low.startsWith('yue')) return 'zh-HK';
  if (low.startsWith('zh')) {
    if (low.includes('-hk') || low.includes('-mo') || low.includes('yue')) {
      return 'zh-HK';
    }
    if (low.includes('hant') || low.includes('-tw')) {
      return 'zh-TW';
    }
    return 'zh-CN';
  }
  if (low.startsWith('en')) return 'en';
  return null;
}

export function t(lang: LangCode, key: string, vars: Record<string, string | number> = {}): string {
  const dict = STRINGS[lang] || STRINGS.en;
  let str = dict[key] ?? STRINGS.en[key] ?? key;
  for (const [k, v] of Object.entries(vars)) {
    str = str.replaceAll(`{${k}}`, String(v));
  }
  return str;
}
