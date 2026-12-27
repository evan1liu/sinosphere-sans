import type { LangCode, Stroke } from '$lib/types';
import type { PersonalFontPrompt, PersonalFontReference, PersonalFontRegion } from './personalFontTypes';

/** The generated font + Letter Studio unlock only after every step is written. */
export const PERSONAL_FONT_STEPS = 12;
/** Full Unicode BMP Pan-Sinosphere export size (used until the manifest loads). */
export const PERSONAL_FONT_BMP_FALLBACK_COUNT = 39806;

export const PERSONAL_FONT_REGIONS: ReadonlyArray<{ id: PersonalFontRegion; flag: string; label: string }> = [
  { id: 'tw', flag: '🇹🇼', label: 'TW' },
  { id: 'cn', flag: '🇨🇳', label: 'CN' },
  { id: 'hk', flag: '🇭🇰', label: 'HK' },
  { id: 'jp', flag: '🇯🇵', label: 'JP' },
  { id: 'kr', flag: '🇰🇷', label: 'KR' },
];

type PoolScript = 'hanzi' | 'hangul' | 'kana' | 'bopomofo';

/**
 * Candidate pools for the randomized 12-step session.
 *
 * Every character below was verified to exist in `skel_core_v4.bin` (6800 canonical skeletons), so
 * `encodeWriterStyle` always gets 12 / 12 exact canonical skeleton matches. Pools are filtered to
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
  tw: { hanzi: chars(HANZI_TRADITIONAL), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  hk: { hanzi: chars(HANZI_TRADITIONAL), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  cn: { hanzi: chars(HANZI_SIMPLIFIED), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  jp: { hanzi: chars(KANJI_SHINJITAI), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
  kr: { hanzi: chars(HANJA), hangul: chars(HANGUL), kana: chars(KANA), bopomofo: chars(BOPOMOFO) },
};

/** Per-region script mix (always sums to PERSONAL_FONT_STEPS) so every script family teaches the model. */
export const PERSONAL_FONT_SESSION_MIX: Record<PersonalFontRegion, Record<PoolScript, number>> = {
  tw: { hanzi: 8, hangul: 2, kana: 1, bopomofo: 1 },
  hk: { hanzi: 8, hangul: 2, kana: 1, bopomofo: 1 },
  cn: { hanzi: 8, hangul: 2, kana: 1, bopomofo: 1 },
  jp: { hanzi: 7, hangul: 1, kana: 3, bopomofo: 1 },
  kr: { hanzi: 5, hangul: 5, kana: 1, bopomofo: 1 },
};

/** The generated font + Letter Studio unlock ONLY once every prompt character is written. */
export function isPersonalFontUnlocked(sampleCount: number): boolean {
  return sampleCount >= PERSONAL_FONT_STEPS;
}

/**
 * Balanced column count for the character selector so rows stay even and tiles stay tappable at any
 * session size: 12 -> 6 x 2, 20 -> 7/7/6, 24 -> 8 x 3, 30 -> 8/8/8/6.
 */
export function personalFontSelectorColumns(count: number): number {
  const n = Math.max(1, Math.floor(count) || 1);
  const maxCols = n <= 12 ? 6 : 8;
  const rows = Math.ceil(n / maxCols);
  return Math.ceil(n / rows);
}

/** An autosaved session sample plus its capture timing and a monotonic revision for contribution dedupe. */
export interface PersonalFontSample<C = unknown> extends PersonalFontReference {
  region: PersonalFontRegion;
  rev: number;
  capture: C | null;
}

export type PersonalFontSampleMap<C = unknown> = Readonly<Record<string, PersonalFontSample<C>>>;

let sampleRevSeq = 0;

/**
 * Autosave the current drawing for a prompt (after every finished stroke, undo, or clear). Returns a new
 * map; clearing to 0 strokes deletes the entry so the written count stays exact. Revisions are globally
 * monotonic, so clear-then-redraw is always seen as a change.
 */
export function autosavePersonalFontSample<C>(
  samplesByGlyphId: PersonalFontSampleMap<C>,
  prompt: Pick<PersonalFontPrompt, 'char' | 'glyphId'>,
  strokes: Stroke[],
  region: PersonalFontRegion,
  capture: C | null = null
): PersonalFontSampleMap<C> {
  const next: Record<string, PersonalFontSample<C>> = { ...samplesByGlyphId };
  if (strokes.length === 0) delete next[prompt.glyphId];
  else next[prompt.glyphId] = { char: prompt.char, glyphId: prompt.glyphId, strokes, region, rev: ++sampleRevSeq, capture };
  return next;
}

/** Samples in prompt order as plain references (no capture payload) for the style encoder and Letter Studio. */
export function orderedPersonalFontSamples(
  prompts: ReadonlyArray<PersonalFontPrompt>,
  samplesByGlyphId: PersonalFontSampleMap
): PersonalFontReference[] {
  const out: PersonalFontReference[] = [];
  for (const p of prompts) {
    const s = samplesByGlyphId[p.glyphId];
    if (s) out.push({ char: s.char, glyphId: s.glyphId, strokes: s.strokes, region: s.region });
  }
  return out;
}

/**
 * Samples that changed since they were last contributed (all, or only `glyphIds`), marked as contributed
 * in `contributedRev` — switching back and forth without editing never yields the same drawing twice.
 */
export function takePendingPersonalFontContributions<C>(
  samplesByGlyphId: PersonalFontSampleMap<C>,
  contributedRev: Map<string, number>,
  glyphIds: Iterable<string> = Object.keys(samplesByGlyphId)
): PersonalFontSample<C>[] {
  const out: PersonalFontSample<C>[] = [];
  for (const id of glyphIds) {
    const s = samplesByGlyphId[id];
    if (!s || contributedRev.get(id) === s.rev) continue;
    contributedRev.set(id, s.rev);
    out.push(s);
  }
  return out;
}

/** Default regional standard from the UI language. */
export function resolveDefaultPersonalFontRegion(lang?: LangCode | string | null): PersonalFontRegion {
  if (lang === 'zh-CN') return 'cn';
  if (lang === 'ja') return 'jp';
  if (lang === 'ko') return 'kr';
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

/** Pick a fresh randomized PERSONAL_FONT_STEPS-character session for the regional standard. */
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
