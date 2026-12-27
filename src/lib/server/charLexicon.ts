import type { GlyphMeta, LangCode, RegionalReading } from '$lib/types';
import type { ExecutionCtx as ExecutionContext, R2Bucket } from '$lib/server/api/d1Types';
import { metaV1SliceSlug } from '$lib/domain/catalogRanges';
import { edgeKey, getEdgeCache } from './api/routerCache';
import { lookupGlyphByChar, SCRIPT_LABELS } from './catalog';
import { getRegionalReadings } from './regionalReadings';
import rawLexiconData from './data/charLexiconData.json';
import rawEverydayPhrases from './data/everydayPhrasesData.json';

export type LexiconRegionId = 'cn' | 'tw' | 'hk' | 'jp' | 'kr';

export interface CharLexiconPhrase {
  text: string;
  reading: string;
  gloss: string;
}

export interface CharLexiconSentence {
  text: string;
  reading: string;
  gloss: string;
}

export interface CharLexiconRegionEntry {
  meaning: string;
  phrases: CharLexiconPhrase[];
  sentence?: CharLexiconSentence;
}

export interface CharLexiconVariantLink {
  char: string;
  relation: 'modern' | 'simplified' | 'traditional' | 'variant' | 'kana';
  note?: string;
}

export interface CompactCharLexiconEntry {
  def: Partial<Record<LangCode, string>> & { en: string };
  regions: Partial<Record<LexiconRegionId, CharLexiconRegionEntry>>;
  links?: CharLexiconVariantLink[];
}

export interface CharLexiconEntry {
  def: Record<LangCode, string>;
  regions: Partial<Record<LexiconRegionId, CharLexiconRegionEntry>>;
  links?: CharLexiconVariantLink[];
}

type RawPhraseTuple = [text: string, freq: number, gloss: string];
type RawPhrasesByRegion = Record<LexiconRegionId, RawPhraseTuple[]>;

const LEXICON_DATA = rawLexiconData as Record<string, CharLexiconEntry>;
const LEXICON_COUNT = Object.keys(LEXICON_DATA).length;
const EVERYDAY_PHRASES = rawEverydayPhrases as RawPhrasesByRegion;
const ALL_REGIONS: ReadonlyArray<LexiconRegionId> = ['tw', 'hk', 'cn', 'jp', 'kr'];

const HISTORICAL_SCRIPTS = new Set([
  'seal',
  'tangut',
  'jurchen',
  'khitan',
  'nushu',
]);

const REGION_FLAGS: ReadonlyArray<readonly [string, LexiconRegionId]> = [
  ['🇹🇼', 'tw'],
  ['🇭🇰', 'hk'],
  ['🇨🇳', 'cn'],
  ['🇯🇵', 'jp'],
  ['🇰🇷', 'kr'],
];

const HANGUL_CHO = [
  'ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ',
  'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
] as const;

const HANGUL_JUNG = [
  'ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ',
  'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ',
] as const;

const HANGUL_JONG = [
  '', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ',
  'ㄿ', 'ㅀ', 'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ',
] as const;

const CHO_ROM = [
  'g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp',
  's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h',
] as const;

const JUNG_ROM = [
  'a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae',
  'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i',
] as const;

const JONG_ROM = [
  '', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l',
  'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't',
] as const;

const MAX_FALLBACK_PHRASES = 6;
const MAX_INDEX_LIST_PER_CHAR = 80;
const MAX_INDEX_LIST_PER_JAMO = 120;

interface PhraseIndex {
  byRegionChar: Record<LexiconRegionId, Map<string, number[]>>;
  krByJamo: Map<string, number[]>;
}

let phraseIndexCache: PhraseIndex | null = null;

function isHangulSyllableCode(cp: number): boolean {
  return cp >= 0xac00 && cp <= 0xd7a3;
}

function isHangulCompatJamoCode(cp: number): boolean {
  return cp >= 0x3131 && cp <= 0x3163;
}

function isSinosphereIndexableChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x323af) ||
    (cp >= 0x3041 && cp <= 0x309f) ||
    (cp >= 0x30a1 && cp <= 0x30ff) ||
    (cp >= 0x3105 && cp <= 0x312f) ||
    (cp >= 0x3131 && cp <= 0x3163) ||
    (cp >= 0xac00 && cp <= 0xd7a3)
  );
}

function decomposeHangulSyllable(ch: string): {
  cho: string;
  jung: string;
  jong: string;
  roman: string;
} | null {
  const cp = ch.codePointAt(0);
  if (cp === undefined || !isHangulSyllableCode(cp)) return null;
  const off = cp - 0xac00;
  const l = Math.floor(off / 588);
  const v = Math.floor((off % 588) / 28);
  const t = off % 28;
  return {
    cho: HANGUL_CHO[l],
    jung: HANGUL_JUNG[v],
    jong: HANGUL_JONG[t],
    roman: CHO_ROM[l] + JUNG_ROM[v] + JONG_ROM[t],
  };
}

function pushBounded(map: Map<string, number[]>, key: string, idx: number, cap: number): void {
  let list = map.get(key);
  if (!list) {
    list = [idx];
    map.set(key, list);
    return;
  }
  if (list[list.length - 1] === idx || list.length >= cap) return;
  list.push(idx);
}

function getPhraseIndex(): PhraseIndex {
  if (phraseIndexCache) return phraseIndexCache;

  const byRegionChar: Record<LexiconRegionId, Map<string, number[]>> = {
    cn: new Map(),
    tw: new Map(),
    hk: new Map(),
    jp: new Map(),
    kr: new Map(),
  };
  const krByJamo = new Map<string, number[]>();

  for (const region of ALL_REGIONS) {
    const tuples = EVERYDAY_PHRASES[region];
    if (!Array.isArray(tuples)) continue;
    const map = byRegionChar[region];
    for (let i = 0; i < tuples.length; i++) {
      const text = tuples[i]?.[0];
      if (!text) continue;
      const seenChars = new Set<string>();
      const seenJamo = region === 'kr' ? new Set<string>() : null;
      for (const ch of text) {
        if (!isSinosphereIndexableChar(ch)) continue;
        if (!seenChars.has(ch)) {
          seenChars.add(ch);
          pushBounded(map, ch, i, MAX_INDEX_LIST_PER_CHAR);
        }
        if (seenJamo) {
          const dec = decomposeHangulSyllable(ch);
          if (dec) {
            if (!seenJamo.has(dec.cho)) {
              seenJamo.add(dec.cho);
              pushBounded(krByJamo, dec.cho, i, MAX_INDEX_LIST_PER_JAMO);
            }
            if (!seenJamo.has(dec.jung)) {
              seenJamo.add(dec.jung);
              pushBounded(krByJamo, dec.jung, i, MAX_INDEX_LIST_PER_JAMO);
            }
            if (dec.jong && !seenJamo.has(dec.jong)) {
              seenJamo.add(dec.jong);
              pushBounded(krByJamo, dec.jong, i, MAX_INDEX_LIST_PER_JAMO);
            }
          }
        }
      }
    }
  }

  phraseIndexCache = { byRegionChar, krByJamo };
  return phraseIndexCache;
}

function matchPhrasesForRegion(
  char: string,
  region: LexiconRegionId,
  maxCount = MAX_FALLBACK_PHRASES
): CharLexiconPhrase[] {
  const index = getPhraseIndex();
  const cp = char.codePointAt(0) ?? 0;
  const tuples = EVERYDAY_PHRASES[region];
  if (!Array.isArray(tuples)) return [];

  const indices =
    region === 'kr' && isHangulCompatJamoCode(cp)
      ? index.krByJamo.get(char)
      : index.byRegionChar[region].get(char);
  if (!indices || indices.length === 0) return [];

  const candidates: Array<{ text: string; freq: number; gloss: string; score: number }> = [];
  const seen = new Set<string>();
  for (let i = 0; i < indices.length; i++) {
    const tuple = tuples[indices[i]];
    if (!tuple) continue;
    const text = String(tuple[0] || '').trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const freq = Number(tuple[1]) || 0;
    const gloss = String(tuple[2] || '').trim();
    const len = Array.from(text).length;
    // Prefer glossed, concise compound phrases (2–5 chars) while respecting frequency rank.
    const glossBonus = gloss ? 450 : 0;
    const lenBonus = len >= 2 && len <= 5 ? 200 : len === 1 ? -150 : Math.max(-100, 120 - (len - 5) * 40);
    candidates.push({ text, freq, gloss, score: freq + glossBonus + lenBonus });
  }

  candidates.sort((a, b) => b.score - a.score || b.freq - a.freq);

  const picked: CharLexiconPhrase[] = [];
  const hasMultiChar = candidates.some((c) => Array.from(c.text).length >= 2);
  for (const c of candidates) {
    if (hasMultiChar && c.text === char) continue;
    picked.push({ text: c.text, reading: '', gloss: c.gloss });
    if (picked.length >= maxCount) break;
  }
  return picked;
}

function buildRegionReadingMap(
  regionalReadings: ReadonlyArray<RegionalReading> | null | undefined
): Partial<Record<LexiconRegionId, string>> {
  const map: Partial<Record<LexiconRegionId, string>> = {};
  if (!regionalReadings) return map;
  for (const entry of regionalReadings) {
    const flags = entry.flags || '';
    const reading = (entry.reading || '').trim();
    if (!reading) continue;
    for (const [flag, region] of REGION_FLAGS) {
      if (flags.includes(flag) && !map[region]) {
        map[region] = reading;
      }
    }
  }
  return map;
}

function scriptLabel(scriptType: string, lang: LangCode): string {
  const entry = SCRIPT_LABELS[scriptType];
  if (entry) return entry[lang] || entry.en || scriptType;
  return SCRIPT_LABELS.cjk_symbol?.[lang] || 'Character';
}

function resolveFallbackRegions(
  char: string,
  meta: GlyphMeta,
  readingMap: Partial<Record<LexiconRegionId, string>>
): LexiconRegionId[] {
  const st = meta.scriptType || '';
  if (st === 'hangul_jamo' || st === 'hangul_syllable' || st === 'old_hangul') return ['kr'];
  if (st === 'hiragana' || st === 'katakana' || st === 'hentaigana') return ['jp'];
  if (st === 'bopomofo') return ['tw'];
  if (HISTORICAL_SCRIPTS.has(st)) return [];

  const isGenericUnicodeCjk = Boolean(meta.originNote?.startsWith('Unicode CJK'));
  if (isGenericUnicodeCjk) {
    const index = getPhraseIndex();
    return ALL_REGIONS.filter(
      (r) => Boolean(readingMap[r]) || Boolean(index.byRegionChar[r].get(char)?.length)
    );
  }

  const flags = meta.flags || '';
  const groups = new Set(meta.groups || []);
  const regions: LexiconRegionId[] = [];
  if (flags.includes('🇹🇼') || groups.has('tw') || groups.has('tw_hk')) regions.push('tw');
  if (flags.includes('🇭🇰') || groups.has('hk') || groups.has('tw_hk')) regions.push('hk');
  if (flags.includes('🇨🇳') || groups.has('cn')) regions.push('cn');
  if (flags.includes('🇯🇵') || groups.has('jp')) regions.push('jp');
  if (flags.includes('🇰🇷') || groups.has('kr')) regions.push('kr');
  return regions;
}

function buildHangulSyllableFallback(
  char: string,
  meta: GlyphMeta
): CharLexiconEntry | null {
  const dec = decomposeHangulSyllable(char);
  if (!dec) return null;

  const jamoParts = dec.jong ? `${dec.cho} + ${dec.jung} + ${dec.jong}` : `${dec.cho} + ${dec.jung}`;
  const rawMeaning = (meta.meaning || '').trim();
  const isGenericMeaning = !rawMeaning || /^Hangul syllable\b/i.test(rawMeaning);
  const glossSuffix = isGenericMeaning ? '' : ` — ${rawMeaning}`;
  const romanLabel = dec.roman;

  const def: Record<LangCode, string> = {
    en: isGenericMeaning
      ? `Hangul syllable "${romanLabel}" (${jamoParts})`
      : `Hangul syllable "${romanLabel}" (${jamoParts}): ${rawMeaning}`,
    'zh-TW': `韓文音節「${char}」（${romanLabel}，${jamoParts}）${glossSuffix}`,
    'zh-CN': `韩文音节「${char}」（${romanLabel}，${jamoParts}）${glossSuffix}`,
    ja: `ハングル音節「${char}」（${romanLabel}、${jamoParts}）${glossSuffix}`,
    ko: `한글 음절 '${char}' (${jamoParts})`,
  };

  const meaning = dec.jong
    ? `한글 음절 '${char}' (초성 ${dec.cho}, 중성 ${dec.jung}, 종성 ${dec.jong} — 로마자 ${romanLabel})`
    : `한글 음절 '${char}' (초성 ${dec.cho}, 중성 ${dec.jung} — 로마자 ${romanLabel})`;

  const phrases = matchPhrasesForRegion(char, 'kr', MAX_FALLBACK_PHRASES);
  return {
    def,
    regions: {
      kr: {
        meaning,
        phrases,
      },
    },
  };
}

function buildLocalizedDef(
  char: string,
  meta: GlyphMeta,
  readingMap: Partial<Record<LexiconRegionId, string>>
): Record<LangCode, string> {
  const meaning = (meta.meaning || '').trim();
  const baseReading = (meta.reading || readingMap.tw || readingMap.cn || readingMap.jp || readingMap.kr || readingMap.hk || '')
    .split('/')[0]
    .trim();
  const codeLabel = meta.id || `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
  const paren = baseReading ? `${baseReading}` : codeLabel;

  const build = (lang: LangCode): string => {
    const label = scriptLabel(meta.scriptType, lang);
    if (meaning) {
      if (lang === 'en') return meaning;
      return `${label}「${char}」（${paren}）— ${meaning}`;
    }
    if (lang === 'en') return `${label} "${char}" (${paren})`;
    return `${label}「${char}」（${paren}）`;
  };

  return {
    en: build('en'),
    'zh-TW': build('zh-TW'),
    'zh-CN': build('zh-CN'),
    ja: build('ja'),
    ko: build('ko'),
  };
}

function buildRegionMeaning(
  char: string,
  region: LexiconRegionId,
  meta: GlyphMeta,
  readingMap: Partial<Record<LexiconRegionId, string>>
): string {
  const regReading = readingMap[region] || '';
  const meaning = (meta.meaning || '').trim();
  if (regReading && meaning) return `(${regReading}) ${meaning}`;
  if (regReading) return regReading;
  if (meaning) return meaning;
  const labelLang: LangCode =
    region === 'tw' || region === 'hk'
      ? 'zh-TW'
      : region === 'cn'
        ? 'zh-CN'
        : region === 'jp'
          ? 'ja'
          : 'ko';
  return `${scriptLabel(meta.scriptType, labelLang)}「${char}」`;
}

function buildFallbackLexicon(
  char: string,
  meta: GlyphMeta,
  regionalReadings?: ReadonlyArray<RegionalReading> | null
): CharLexiconEntry | null {
  const cp = char.codePointAt(0);
  if (cp === undefined) return null;

  if (isHangulSyllableCode(cp)) {
    return buildHangulSyllableFallback(char, meta);
  }

  const resolvedReadings = regionalReadings ?? getRegionalReadings(meta);
  const readingMap = buildRegionReadingMap(resolvedReadings);
  const allowedRegions = resolveFallbackRegions(char, meta, readingMap);

  const regions: Partial<Record<LexiconRegionId, CharLexiconRegionEntry>> = {};
  for (const r of allowedRegions) {
    const phrases = matchPhrasesForRegion(char, r, MAX_FALLBACK_PHRASES);
    const meaning = buildRegionMeaning(char, r, meta, readingMap);
    if (meaning || phrases.length > 0) {
      regions[r] = {
        meaning,
        phrases,
      };
    }
  }

  const def = buildLocalizedDef(char, meta, readingMap);
  return { def, regions };
}

export function getCharLexicon(
  char: string,
  meta?: GlyphMeta | null,
  regionalReadings?: ReadonlyArray<RegionalReading> | null
): CharLexiconEntry | null {
  const key = String(char || '').trim();
  if (!key) return null;
  if (Object.prototype.hasOwnProperty.call(LEXICON_DATA, key)) {
    return LEXICON_DATA[key] ?? null;
  }
  if (Array.from(key).length !== 1) return null;

  const resolvedMeta = meta ?? lookupGlyphByChar(key) ?? null;
  if (!resolvedMeta) return null;

  return buildFallbackLexicon(key, resolvedMeta, regionalReadings);
}


const SHARD_CACHE_MAX = 64;
const shardCache = new Map<string, Record<string, CompactCharLexiconEntry> | null>();
const metaSliceCache = new Map<string, Record<string, UcdMetaEntry> | null>();
interface UcdMetaEntry { meaning?: string; reading?: string; sourceRef?: string; modernHanzi?: string; script?: string }

function rememberBounded<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > SHARD_CACHE_MAX) cache.delete(cache.keys().next().value!);
}

async function readJsonObject<T>(key: string, bucket: R2Bucket | null | undefined, ctx: ExecutionContext | null | undefined, edgePath: string, cache: Map<string, T | null>): Promise<T | null> {
  if (cache.has(key)) {
    const hit = cache.get(key)!;
    cache.delete(key); cache.set(key, hit);
    return hit;
  }
  const edge = getEdgeCache();
  const cacheKey = edge ? edgeKey(edgePath) : null;
  if (edge && cacheKey) {
    try {
      const hit = await edge.match(cacheKey);
      if (hit) {
        const parsed = await hit.json() as T;
        if (parsed && typeof parsed === 'object') { rememberBounded(cache, key, parsed); return parsed; }
      }
    } catch { /* continue to R2 */ }
  }
  if (!bucket) return null;
  try {
    const object = await bucket.get(key);
    if (!object) { rememberBounded(cache, key, null); return null; }
    const parsed = await object.json() as T;
    if (!parsed || typeof parsed !== 'object') { rememberBounded(cache, key, null); return null; }
    rememberBounded(cache, key, parsed);
    if (edge && cacheKey && ctx) {
      const response = new Response(JSON.stringify(parsed), { headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=604800' } });
      ctx.waitUntil(edge.put(cacheKey, response));
    }
    return parsed;
  } catch {
    rememberBounded(cache, key, null);
    return null;
  }
}

function normalizeCompactEntry(entry: CompactCharLexiconEntry): CharLexiconEntry {
  const en = entry.def?.en || '';
  return { def: { en, 'zh-TW': entry.def?.['zh-TW'] || en, 'zh-CN': entry.def?.['zh-CN'] || en, ja: entry.def?.ja || en, ko: entry.def?.ko || en }, regions: entry.regions || {}, ...(entry.links?.length ? { links: entry.links } : {}) };
}

function hasUsage(entry: CharLexiconEntry): boolean {
  return Object.values(entry.regions).some((region) => Boolean(region && (region.phrases.length || region.sentence)));
}

function cleanUcdText(value: string): string {
  return value.replace(/\s*\(U\+[0-9A-Fa-f]{4,6}\)/g, '').replace(/\bU\+[0-9A-Fa-f]{4,6}\b/g, '').replace(/\s{2,}/g, ' ').trim();
}

function isSingleCjkChar(value: string): boolean {
  return Array.from(value).length === 1 && /[\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{323af}]/u.test(value);
}

export async function getCharLexiconAsync(
  char: string,
  meta?: GlyphMeta | null,
  regionalReadings?: ReadonlyArray<RegionalReading> | null,
  bucket?: R2Bucket | null,
  ctx?: ExecutionContext | null
): Promise<CharLexiconEntry | null> {
  const key = String(char || '').trim();
  if (!key || Array.from(key).length !== 1) return null;
  const cp = key.codePointAt(0)!;
  const resolvedMeta = meta ?? lookupGlyphByChar(key) ?? null;
  if (!resolvedMeta) return null;
  const file = `${Math.floor(cp / 256).toString(16).padStart(4, '0')}.json`;
  const shard = await readJsonObject<Record<string, CompactCharLexiconEntry>>(`lexicon/v1/${file}`, bucket, ctx, `/__internal/lexicon/v1/${file}`, shardCache);
  const r2Entry = shard?.[key];
  const curated = Object.prototype.hasOwnProperty.call(LEXICON_DATA, key) ? LEXICON_DATA[key] : null;
  let result: CharLexiconEntry | null;
  if (curated) {
    result = { ...curated, regions: { ...curated.regions }, ...(curated.links ? { links: curated.links } : {}) };
    if (r2Entry) {
      for (const [region, value] of Object.entries(r2Entry.regions || {})) {
        if (!result.regions[region as LexiconRegionId]) result.regions[region as LexiconRegionId] = value;
      }
      if (r2Entry.links?.length) {
        const links = [...(result.links || [])];
        for (const link of r2Entry.links) {
          if (!links.some((existing) => existing.char === link.char && existing.relation === link.relation)) links.push(link);
        }
        if (links.length) result.links = links;
      }
    }
  } else if (r2Entry) result = normalizeCompactEntry(r2Entry);
  else result = buildFallbackLexicon(key, resolvedMeta, regionalReadings);

  const slug = metaV1SliceSlug(cp);
  const script = String(resolvedMeta.scriptType || '').toLowerCase();
  if (bucket && slug && (HISTORICAL_SCRIPTS.has(script) || !result || !hasUsage(result))) {
    const metaKey = `meta/v1/${slug}.json`;
    const metaSlice = await readJsonObject<Record<string, UcdMetaEntry>>(metaKey, bucket, ctx, `/api/meta/v1/${slug}.json`, metaSliceCache);
    const historical = metaSlice?.[resolvedMeta.id];
    if (historical && result) {
      const meaning = cleanUcdText(historical.meaning || '');
      const reading = cleanUcdText(historical.reading || '');
      const sourceRef = cleanUcdText(historical.sourceRef || '');
      if (meaning && meaning.length > (result.def.en || '').length * 0.35) {
        result = { ...result, def: { ...result.def, en: [meaning, reading && `Reading: ${reading}`, sourceRef && `Source: ${sourceRef}`].filter(Boolean).join(' · ') } };
      }
      const modernHanzi = cleanUcdText(historical.modernHanzi || '');
      if (isSingleCjkChar(modernHanzi) && !result.links?.some((link) => link.char === modernHanzi)) {
        result = { ...result, links: [...(result.links || []), { char: modernHanzi, relation: 'modern' }] };
      }
    }
  }
  return result;
}

export function getCharLexiconCount(): number {
  return LEXICON_COUNT;
}
