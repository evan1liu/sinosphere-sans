import type { LangCode, RegionId } from '$lib/types';
import type { PersonalFontPrompt, PersonalFontRegion } from './personalFontTypes';

/** Exact character count required to complete a personal handwriting session (hard cap). */
export const PERSONAL_FONT_STEPS = 30;
/** Hard cap on reference samples collected in a personal handwriting session (never exceeds 30). */
export const PERSONAL_FONT_MAX_SAMPLES = PERSONAL_FONT_STEPS;
/** Full Unicode BMP Pan-Sinosphere export size (used until the manifest loads). */
export const PERSONAL_FONT_BMP_FALLBACK_COUNT = 39806;

/** Canonical East Asian population order: CN, JP, KR, TW, HK (R548). */
export const PERSONAL_FONT_REGIONS: ReadonlyArray<{ id: PersonalFontRegion; flag: string; label: string }> = [
  { id: 'cn', flag: '🇨🇳', label: 'CN' },
  { id: 'jp', flag: '🇯🇵', label: 'JP' },
  { id: 'kr', flag: '🇰🇷', label: 'KR' },
  { id: 'tw', flag: '🇹🇼', label: 'TW' },
  { id: 'hk', flag: '🇭🇰', label: 'HK' },
];

const VALID_REGIONS = new Set<PersonalFontRegion>(['cn', 'jp', 'kr', 'tw', 'hk']);

type PoolScript = 'hanzi' | 'hangul' | 'kana' | 'bopomofo';

/**
 * Candidate pools for the balanced cross-script write -> compare -> live-adapt loop.
 *
 * Every character below was verified to exist in `skel_core_v4.bin` (6800 canonical skeletons), so
 * `encodeWriterStyle` always gets exact canonical skeleton matches. Pools are filtered to
 * comfortable-to-write glyphs: Han 4–16 strokes, kana / Bopomofo with 2+ strokes (1-stroke shapes
 * like く or ㄧ carry almost no style signal).
 */
const HANZI_TRADITIONAL =
  '愛風書海花月永水雲雨雪春夏秋冬東南西北學國語說話寫飛鳥魚馬龍門開時間家樂光明星夢心想興筆紙茶飯電車';
const HANZI_SIMPLIFIED =
  '爱风书海花月永水云雨雪春夏秋冬东南西北学国语说话听读写鸟鱼龙开时间家乐欢光明星梦心想谢愿兴笔纸茶饭电车';
const KANJI_SHINJITAI =
  '愛風書海花月永水雲雨雪春夏秋冬東南西北学国語話読飛鳥魚馬竜門開時間家楽光明星夢心想桜森空気道歩円駅茶飯電車犬猫';
const HANJA = '愛風書海花月永水雲雨雪春夏秋冬東南西北學國家門時間光明星心天地日生文';
const HANGUL = '한글사랑꽃봄별달물손눈길빛꿈말집강산숲밤웃음우리나무바람노래마행복';
const KANA = 'あいうえおかきけこさすせたちとなにぬねはふほまみむめもやゆよらりれわをアカサタナハマヤラワンキシストヒミメルロ';
const BOPOMOFO = 'ㄆㄇㄈㄉㄊㄌㄍㄎㄏㄐㄒㄓㄔㄕㄖㄗㄘㄙㄚㄛㄜㄝㄞㄠㄡㄢㄤㄦㄨㄩ';

const chars = (s: string): string[] => Array.from(new Set(Array.from(s)));

export const PERSONAL_FONT_POOLS: Record<PersonalFontRegion, Record<PoolScript, string[]>> = {
  cn: { hanzi: chars(HANZI_SIMPLIFIED), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  jp: { hanzi: chars(KANJI_SHINJITAI), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  kr: { hanzi: chars(HANJA), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  tw: { hanzi: chars(HANZI_TRADITIONAL), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  hk: { hanzi: chars(HANZI_TRADITIONAL), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
};

/** Per-region script mix (always sums to PERSONAL_FONT_STEPS) so every script family teaches the model. */
export const PERSONAL_FONT_SESSION_MIX: Record<PersonalFontRegion, Record<PoolScript, number>> = {
  cn: { hanzi: 20, hangul: 4, kana: 3, bopomofo: 3 },
  jp: { hanzi: 18, hangul: 3, kana: 7, bopomofo: 2 },
  kr: { hanzi: 12, hangul: 12, kana: 3, bopomofo: 3 },
  tw: { hanzi: 20, hangul: 4, kana: 3, bopomofo: 3 },
  hk: { hanzi: 20, hangul: 4, kana: 3, bopomofo: 3 },
};

/** Personal font preview and .ttf download become available as soon as at least 1 character has been learned. */
export function isPersonalFontUnlocked(sampleCount: number): boolean {
  return sampleCount >= 1;
}

/** True once the writer has finished all PERSONAL_FONT_MAX_SAMPLES (30) characters. */
export function isPersonalFontComplete(sampleCount: number): boolean {
  return sampleCount >= PERSONAL_FONT_MAX_SAMPLES;
}

/** True while another sample may still be recorded (strictly capped at 30). */
export function canAddPersonalFontSample(sampleCount: number): boolean {
  return sampleCount < PERSONAL_FONT_MAX_SAMPLES;
}

/** Default regional standard from the user's already-selected country (`origin`) or UI language (`lang`). */
export function resolveDefaultPersonalFontRegion(
  lang?: LangCode | string | null,
  origin?: RegionId | string | null
): PersonalFontRegion {
  if (origin && VALID_REGIONS.has(origin as PersonalFontRegion)) return origin as PersonalFontRegion;
  if (lang === 'zh-CN') return 'cn';
  if (lang === 'ja') return 'jp';
  if (lang === 'ko') return 'kr';
  if (lang === 'zh-HK') return 'hk';
  return 'tw';
}

export function charToGlyphId(ch: string): string {
  const cp = Array.from(String(ch || '').trim())[0]?.codePointAt(0) ?? 0;
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

function promptScript(script: PoolScript, ch: string): PersonalFontPrompt['script'] {
  if (script !== 'kana') return script;
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0x30a0 && cp <= 0x30ff ? 'katakana' : 'hiragana';
}

function sampleWithout<T>(pool: readonly T[], n: number, rng: () => number): T[] {
  const copy = pool.slice();
  const take = Math.min(n, copy.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rng() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, take);
}

/** Small deterministic PRNG (Mulberry32) so SSR and client hydration share the exact same randomized initial prompt order. */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pick a fresh randomized balanced PERSONAL_FONT_STEPS-character queue for the regional standard. */
export function pickPersonalFontSession(
  region: PersonalFontRegion,
  rng: () => number = Math.random
): PersonalFontPrompt[] {
  const pools = PERSONAL_FONT_POOLS[region] ?? PERSONAL_FONT_POOLS.tw;
  const mix = PERSONAL_FONT_SESSION_MIX[region] ?? PERSONAL_FONT_SESSION_MIX.tw;
  const picked: PersonalFontPrompt[] = [];
  for (const script of Object.keys(mix) as PoolScript[]) {
    for (const ch of sampleWithout(pools[script], mix[script], rng)) {
      picked.push({ char: ch, glyphId: charToGlyphId(ch), script: promptScript(script, ch) });
    }
  }
  return sampleWithout(picked, picked.length, rng);
}

/**
 * Pick an unseen verified character from `PERSONAL_FONT_POOLS[region]` for the live write-and-compare
 * loop, weighted by the region's natural script mix and cycling cleanly once the pool is exhausted.
 */
export function pickPersonalFontRefinePrompt(
  region: PersonalFontRegion,
  excludeGlyphIds: ReadonlySet<string> | Iterable<string> = [],
  rng: () => number = Math.random
): PersonalFontPrompt {
  const pools = PERSONAL_FONT_POOLS[region] ?? PERSONAL_FONT_POOLS.tw;
  const mix = PERSONAL_FONT_SESSION_MIX[region] ?? PERSONAL_FONT_SESSION_MIX.tw;
  const excluded = excludeGlyphIds instanceof Set ? excludeGlyphIds : new Set(excludeGlyphIds);
  const scripts = Object.keys(mix) as PoolScript[];

  const pickFromBuckets = (filterExcluded: boolean): PersonalFontPrompt | null => {
    const buckets: Array<{ script: PoolScript; weight: number; items: PersonalFontPrompt[] }> = [];
    let totalWeight = 0;
    for (const script of scripts) {
      const items: PersonalFontPrompt[] = [];
      for (const ch of pools[script]) {
        const glyphId = charToGlyphId(ch);
        if (filterExcluded && excluded.has(glyphId)) continue;
        items.push({ char: ch, glyphId, script: promptScript(script, ch) });
      }
      if (items.length > 0) {
        const weight = Math.max(1, mix[script] || 1);
        buckets.push({ script, weight, items });
        totalWeight += weight;
      }
    }
    if (buckets.length === 0) return null;
    let roll = rng() * totalWeight;
    let chosen = buckets[buckets.length - 1];
    for (const b of buckets) {
      roll -= b.weight;
      if (roll < 0) {
        chosen = b;
        break;
      }
    }
    const idx = Math.min(chosen.items.length - 1, Math.floor(rng() * chosen.items.length));
    return chosen.items[idx];
  };

  return pickFromBuckets(true) ?? pickFromBuckets(false)!;
}

/** Han, kana, Hangul, Bopomofo (+ tone marks) and CJK punctuation inside the BMP — no Latin letters or digits. */
export function isPanSinosphereChar(ch: string): boolean {
  const list = Array.from(String(ch || ''));
  if (list.length !== 1) return false;
  const cp = list[0].codePointAt(0) ?? 0;
  if (cp === 0x02c7 || cp === 0x02ca || cp === 0x02cb || cp === 0x02d9) return true;
  if (cp < 0x2e80 || cp > 0xffff) return false;
  if ((cp >= 0xff10 && cp <= 0xff19) || (cp >= 0xff21 && cp <= 0xff3a) || (cp >= 0xff41 && cp <= 0xff5a)) return false;
  return true;
}

/** Unique Pan-Sinosphere characters in `text` that are not in `known` yet (in first-seen order). */
export function collectUncachedChars(text: string, known: ReadonlySet<string> | Record<string, unknown>): string[] {
  const has = known instanceof Set ? (ch: string) => known.has(ch) : (ch: string) => ch in (known as Record<string, unknown>);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const ch of Array.from(String(text || ''))) {
    if (seen.has(ch) || !isPanSinosphereChar(ch) || has(ch)) continue;
    seen.add(ch);
    out.push(ch);
  }
  return out;
}

/** ASCII-safe OpenType family name used when the writer's name has no ASCII characters. */
export const FALLBACK_FAMILY_NAME = 'Handwriting';

/** OpenType names must stay ASCII-safe; the download filename keeps the writer's own (e.g. CJK) name. */
export function resolveFontNaming(rawName: string): { familyName: string; filename: string } {
  const raw = String(rawName || '').replace(/\s+/g, ' ').trim();
  const ascii = raw.replace(/[^\x20-\x7E]/g, '').replace(/\s+/g, ' ').trim();
  const familyName = ascii || FALLBACK_FAMILY_NAME;
  const fileBase = raw.replace(/[\\/:*?"<>|\x00-\x1F\x7F]+/g, '').replace(/^\.+/, '').trim() || FALLBACK_FAMILY_NAME;
  return { familyName, filename: `${fileBase}.ttf` };
}
