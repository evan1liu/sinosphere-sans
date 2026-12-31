/**
 * Single declarative source of truth (`[R268]`) for all Unicode 18.0.0 extended
 * Sinosphere ranges (dynamically summed into `EXT_CATALOG_COUNT` / `TOTAL_CATALOG_COUNT`).
 * Zero unassigned holes, zero duplicates, excludes blank Khitan U+18CFF placeholder,
 * IDC dashed-box layout operators, technical/postal symbols, and combining marks.
 */

export const HISTORICAL_SCRIPT_IDS = [
  'all', 'seal', 'tangut', 'jurchen', 'khitan', 'nushu', 'hentaigana', 'old_hangul',
] as const;

export type HistoricalScriptId = (typeof HISTORICAL_SCRIPT_IDS)[number];
export type SpecificHistoricalScriptId = Exclude<HistoricalScriptId, 'all'>;
export const VALID_HISTORICAL_SCRIPTS = new Set<string>(HISTORICAL_SCRIPT_IDS);

export function normalizeHistoricalScript(raw: string | null | undefined): HistoricalScriptId {
  const key = String(raw || '').trim().toLowerCase();
  return VALID_HISTORICAL_SCRIPTS.has(key) ? (key as HistoricalScriptId) : 'all';
}

/** 12 non-decomposing CJK Unified Ideographs inside U+F900..U+FAFF. */
export const NON_DECOMPOSING_COMPAT_CODEPOINTS = [
  0xfa0e, 0xfa0f, 0xfa11, 0xfa13, 0xfa14, 0xfa1f,
  0xfa21, 0xfa23, 0xfa24, 0xfa27, 0xfa28, 0xfa29,
] as const;
export const NON_DECOMPOSING_COMPAT_SET = new Set<number>(NON_DECOMPOSING_COMPAT_CODEPOINTS);

/** 10 curated Compat Supp characters materialized in CATALOG needing ext-font/v2 WOFF2 slices. */
export const COMPAT_SUPP_FONT_CODEPOINTS = new Set<number>([
  0x2f825, 0x2f83b, 0x2f840, 0x2f878, 0x2f894, 0x2f8a6, 0x2f8cd, 0x2f994, 0x2f9bc, 0x2f9d4,
]);

export type ExtendedPoolKind = 'ext_cjk' | 'extended_modern' | 'historical';
export type FontPartKind = 'regular' | 'extA' | 'extB' | 'historical';
export type CodepointRange = readonly [number, number];

export interface ExtendedCatalogBlock {
  readonly id: string;
  readonly name: string;
  readonly tier: 3 | 4;
  readonly scriptType: string;
  readonly pool: ExtendedPoolKind;
  readonly historicalScript?: SpecificHistoricalScriptId;
  readonly groups: readonly string[];
  readonly flags: string;
  readonly originNote: string;
  readonly subranges: ReadonlyArray<CodepointRange>;
  readonly needsV2Font: boolean;
  readonly hasMetaV1: boolean;
  readonly fontPart: FontPartKind;
}

const CJK_G = ['cn', 'jp', 'tw', 'hk'] as const, CJK_F = '🇨🇳🇯🇵🇹🇼🇭🇰';
const ALL_G = ['cn', 'jp', 'kr', 'tw', 'hk'] as const, ALL_F = '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰';
const JP_G = ['jp'] as const, JP_TW_G = ['jp', 'tw'] as const, KR_G = ['kr'] as const;
const CN_TW_G = ['cn', 'tw'] as const, HIST_G = ['historical'] as const, HIST_F = '🏛️';

type BlockSpec = [
  id: string, name: string, tier: 3 | 4, scriptType: string, pool: ExtendedPoolKind,
  historicalScript: SpecificHistoricalScriptId | undefined, groups: readonly string[], flags: string,
  originNote: string, fontPart: FontPartKind, subranges: ReadonlyArray<CodepointRange>,
];

const BLOCK_SPECS: ReadonlyArray<BlockSpec> = [
  // CJK Unified Ideographs Extensions B–J (Unicode 18.0.0; includes U17/U18 tails + Ext J)
  ['ext_b', 'Ext B', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext B', 'extA', [[0x20000, 0x2a6df]]],
  ['ext_c', 'Ext C', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext C', 'extB', [[0x2a700, 0x2b73f]]],
  ['ext_d', 'Ext D', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext D', 'extB', [[0x2b740, 0x2b81e]]],
  ['ext_e', 'Ext E', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext E', 'extB', [[0x2b820, 0x2cead]]],
  ['ext_f', 'Ext F', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext F', 'extB', [[0x2ceb0, 0x2ebe0]]],
  ['ext_i', 'Ext I', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext I', 'extB', [[0x2ebf0, 0x2ee5d]]],
  ['ext_g', 'Ext G', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext G', 'extB', [[0x30000, 0x3134a]]],
  ['ext_h', 'Ext H', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext H', 'extB', [[0x31350, 0x323af]]],
  ['ext_j', 'Ext J', 3, 'hanzi_shared', 'ext_cjk', undefined, CJK_G, CJK_F, 'Unicode CJK Unified Ideographs Ext J', 'extB', [[0x323b0, 0x33479]]],

  // 12 Non-decomposing Unified Ideographs in Compatibility Block
  ['compat_unified', 'CJK Unified (Compat Block)', 3, 'hanzi_shared', 'extended_modern', undefined, ALL_G, ALL_F, 'Unicode CJK Unified Ideograph', 'regular',
    [[0xfa0e, 0xfa0f], [0xfa11, 0xfa11], [0xfa13, 0xfa14], [0xfa1f, 0xfa1f], [0xfa21, 0xfa21], [0xfa23, 0xfa24], [0xfa27, 0xfa29]]],

  // Japanese Historical & Extended Kana (+352; lead with Hentaigana U+1B000.. for clean browsing)
  ['hentaigana', 'Hentaigana', 3, 'hentaigana', 'extended_modern', 'hentaigana', JP_G, '🇯🇵', 'Japan (Historical Hentaigana)', 'historical', [[0x1b000, 0x1b0ff], [0x1b100, 0x1b128]]],
  ['small_kana_ext', 'Small Kana Extension', 3, 'hentaigana', 'extended_modern', 'hentaigana', JP_G, '🇯🇵', 'Japan (Small Kana Extension)', 'historical', [[0x1b132, 0x1b132], [0x1b150, 0x1b152], [0x1b155, 0x1b155], [0x1b164, 0x1b168]]],
  ['kana_ext_b', 'Kana Extended-B', 3, 'hentaigana', 'extended_modern', 'hentaigana', JP_TW_G, '🇯🇵🇹🇼', 'Taiwanese Kana (Kana Extended-B)', 'historical', [[0x1aff0, 0x1aff3], [0x1aff5, 0x1affb], [0x1affd, 0x1affe]]],
  ['hiragana_ext', 'Extended Hiragana', 3, 'hiragana', 'extended_modern', 'hentaigana', JP_G, '🇯🇵', 'Japan (Extended Hiragana)', 'regular', [[0x3094, 0x3096], [0x309b, 0x309f]]],
  ['katakana_ext', 'Extended Katakana', 3, 'katakana', 'extended_modern', 'hentaigana', JP_G, '🇯🇵', 'Japan (Extended & Phonetic Katakana)', 'regular', [[0x30a0, 0x30a0], [0x30f7, 0x30fa], [0x30fd, 0x30ff], [0x31f0, 0x31ff]]],

  // Old Hangul / Archaic Jamo (+397)
  ['old_hangul', 'Old Hangul Jamo', 3, 'old_hangul', 'extended_modern', 'old_hangul', KR_G, '🇰🇷', 'Korea (Old Hangul & Archaic Jamo)', 'regular',
    [[0x1100, 0x115e], [0x1161, 0x11ff], [0x3165, 0x318e], [0xa960, 0xa97c], [0xd7b0, 0xd7c6], [0xd7cb, 0xd7fb]]],

  // Modern Extended CJK Radicals, Strokes, Bopomofo, Kanbun, Suzhou Numerals & Counting Rods (non-Historical)
  ['cjk_radicals_supp', 'CJK Radicals Supplement', 3, 'cjk_radical', 'extended_modern', undefined, ALL_G, ALL_F, 'Unicode CJK Radicals Supplement', 'regular', [[0x2e80, 0x2e99], [0x2e9b, 0x2ef3]]],
  ['cjk_symbols_ext', 'Suzhou Numerals & Zero', 3, 'cjk_symbol', 'extended_modern', undefined, ALL_G, ALL_F, 'Ideographic Zero & Suzhou Numerals', 'regular', [[0x3007, 0x3007], [0x3021, 0x3029], [0x3038, 0x303a]]],
  ['bopomofo_ext', 'Extended Bopomofo', 3, 'bopomofo', 'extended_modern', undefined, CN_TW_G, '🇨🇳🇹🇼', 'Archaic & Extended Bopomofo', 'regular', [[0x312a, 0x312f], [0x31a0, 0x31bf]]],
  ['kanbun', 'Kanbun', 3, 'cjk_symbol', 'extended_modern', undefined, JP_G, '🇯🇵', 'Japan (Kanbun Kaeriten Marks)', 'regular', [[0x3190, 0x319f]]],
  ['cjk_strokes', 'CJK Strokes', 3, 'cjk_stroke', 'extended_modern', undefined, ALL_G, ALL_F, 'Unicode CJK Strokes', 'regular', [[0x31c0, 0x31e5]]],
  ['ideog_sym_punct', 'Ideographic Symbols', 3, 'cjk_symbol', 'extended_modern', undefined, ALL_G, ALL_F, 'Unicode Ideographic Symbols & Punctuation', 'historical', [[0x16fe0, 0x16fe3], [0x16ff2, 0x16ff6]]],
  ['counting_rods', 'Counting Rods', 3, 'cjk_symbol', 'extended_modern', undefined, ALL_G, ALL_F, 'Counting Rod Numerals (算籌)', 'historical', [[0x1d360, 0x1d378]]],

  // Historical Sinosphere Scripts (Tier 4: +20,224 drawable)
  ['tangut', 'Tangut', 4, 'tangut', 'historical', 'tangut', HIST_G, HIST_F, 'Western Xia Tangut Script (Unicode 18.0)', 'historical',
    [[0x17000, 0x187ff], [0x18800, 0x18aff], [0x18d00, 0x18d20], [0x18d80, 0x18df2]]],
  ['khitan', 'Khitan Small Script', 4, 'khitan', 'historical', 'khitan', HIST_G, HIST_F, 'Liao Khitan Small Script (Unicode 18.0)', 'historical', [[0x18b00, 0x18cda]]],
  ['nushu', 'Nüshu', 4, 'nushu', 'historical', 'nushu', HIST_G, HIST_F, 'Hunan Nüshu Script (女書)', 'historical', [[0x1b170, 0x1b2fb]]],
  ['jurchen', 'Jurchen', 4, 'jurchen', 'historical', 'jurchen', HIST_G, HIST_F, 'Jin Jurchen Script & Radicals (Unicode 18.0)', 'historical', [[0x18e00, 0x19191], [0x191a0, 0x191d2]]],
  ['seal', 'Small Seal', 4, 'seal', 'historical', 'seal', HIST_G, HIST_F, 'Qin Small Seal Script (小篆, Unicode 18.0)', 'historical', [[0x3d000, 0x3fc3f]]],
];

export const EXTENDED_CATALOG_BLOCKS: ReadonlyArray<ExtendedCatalogBlock> = BLOCK_SPECS.map(
  ([id, name, tier, scriptType, pool, historicalScript, groups, flags, originNote, fontPart, subranges]) => ({
    id, name, tier, scriptType, pool, historicalScript, groups, flags, originNote, subranges,
    needsV2Font: true, hasMetaV1: pool !== 'ext_cjk', fontPart,
  })
);

const SORTED_SUBRANGES = EXTENDED_CATALOG_BLOCKS.flatMap((block) =>
  block.subranges.map(([start, end]) => ({ start, end, block }))
).sort((a, b) => a.start - b.start);

/** O(log N) lookup of any extended/historical Unicode 18.0 codepoint (~5 comparisons). */
export function lookupExtendedRange(cp: number): ExtendedCatalogBlock | null {
  if (!Number.isInteger(cp) || cp < 0x1100 || cp > 0x3fc3f) return null;
  let lo = 0, hi = SORTED_SUBRANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const item = SORTED_SUBRANGES[mid];
    if (cp < item.start) hi = mid - 1;
    else if (cp > item.end) lo = mid + 1;
    else return item.block;
  }
  return null;
}

export function countBlockCodepoints(block: Pick<ExtendedCatalogBlock, 'subranges'>): number {
  let sum = 0;
  for (let i = 0; i < block.subranges.length; i++) sum += block.subranges[i][1] - block.subranges[i][0] + 1;
  return sum;
}

export const CORE_CATALOG_COUNT = 40952; // 40,951 baseline + U+FA1F unblocked in EXTRA_HANZI_CHUNKS
export const MATERIALIZED_EXT_OVERLAP = 1895; // 1,894 Ext B–F + U+FA1F materialized in CATALOG
const TOTAL_EXT_SPAN = EXTENDED_CATALOG_BLOCKS.reduce((acc, b) => acc + countBlockCodepoints(b), 0);

export function countExtendedPool(materializedOverlap = MATERIALIZED_EXT_OVERLAP): number {
  return TOTAL_EXT_SPAN - materializedOverlap;
}

export const EXT_CATALOG_COUNT = countExtendedPool();
export const TOTAL_CATALOG_COUNT = CORE_CATALOG_COUNT + EXT_CATALOG_COUNT;

const toSliceSlug = (cp: number): string => ((cp & ~0xff) >>> 0).toString(16).padStart(5, '0');

export function extFontV2SliceSlug(cp: number): string | null {
  if (!Number.isInteger(cp) || cp < 0x1100) return null;
  if (COMPAT_SUPP_FONT_CODEPOINTS.has(cp)) return toSliceSlug(cp);
  const block = lookupExtendedRange(cp);
  return block?.needsV2Font ? toSliceSlug(cp) : null;
}

export function isLegacyV1ExtCodepoint(cp: number): boolean {
  if (COMPAT_SUPP_FONT_CODEPOINTS.has(cp)) return true;
  const block = lookupExtendedRange(cp);
  return Boolean(block && block.pool === 'ext_cjk' && block.id !== 'ext_j');
}

export function metaV1SliceSlug(cp: number): string | null {
  if (!Number.isInteger(cp) || cp < 0x1100) return null;
  const block = lookupExtendedRange(cp);
  return block?.hasMetaV1 ? toSliceSlug(cp) : null;
}

const CORE_MODERN_BMP_RANGES: ReadonlyArray<CodepointRange> = [
  [0x02c7, 0x02d9], [0x2014, 0x2026], [0x3001, 0x3002], [0x3005, 0x3006], [0x3008, 0x3011],
  [0x3041, 0x3093], [0x30a1, 0x30f6], [0x30fb, 0x30fc], [0x3105, 0x3129], [0x3131, 0x3163],
  [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xac00, 0xd7a3], [0xff01, 0xff5e],
];

export function isDrawableUnicode18(cp: number): boolean {
  if (!Number.isInteger(cp) || cp < 0 || cp === 0x18cff) return false;
  if (lookupExtendedRange(cp) !== null || COMPAT_SUPP_FONT_CODEPOINTS.has(cp)) return true;
  for (let i = 0; i < CORE_MODERN_BMP_RANGES.length; i++) {
    const [a, b] = CORE_MODERN_BMP_RANGES[i];
    if (cp >= a && cp <= b) return true;
  }
  return false;
}

export const HISTORICAL_SCRIPT_ORDER: ReadonlyArray<SpecificHistoricalScriptId> = [
  'seal', 'tangut', 'jurchen', 'khitan', 'nushu', 'hentaigana', 'old_hangul',
];

export interface HistoricalScriptIndex {
  readonly id: HistoricalScriptId;
  readonly subranges: ReadonlyArray<CodepointRange>;
  readonly prefixCounts: ReadonlyArray<number>;
  readonly total: number;
}

const HISTORICAL_INDEX_MAP: Record<HistoricalScriptId, HistoricalScriptIndex> = (() => {
  const byScript = new Map<SpecificHistoricalScriptId, CodepointRange[]>();
  for (const sid of HISTORICAL_SCRIPT_ORDER) byScript.set(sid, []);
  for (const block of EXTENDED_CATALOG_BLOCKS) {
    if (block.historicalScript) byScript.get(block.historicalScript)!.push(...block.subranges);
  }
  const build = (id: HistoricalScriptId, subranges: ReadonlyArray<CodepointRange>): HistoricalScriptIndex => {
    const prefixCounts: number[] = [];
    let total = 0;
    for (let i = 0; i < subranges.length; i++) {
      total += subranges[i][1] - subranges[i][0] + 1;
      prefixCounts.push(total);
    }
    return { id, subranges, prefixCounts, total };
  };
  const out = {} as Record<HistoricalScriptId, HistoricalScriptIndex>;
  const allRanges: CodepointRange[] = [];
  for (const sid of HISTORICAL_SCRIPT_ORDER) {
    const ranges = byScript.get(sid)!;
    out[sid] = build(sid, ranges);
    allRanges.push(...ranges);
  }
  out.all = build('all', allRanges);
  return out;
})();

export function getHistoricalScriptIndex(scriptId: HistoricalScriptId | string = 'all'): HistoricalScriptIndex {
  return HISTORICAL_INDEX_MAP[normalizeHistoricalScript(scriptId)];
}

export function getHistoricalCodepointAt(scriptId: HistoricalScriptId | string, index: number): number | null {
  const idx = getHistoricalScriptIndex(scriptId);
  if (index < 0 || index >= idx.total) return null;
  let lo = 0, hi = idx.prefixCounts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (idx.prefixCounts[mid] <= index) lo = mid + 1;
    else hi = mid;
  }
  return idx.subranges[lo][0] + (index - (lo > 0 ? idx.prefixCounts[lo - 1] : 0));
}

export function matchesHistoricalScript(cp: number, scriptId: HistoricalScriptId | string = 'all'): boolean {
  const block = lookupExtendedRange(cp);
  if (!block?.historicalScript) return false;
  const norm = normalizeHistoricalScript(scriptId);
  return norm === 'all' || block.historicalScript === norm;
}

const HISTORICAL_SCRIPT_TYPE_SET = new Set<string>([
  'seal', 'small_seal', 'oracle_bone',
  'tangut', 'jurchen', 'khitan', 'nushu', 'hentaigana', 'old_hangul',
]);

const INTRICATE_HISTORICAL_SCRIPT_SET = new Set<string>([
  'seal', 'small_seal', 'oracle_bone',
  'tangut', 'jurchen', 'khitan', 'nushu',
]);

export interface GlyphScriptHint {
  char?: string;
  scriptType?: string;
  tier?: number;
}

/** True for any historical script glyph (by scriptType, tier, or Unicode 18.0 codepoint range). */
export function isHistoricalGlyph(meta?: GlyphScriptHint | null): boolean {
  if (!meta) return false;
  const st = String(meta.scriptType || '').trim().toLowerCase();
  if (st && HISTORICAL_SCRIPT_TYPE_SET.has(st)) return true;
  if (meta.tier === 4) return true;
  const cp = meta.char ? meta.char.codePointAt(0) : undefined;
  if (cp !== undefined) {
    const block = lookupExtendedRange(cp);
    if (block?.historicalScript) return true;
  }
  return false;
}

/**
 * True for intricate ancient/historical scripts (Small Seal, Tangut, Jurchen, Khitan, Nüshu)
 * that need high-legibility trace guides and enlarged reference inspection while drawing.
 * Modern CJK / Kana / Hangul / Bopomofo always return false.
 */
export function isIntricateHistoricalGlyph(meta?: GlyphScriptHint | null): boolean {
  if (!meta) return false;
  const st = String(meta.scriptType || '').trim().toLowerCase();
  if (st && INTRICATE_HISTORICAL_SCRIPT_SET.has(st)) return true;
  if (meta.tier === 4) return true;
  const cp = meta.char ? meta.char.codePointAt(0) : undefined;
  if (cp !== undefined) {
    const block = lookupExtendedRange(cp);
    if (block?.pool === 'historical') return true;
  }
  return false;
}

/** Single source of truth for default trace-guide visibility on single-character drawing pads. */
export function defaultShowTraceGuide(meta?: GlyphScriptHint | null): boolean {
  return isIntricateHistoricalGlyph(meta);
}
