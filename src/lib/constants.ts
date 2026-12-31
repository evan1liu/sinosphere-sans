import type { GroupId, LangCode, OriginChoice, RegionId } from './types';
import {
  CORE_CATALOG_COUNT,
  EXT_CATALOG_COUNT,
  NON_DECOMPOSING_COMPAT_SET,
  TOTAL_CATALOG_COUNT,
} from './domain/catalogRanges';

export { CORE_CATALOG_COUNT, EXT_CATALOG_COUNT, TOTAL_CATALOG_COUNT };
export const SITE_NAME = 'Sinosphere Sans · 漢字圈共書';
export const CANONICAL_ORIGIN = 'https://sinosphere-sans.com';

const GLYPH_HEX_ID_RE = /^U\+([0-9A-F]{4,6})$/i;

export function isLegacyCompatGlyphId(id: string): boolean {
  const m = GLYPH_HEX_ID_RE.exec(String(id || ''));
  if (!m) return false;
  const cp = Number.parseInt(m[1], 16);
  return cp >= 0xf900 && cp <= 0xfaff && !NON_DECOMPOSING_COMPAT_SET.has(cp);
}

export const LANGUAGES: ReadonlyArray<{ code: LangCode; label: string }> = [
  { code: 'en', label: 'English' },
  { code: 'zh-CN', label: '🇨🇳 简体中文' },
  { code: 'ja', label: '🇯🇵 日本語' },
  { code: 'ko', label: '🇰🇷 한국어' },
  { code: 'zh-TW', label: '🇹🇼 繁體中文（臺灣）' },
  { code: 'zh-HK', label: '🇭🇰 繁體中文（香港）' },
];

export const SCRIPT_LABELS: Record<string, Record<string, string>> = {
  hanzi_shared: { en: 'Shared Hanzi / Kanji / Hanja', 'zh-TW': '共通漢字', 'zh-HK': '共通漢字', 'zh-CN': '共通汉字', ja: '共通漢字', ko: '공통 한자' },
  hanzi_trad: { en: 'Traditional Hanzi', 'zh-TW': '繁體漢字', 'zh-HK': '繁體漢字', 'zh-CN': '繁体汉字', ja: '繁体字', ko: '번체 한자' },
  hanzi_simp: { en: 'Simplified Hanzi', 'zh-TW': '簡體漢字', 'zh-HK': '簡體漢字', 'zh-CN': '简体汉字', ja: '簡体字', ko: '간체 한자' },
  kanji_jp: { en: 'Japanese Kanji', 'zh-TW': '日本漢字', 'zh-HK': '日本漢字', 'zh-CN': '日本汉字', ja: '日本漢字', ko: '일본 한자' },
  bopomofo: { en: 'Bopomofo (Zhuyin)', 'zh-TW': '注音符號', 'zh-HK': '注音符號', 'zh-CN': '注音符号', ja: '注音符号', ko: '주음부호' },
  hiragana: { en: 'Hiragana', 'zh-TW': '平假名', 'zh-HK': '平假名', 'zh-CN': '平假名', ja: '平仮名', ko: '히라가나' },
  katakana: { en: 'Katakana', 'zh-TW': '片假名', 'zh-HK': '片假名', 'zh-CN': '片假名', ja: '片仮名', ko: '가타카나' },
  hangul_jamo: { en: 'Hangul Jamo', 'zh-TW': '韓文字母', 'zh-HK': '韓文字母', 'zh-CN': '韩文字母', ja: 'ハングル字母', ko: '한글 자모' },
  hangul_syllable: { en: 'Hangul Syllable', 'zh-TW': '韓文音節', 'zh-HK': '韓文音節', 'zh-CN': '韩文音节', ja: 'ハングル音節', ko: '한글 음절' },
  punctuation: { en: 'East Asian Punctuation', 'zh-TW': '東亞標點', 'zh-HK': '東亞標點', 'zh-CN': '东亚标点', ja: '東アジア約物', ko: '동아시아 문장부호' },
  seal: { en: 'Small Seal Script', 'zh-TW': '小篆', 'zh-HK': '小篆', 'zh-CN': '小篆', ja: '小篆', ko: '소전' },
  tangut: { en: 'Tangut Script', 'zh-TW': '西夏文', 'zh-HK': '西夏文', 'zh-CN': '西夏文', ja: '西夏文字', ko: '서하문자' },
  jurchen: { en: 'Jurchen Script', 'zh-TW': '女真文', 'zh-HK': '女真文', 'zh-CN': '女真文', ja: '女真文字', ko: '여진문자' },
  khitan: { en: 'Khitan Small Script', 'zh-TW': '契丹小字', 'zh-HK': '契丹小字', 'zh-CN': '契丹小字', ja: '契丹小字', ko: '거란소자' },
  nushu: { en: 'Nüshu Script', 'zh-TW': '女書', 'zh-HK': '女書', 'zh-CN': '女书', ja: '女書', ko: '여서' },
  hentaigana: { en: 'Historical Kana', 'zh-TW': '變體假名', 'zh-HK': '變體假名', 'zh-CN': '变体假名', ja: '変体仮名', ko: '변체가나' },
  old_hangul: { en: 'Old Hangul Jamo', 'zh-TW': '古韓文字母', 'zh-HK': '古韓文字母', 'zh-CN': '古韩文字母', ja: '古ハングル字母', ko: '옛한글 자모' },
  cjk_radical: { en: 'CJK Radical', 'zh-TW': '漢字部首', 'zh-HK': '漢字部首', 'zh-CN': '汉字部首', ja: '漢字部首', ko: '한자 부수' },
  cjk_stroke: { en: 'CJK Stroke', 'zh-TW': '漢字筆畫', 'zh-HK': '漢字筆畫', 'zh-CN': '汉字笔画', ja: '漢字の画', ko: '한자 획' },
  cjk_symbol: { en: 'East Asian Symbol', 'zh-TW': '漢字圈符號', 'zh-HK': '漢字圈符號', 'zh-CN': '汉字圈符号', ja: '漢字圏記号', ko: '한자권 기호' },
};

export const VALID_LANGS = new Set<string>(LANGUAGES.map((l) => l.code));

export const FLAG_POPULATION_ORDER = ['🇨🇳', '🇯🇵', '🇰🇷', '🇹🇼', '🇭🇰'] as const;
const FLAG_RANK: Record<string, number> = Object.fromEntries(
  FLAG_POPULATION_ORDER.map((f, i) => [f, i])
);

export function sortFlagsByPopulation(flagStr: string): string {
  const matches = String(flagStr || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu);
  if (!matches || matches.length <= 1) return flagStr || '';
  const unique = Array.from(new Set(matches));
  unique.sort((a, b) => (FLAG_RANK[a] ?? 99) - (FLAG_RANK[b] ?? 99));
  return unique.join('');
}

export const GROUPS: ReadonlyArray<{
  id: GroupId;
  flags: string;
  shortLabel: string;
  nativeLabel: string;
}> = [
  { id: 'all', flags: '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', shortLabel: 'All', nativeLabel: '全部' },
  { id: 'cn', flags: '🇨🇳', shortLabel: 'CN', nativeLabel: '简体汉字' },
  { id: 'jp', flags: '🇯🇵', shortLabel: 'JP', nativeLabel: '漢字 · 仮名' },
  { id: 'kr', flags: '🇰🇷', shortLabel: 'KR', nativeLabel: '한글 · 한자' },
  { id: 'tw', flags: '🇹🇼', shortLabel: 'TW', nativeLabel: '繁體 · 注音' },
  { id: 'hk', flags: '🇭🇰', shortLabel: 'HK', nativeLabel: '繁體漢字' },
  { id: 'historical', flags: '🏛️', shortLabel: 'Historical', nativeLabel: '歷史古字' },
];

export const VALID_GROUPS = new Set<string>(GROUPS.map((g) => g.id));

export const ORIGIN_CHOICES: ReadonlyArray<OriginChoice> = [
  { id: 'cn', backendRegion: 'cn', flag: '🇨🇳', label: 'China', native: '中国' },
  { id: 'jp', backendRegion: 'jp', flag: '🇯🇵', label: 'Japan', native: '日本' },
  { id: 'kr', backendRegion: 'kr', flag: '🇰🇷', label: 'Korea', native: '한국' },
  { id: 'tw', backendRegion: 'tw', flag: '🇹🇼', label: 'Taiwan', native: '臺灣' },
  { id: 'hk', backendRegion: 'hk', flag: '🇭🇰', label: 'Hong Kong', native: '香港' },
  { id: 'other', backendRegion: 'other', flag: '🌐', label: 'Global', native: 'Global' },
];

export const ORIGIN_BY_ID: Record<string, OriginChoice> = Object.fromEntries(
  ORIGIN_CHOICES.map((o) => [o.id, o])
);

export const REGION_FLAG_MAP: Record<string, string> = {
  cn: '🇨🇳',
  jp: '🇯🇵',
  kr: '🇰🇷',
  tw: '🇹🇼',
  hk: '🇭🇰',
  tw_hk: '🇹🇼🇭🇰',
  other: '🌐',
};

export const SHORT_TAB_EN: Record<string, string> = {
  cn: 'CN',
  jp: 'JP',
  kr: 'KR',
  tw: 'TW',
  hk: 'HK',
};

export const ORDER_PALETTE = ['#b8372c', '#1f5a7a', '#3b6e4c', '#8c5a2b', '#6d4c7d'] as const;
export const ORDER_PALETTE_DARK = ['#e05d50', '#58a6d1', '#67b881', '#d69956', '#b187c7'] as const;

export const LOGO_CHARS: ReadonlyArray<{ char: string; id: string }> = [
  { char: '漢', id: 'U+6F22' },
  { char: '字', id: 'U+5B57' },
  { char: '圈', id: 'U+5708' },
  { char: '共', id: 'U+5171' },
  { char: '書', id: 'U+66F8' },
];

export const PINNED_LOGO_IDS = ['U+611B', 'U+6F22', 'U+5B57', 'U+5708', 'U+5171', 'U+66F8'] as const;

export const VALID_SHOWDOWN_REGIONS = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);

export function normalizeRegionId(region: string | null | undefined): RegionId {
  const key = String(region || '').trim().toLowerCase();
  if (key === 'tw_hk') return 'tw';
  if (key === 'cn' || key === 'jp' || key === 'kr' || key === 'tw' || key === 'hk' || key === 'other') {
    return key;
  }
  return 'other';
}

export function parseOrderKey(key: string): number[] {
  return String(key || '')
    .split('-')
    .map((n) => Number.parseInt(n, 10))
    .filter((n) => Number.isFinite(n) && n >= 0);
}
