import type { AtlasEntry, GlyphMeta } from '$lib/types';
import {
  EXTENDED_CATALOG_BLOCKS,
  HISTORICAL_SCRIPT_IDS,
  countBlockCodepoints,
  countExtendedPool,
  isDrawableUnicode18,
  lookupExtendedRange,
} from '$lib/domain/catalogRanges';
import curatedRaw from './data/catalogCuratedData.json';
import {
  EMPTY_COGNATES, LEGACY_COMPAT_FLAGS, LEGACY_COMPAT_GROUPS,
  buildAllHangulSyllables, buildRemainingBmpCjk, decodeHanziExtras,
} from './catalogBuilders';

export {
  EXTENDED_CATALOG_BLOCKS,
  HISTORICAL_SCRIPT_IDS,
  countExtendedPool,
  isDrawableUnicode18,
  lookupExtendedRange,
};

export const FLAG_POPULATION_ORDER = ['🇨🇳', '🇯🇵', '🇰🇷', '🇹🇼', '🇭🇰'] as const;
const FLAG_RANK: Record<string, number> = Object.fromEntries(FLAG_POPULATION_ORDER.map((f, i) => [f, i]));
const FLAG_TO_GROUP: Record<string, string> = { '🇨🇳': 'cn', '🇯🇵': 'jp', '🇰🇷': 'kr', '🇹🇼': 'tw', '🇭🇰': 'hk' };

export function sortFlagsByPopulation(flagStr: string): string {
  const matches = String(flagStr || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu);
  if (!matches || matches.length <= 1) return flagStr || '';
  const unique = Array.from(new Set(matches));
  unique.sort((a, b) => (FLAG_RANK[a] ?? 99) - (FLAG_RANK[b] ?? 99));
  return unique.join('');
}

function deriveGroupsFromFlags(sortedFlagStr: string, fallbackGroups: string[] = []): string[] {
  const matches = String(sortedFlagStr || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) || [];
  const derived = matches.map((f) => FLAG_TO_GROUP[f]).filter(Boolean);
  return derived.length > 0 ? derived : fallbackGroups;
}

export const GROUPS = [
  { id: 'all', label: { en: 'All Sinosphere', 'zh-TW': '全部漢字圈', 'zh-CN': '全部汉字圈', ja: '漢字圏すべて', ko: '한자권 전체' }, flags: '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', shortLabel: 'All', nativeLabel: '全部' },
  { id: 'cn', label: { en: 'China', 'zh-TW': '中國大陸', 'zh-CN': '中国大陆', ja: '中国', ko: '중국' }, flags: '🇨🇳', shortLabel: 'CN', nativeLabel: '简体汉字' },
  { id: 'jp', label: { en: 'Japan', 'zh-TW': '日本', 'zh-CN': '日本', ja: '日本', ko: '일본' }, flags: '🇯🇵', shortLabel: 'JP', nativeLabel: '漢字 · 仮名' },
  { id: 'kr', label: { en: 'Korea', 'zh-TW': '韓國', 'zh-CN': '韩国', ja: '韓国', ko: '한국' }, flags: '🇰🇷', shortLabel: 'KR', nativeLabel: '한글 · 한자' },
  { id: 'tw', label: { en: 'Taiwan', 'zh-TW': '臺灣', 'zh-CN': '台湾', ja: '台湾', ko: '대만' }, flags: '🇹🇼', shortLabel: 'TW', nativeLabel: '繁體 · 注音' },
  { id: 'hk', label: { en: 'Hong Kong', 'zh-TW': '香港', 'zh-CN': '香港', ja: '香港', ko: '홍콩' }, flags: '🇭🇰', shortLabel: 'HK', nativeLabel: '繁體漢字' },
  { id: 'historical', label: { en: 'Historical', 'zh-TW': '歷史古字', 'zh-CN': '历史古字', ja: '古文字', ko: '고문자' }, flags: '🏛️', shortLabel: 'Historical', nativeLabel: '歷史古字' },
] as const;

export const REGION_OPTIONS = [
  { id: 'cn', flags: '🇨🇳', name: 'China (简体)' }, { id: 'jp', flags: '🇯🇵', name: 'Japan (漢字・仮名)' },
  { id: 'kr', flags: '🇰🇷', name: 'Korea (한글・한자)' }, { id: 'tw', flags: '🇹🇼', name: 'Taiwan (繁體・注音)' },
  { id: 'hk', flags: '🇭🇰', name: 'Hong Kong (繁體)' }, { id: 'other', flags: '🌐', name: 'Global / Diaspora' },
] as const;

export const SCRIPT_LABELS: Record<string, Record<string, string>> = {
  hanzi_shared: { en: 'Shared Hanzi / Kanji / Hanja', 'zh-TW': '共通漢字', 'zh-CN': '共通汉字', ja: '共通漢字', ko: '공통 한자' },
  hanzi_trad: { en: 'Traditional Hanzi', 'zh-TW': '繁體漢字', 'zh-CN': '繁体汉字', ja: '繁体字', ko: '번체 한자' },
  hanzi_simp: { en: 'Simplified Hanzi', 'zh-TW': '簡體漢字', 'zh-CN': '简体汉字', ja: '簡体字', ko: '간체 한자' },
  kanji_jp: { en: 'Japanese Kanji', 'zh-TW': '日本漢字', 'zh-CN': '日本汉字', ja: '日本漢字', ko: '일본 한자' },
  bopomofo: { en: 'Bopomofo (Zhuyin)', 'zh-TW': '注音符號', 'zh-CN': '注音符号', ja: '注音符号', ko: '주음부호' },
  hiragana: { en: 'Hiragana', 'zh-TW': '平假名', 'zh-CN': '平假名', ja: '平仮名', ko: '히라가나' },
  katakana: { en: 'Katakana', 'zh-TW': '片假名', 'zh-CN': '片假名', ja: '片仮名', ko: '가타카나' },
  hangul_jamo: { en: 'Hangul Jamo', 'zh-TW': '韓文字母', 'zh-CN': '韩文字母', ja: 'ハングル字母', ko: '한글 자모' },
  hangul_syllable: { en: 'Hangul Syllable', 'zh-TW': '韓文音節', 'zh-CN': '韩文音节', ja: 'ハングル音節', ko: '한글 음절' },
  punctuation: { en: 'East Asian Punctuation', 'zh-TW': '東亞標點', 'zh-CN': '东亚标点', ja: '東アジア約物', ko: '동아시아 문장부호' },
  seal: { en: 'Small Seal Script', 'zh-TW': '小篆', 'zh-CN': '小篆', ja: '小篆', ko: '소전' },
  tangut: { en: 'Tangut Script', 'zh-TW': '西夏文', 'zh-CN': '西夏文', ja: '西夏文字', ko: '서하문자' },
  jurchen: { en: 'Jurchen Script', 'zh-TW': '女真文', 'zh-CN': '女真文', ja: '女真文字', ko: '여진문자' },
  khitan: { en: 'Khitan Small Script', 'zh-TW': '契丹小字', 'zh-CN': '契丹小字', ja: '契丹小字', ko: '거란소자' },
  nushu: { en: 'Nüshu Script', 'zh-TW': '女書', 'zh-CN': '女书', ja: '女書', ko: '여서' },
  hentaigana: { en: 'Historical Kana', 'zh-TW': '變體假名', 'zh-CN': '变体假名', ja: '変体仮名', ko: '변체가나' },
  old_hangul: { en: 'Old Hangul Jamo', 'zh-TW': '古韓文字母', 'zh-CN': '古韩文字母', ja: '古ハングル字母', ko: '옛한글 자모' },
  cjk_radical: { en: 'CJK Radical', 'zh-TW': '漢字部首', 'zh-CN': '汉字部首', ja: '漢字部首', ko: '한자 부수' },
  cjk_stroke: { en: 'CJK Stroke', 'zh-TW': '漢字筆畫', 'zh-CN': '汉字笔画', ja: '漢字の画', ko: '한자 획' },
  cjk_symbol: { en: 'East Asian Symbol', 'zh-TW': '漢字圈符號', 'zh-CN': '汉字圈符号', ja: '漢字圏記号', ko: '한자권 기호' },
};

export const charToGlyphId = (ch: string): string => `U+${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;

function makeGlyph(input: { char: string; flags: string; groups: string[]; scriptType: string; originNote: string; reading?: string; meaning?: string; cognates?: string[]; strokeOrderNote?: string; priority?: number; tier?: number }): GlyphMeta {
  const sortedFlags = sortFlagsByPopulation(input.flags);
  return {
    id: charToGlyphId(input.char), char: input.char, flags: sortedFlags, groups: deriveGroupsFromFlags(sortedFlags, input.groups),
    scriptType: input.scriptType, originNote: input.originNote, reading: input.reading || '', meaning: input.meaning || '',
    cognates: input.cognates || [], strokeOrderNote: input.strokeOrderNote || '', priority: input.priority ?? 100, tier: input.tier ?? 1,
  };
}

interface CuratedData {
  CORE_COMMON_HANZI: Array<[string, string, string[], string, string, string, string, string[], string, number]>;
  REGIONAL_HANZI: Array<[string, string, string[], string, string, string, string, string[], string, number]>;
  BOPOMOFO_LIST: Array<[string, string]>; HIRAGANA_LIST: Array<[string, string]>; KATAKANA_LIST: Array<[string, string]>;
  HANGUL_JAMO_LIST: Array<[string, string, string]>; HANGUL_SYLLABLES_LIST: Array<[string, string, string]>;
  PUNCTUATION_LIST: Array<[string, string, string[], string, string, string]>; HK_CANTONESE_LIST: Array<[string, string, string]>;
}
const curated = curatedRaw as unknown as CuratedData;

const BASE_CATALOG: GlyphMeta[] = [
  ...curated.CORE_COMMON_HANZI.map(([char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority]) => makeGlyph({ char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority, tier: 1 })),
  ...curated.REGIONAL_HANZI.map(([char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority]) => makeGlyph({ char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority, tier: 1 })),
  ...curated.BOPOMOFO_LIST.map(([char, reading], idx) => makeGlyph({ char, flags: '🇹🇼', groups: ['tw'], scriptType: 'bopomofo', originNote: 'Taiwan (Bopomofo / Zhuyin Fuhao phonetic system)', reading, meaning: idx >= 37 ? `Zhuyin ${reading}` : `Zhuyin “${reading}”`, strokeOrderNote: char === 'ㄧ' ? 'Drawn horizontally in horizontal text, vertically in traditional vertical text.' : '', priority: 150 + idx, tier: 1 })),
  ...curated.HIRAGANA_LIST.map(([char, reading], idx) => makeGlyph({ char, flags: '🇯🇵', groups: ['jp'], scriptType: 'hiragana', originNote: 'Japan (Hiragana syllabary, derived from cursive Man’yōgana)', reading, meaning: `Hiragana “${reading}”`, strokeOrderNote: char === 'あ' ? 'Horizontal top, gently curving vertical, then sweeping continuous loop.' : char === 'も' ? 'Vertical curved hook first, then the two horizontal bars — opposite of what many learners guess!' : char === 'や' ? 'Loop first, small top-right dot second, diagonal stem last.' : '', priority: 200 + idx, tier: 1 })),
  ...curated.KATAKANA_LIST.map(([char, reading], idx) => makeGlyph({ char, flags: '🇯🇵', groups: ['jp'], scriptType: 'katakana', originNote: 'Japan (Katakana syllabary, derived from Kanji fragments)', reading, meaning: `Katakana “${reading}”`, strokeOrderNote: char === 'シ' ? 'Two nearly horizontal dots stacked vertically, then an upward sweep from bottom-left!' : char === 'ツ' ? 'Two nearly vertical dots side-by-side, then a downward sweep from top-right!' : '', priority: 300 + idx, tier: 1 })),
  ...curated.HANGUL_JAMO_LIST.map(([char, reading, desc], idx) => makeGlyph({ char, flags: '🇰🇷', groups: ['kr'], scriptType: 'hangul_jamo', originNote: 'Korea (Hangul Jamo, promulgated by King Sejong in 1446)', reading, meaning: `Hangul ${desc}`, strokeOrderNote: char === 'ㅂ' ? 'Left vertical, right vertical, middle bar, bottom bar (4 strokes).' : char === 'ㅁ' ? 'Left vertical, top-right corner, bottom bar (3 strokes).' : char === 'ㄹ' ? 'Three strokes: top corner, middle bar, bottom L-bend.' : '', priority: 400 + idx, tier: 1 })),
  ...curated.HANGUL_SYLLABLES_LIST.map(([char, reading, meaning], idx) => makeGlyph({ char, flags: '🇰🇷', groups: ['kr'], scriptType: 'hangul_syllable', originNote: 'Korea (KS X 1001 everyday Hangul syllable)', reading, meaning, strokeOrderNote: 'Written top-to-bottom, left-to-right: initial consonant → vowel → final consonant (batchim).', priority: 460 + idx, tier: 1 })),
  ...curated.PUNCTUATION_LIST.map(([char, flags, groups, originNote, reading, meaning], idx) => makeGlyph({ char, flags, groups, scriptType: 'punctuation', originNote, reading, meaning, priority: 500 + idx, tier: 1 })),
];

const HK_GLYPHS: GlyphMeta[] = curated.HK_CANTONESE_LIST.map(([char, reading, meaning], idx) =>
  makeGlyph({ char, flags: '🇭🇰', groups: ['hk'], scriptType: 'hanzi_trad', originNote: 'Hong Kong (Written Cantonese)', reading, meaning, priority: 540 + idx, tier: 1 })
);

const SEEN_CHAR_SET = new Set<string>([...BASE_CATALOG.map((g) => g.char), ...HK_GLYPHS.map((g) => g.char)]);
const hanziExtra = decodeHanziExtras(SEEN_CHAR_SET, 600);
const hangulExtra = buildAllHangulSyllables(SEEN_CHAR_SET, hanziExtra.nextPriority);
let tier2Priority = hangulExtra.nextPriority;
for (const g of hanziExtra.tier2) g.priority = tier2Priority++;
for (const g of hangulExtra.tier2) g.priority = tier2Priority++;
const bmpCjkExtra = buildRemainingBmpCjk(SEEN_CHAR_SET, tier2Priority);

export const CATALOG: GlyphMeta[] = [...BASE_CATALOG, ...HK_GLYPHS, ...hanziExtra.tier1, ...hangulExtra.tier1, ...hanziExtra.tier2, ...hangulExtra.tier2, ...bmpCjkExtra];

export const EXTENDED_CJK_BLOCKS: ReadonlyArray<{ name: string; start: number; end: number }> =
  EXTENDED_CATALOG_BLOCKS.filter((b) => b.pool === 'ext_cjk').map((b) => ({
    name: b.name,
    start: b.subranges[0][0],
    end: b.subranges[0][1],
  }));

const RAW_CATALOG_BY_ID: Record<string, GlyphMeta> = Object.create(null);
const RAW_CATALOG_BY_CHAR: Record<string, GlyphMeta> = Object.create(null);
let materializedInExtBlocks = 0;
for (let i = 0; i < CATALOG.length; i++) {
  const g = CATALOG[i]; RAW_CATALOG_BY_ID[g.id] = g; RAW_CATALOG_BY_CHAR[g.char] = g;
  const cp = g.char.codePointAt(0) ?? 0;
  if (lookupExtendedRange(cp) !== null) materializedInExtBlocks++;
}
const totalExtBlockCodepoints = EXTENDED_CATALOG_BLOCKS.reduce((s, b) => s + countBlockCodepoints(b), 0);

export const TOTAL_CATALOG_COUNT = CATALOG.length + (totalExtBlockCodepoints - materializedInExtBlocks);

const LAZY_CACHE_LIMIT = 4000;
const LAZY_GLYPH_BY_CP = new Map<number, GlyphMeta>();
const GLYPH_ID_RE = /^U\+([0-9A-F]{4,6})$/;

function synthesizeLazyGlyph(cp: number): GlyphMeta | undefined {
  const cached = LAZY_GLYPH_BY_CP.get(cp);
  if (cached) { LAZY_GLYPH_BY_CP.delete(cp); LAZY_GLYPH_BY_CP.set(cp, cached); return cached; }
  const block = lookupExtendedRange(cp);
  let glyph: GlyphMeta | null = null;
  if (block) {
    glyph = {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCodePoint(cp),
      flags: block.flags,
      groups: [...block.groups],
      scriptType: block.scriptType,
      originNote: block.originNote,
      reading: '',
      meaning: '',
      cognates: EMPTY_COGNATES,
      strokeOrderNote: '',
      priority: (block.tier === 4 ? 500000 : 100000) + cp,
      tier: block.tier,
    };
  } else if (cp >= 0xf900 && cp <= 0xfaff) {
    glyph = {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCodePoint(cp),
      flags: LEGACY_COMPAT_FLAGS,
      groups: LEGACY_COMPAT_GROUPS,
      scriptType: 'hanzi_shared',
      originNote: 'Unicode CJK Compatibility Ideograph (legacy alias)',
      reading: '',
      meaning: '',
      cognates: EMPTY_COGNATES,
      strokeOrderNote: '',
      priority: 100000 + cp,
      tier: 2,
    };
  }
  if (!glyph) return undefined;
  if (LAZY_GLYPH_BY_CP.size >= LAZY_CACHE_LIMIT) { const first = LAZY_GLYPH_BY_CP.keys().next().value; if (first !== undefined) LAZY_GLYPH_BY_CP.delete(first); }
  LAZY_GLYPH_BY_CP.set(cp, glyph);
  return glyph;
}

export function isCoreCatalogGlyphId(id: string): boolean {
  return typeof id === 'string' && RAW_CATALOG_BY_ID[id] !== undefined;
}

export function isExtCatalogGlyphId(id: string): boolean {
  if (typeof id !== 'string' || RAW_CATALOG_BY_ID[id] !== undefined) return false;
  const m = GLYPH_ID_RE.exec(id);
  if (!m) return false;
  const cp = Number.parseInt(m[1], 16);
  if ('U+' + cp.toString(16).toUpperCase().padStart(4, '0') !== id) return false;
  return lookupExtendedRange(cp) !== null;
}

export function lookupGlyphById(id: string): GlyphMeta | undefined {
  if (typeof id !== 'string') return undefined;
  const direct = RAW_CATALOG_BY_ID[id];
  if (direct) return direct;
  const m = GLYPH_ID_RE.exec(id);
  if (!m) return undefined;
  const cp = Number.parseInt(m[1], 16);
  if ('U+' + cp.toString(16).toUpperCase().padStart(4, '0') !== id) return undefined;
  return synthesizeLazyGlyph(cp);
}

export function lookupGlyphByChar(ch: string): GlyphMeta | undefined {
  if (typeof ch !== 'string' || ch.length === 0) return undefined;
  const direct = RAW_CATALOG_BY_CHAR[ch];
  if (direct) return direct;
  const cp = ch.codePointAt(0);
  if (cp === undefined || ch.length !== (cp > 0xffff ? 2 : 1)) return undefined;
  return synthesizeLazyGlyph(cp);
}

export const CATALOG_BY_ID: Record<string, GlyphMeta | undefined> = new Proxy(RAW_CATALOG_BY_ID, {
  get(target, prop) { if (typeof prop !== 'string') return undefined; const hit = target[prop]; return hit !== undefined ? hit : lookupGlyphById(prop); },
  has(target, prop) { if (typeof prop !== 'string') return false; return prop in target || lookupGlyphById(prop) !== undefined; },
});

export const CATALOG_BY_CHAR: Record<string, GlyphMeta | undefined> = new Proxy(RAW_CATALOG_BY_CHAR, {
  get(target, prop) { if (typeof prop !== 'string') return undefined; const hit = target[prop]; return hit !== undefined ? hit : lookupGlyphByChar(prop); },
  has(target, prop) { if (typeof prop !== 'string') return false; return prop in target || lookupGlyphByChar(prop) !== undefined; },
});

const GROUP_CATALOG_CACHE: Record<string, GlyphMeta[]> = {};
export function getCatalogByGroup(groupId: string): GlyphMeta[] {
  if (!groupId || groupId === 'all') return CATALOG;
  if (!GROUP_CATALOG_CACHE[groupId]) {
    const list = CATALOG.filter((g) => g.groups.includes(groupId));
    if (groupId === 'kr') {
      const rank = (g: GlyphMeta) => g.scriptType === 'hangul_syllable' ? (g.tier === 2 ? 2 : 0) : g.scriptType === 'hangul_jamo' ? 1 : g.tier === 2 ? 4 : 3;
      list.sort((a, b) => rank(a) - rank(b) || (a.priority ?? 0) - (b.priority ?? 0));
    }
    GROUP_CATALOG_CACHE[groupId] = list;
  }
  return GROUP_CATALOG_CACHE[groupId];
}

const getAtlasCount = (atlas: Record<string, number | AtlasEntry | undefined>, id: string): number => {
  const entry = atlas[id];
  return typeof entry === 'number' ? entry : entry?.n || 0;
};

export function rankCatalogForView(list: ReadonlyArray<GlyphMeta>, groupId = 'all', atlas: Record<string, number | AtlasEntry | undefined> = {}): GlyphMeta[] {
  const isAll = !groupId || groupId === 'all';
  const bucketOf = (g: GlyphMeta) => {
    const isExtTier = (g.tier ?? 1) >= 2;
    if (isAll) return isExtTier ? 1 : 0;
    const base = isExtTier ? 3 : 0;
    if (g.groups.length === 1 && g.groups[0] === groupId) return base;
    if ((groupId === 'tw' || groupId === 'hk') && !g.groups.includes('cn')) return base + 1;
    return base + 2;
  };
  return [...list].sort((a, b) => {
    if (isAll) { if (a.id === 'U+611B' && b.id !== 'U+611B') return -1; if (b.id === 'U+611B' && a.id !== 'U+611B') return 1; }
    const ba = bucketOf(a), bb = bucketOf(b);
    if (ba !== bb) return ba - bb;
    return getAtlasCount(atlas, b.id) - getAtlasCount(atlas, a.id);
  });
}

let GROUP_COUNTS_CACHE: Record<string, number> | null = null;
export function getGroupCounts(): Record<string, number> {
  if (!GROUP_COUNTS_CACHE) {
    GROUP_COUNTS_CACHE = { all: CATALOG.length, cn: getCatalogByGroup('cn').length, jp: getCatalogByGroup('jp').length, kr: getCatalogByGroup('kr').length, tw: getCatalogByGroup('tw').length, hk: getCatalogByGroup('hk').length };
  }
  return { ...GROUP_COUNTS_CACHE };
}
