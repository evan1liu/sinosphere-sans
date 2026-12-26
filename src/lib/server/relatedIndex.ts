/**
 * Precomputed multilingual semantic neighbor index (Qwen3-Embedding-0.6B, 1024-dim)
 * for all 9,530 Tier-1 Hanzi / Kanji / Hanja, plus structural/phonetic resolvers
 * for Kana, Hangul (Syllables & Jamo), Bopomofo, and East Asian Punctuation.
 */
import type { GlyphMeta } from '$lib/types';
import { CATALOG_BY_CHAR } from './catalog';
import rawRelatedData from './data/relatedHanziData.json';

interface RelatedHanziPayload { k: number; keys: string; hi: string; lo: string; }
const DATA = rawRelatedData as RelatedHanziPayload;
const RADIX_LO = 93;

let hanziIndex: {
  k: number; keys: string[]; posByChar: Map<string, number>;
  hi: string; lo: string; invLo: Int16Array; invHi: Int16Array;
} | null = null;

function getHanziIndex() {
  if (hanziIndex) return hanziIndex;
  const invLo = new Int16Array(128).fill(-1);
  const invHi = new Int16Array(256).fill(-1);
  let loIdx = 0;
  for (let c = 32; c < 127; c++) {
    if (c === 34 || c === 92) continue;
    invLo[c] = loIdx;
    invHi[c] = loIdx++;
  }
  for (let c = 0xa1; c < 0xb0; c++) invHi[c] = loIdx++;
  const keys = Array.from(DATA.keys);
  const posByChar = new Map<string, number>();
  for (let i = 0; i < keys.length; i++) posByChar.set(keys[i], i);
  hanziIndex = { k: DATA.k, keys, posByChar, hi: DATA.hi, lo: DATA.lo, invLo, invHi };
  return hanziIndex;
}

/** Returns the precomputed top-K (16) semantic neighbor characters for a Tier-1 Hanzi, or null. */
export function getEmbeddedHanziNeighbors(ch: string): string[] | null {
  const idx = getHanziIndex();
  const pos = idx.posByChar.get(ch);
  if (pos === undefined) return null;
  const { k, keys, hi, lo, invHi, invLo } = idx;
  const base = pos * k;
  const out: string[] = [];
  for (let s = 0; s < k; s++) {
    const off = base + s;
    const h = invHi[hi.charCodeAt(off)], l = invLo[lo.charCodeAt(off)];
    if (h >= 0 && l >= 0 && keys[h * RADIX_LO + l]) out.push(keys[h * RADIX_LO + l]);
  }
  return out;
}

export const getEmbeddedHanziCount = (): number => getHanziIndex().keys.length;

function makeCollector(selfChar: string, maxCount: number) {
  const out: string[] = [];
  const seen = new Set<string>([selfChar]);
  const push = (ch: string): void => {
    if (!ch || seen.has(ch) || out.length >= maxCount || !CATALOG_BY_CHAR[ch]) return;
    seen.add(ch);
    out.push(ch);
  };
  return { out, seen, push };
}

// --- Kana (Hiragana & Katakana): counterpart + Gojūon row/column + voiced/small ---
const HIRA_BASE = ['あいうえお','かきくけこ','さしすせそ','たちつてと','なにぬねの','はひふへほ','まみむめも','や ゆ よ','らりるれろ','わゐ ゑを'];
const HIRA_VOICED = ['がぎぐげご','ざじずぜぞ','だぢづでど','ばびぶべぼ','ぱぴぷぺぽ'];
const HIRA_SMALL_PAIRS = 'ぁあぃいぅうぇえぉおゃやゅゆょよっつゎわ';
const toKata = (h: string): string => { const cp = h.codePointAt(0) ?? 0; return cp >= 0x3041 && cp <= 0x3096 ? String.fromCodePoint(cp + 0x60) : h; };
const toHira = (k: string): string => k === 'ヴ' ? 'う' : k === 'ヵ' ? 'か' : k === 'ヶ' ? 'け' : ((k.codePointAt(0) ?? 0) >= 0x30a1 && (k.codePointAt(0) ?? 0) <= 0x30f6 ? String.fromCodePoint(k.codePointAt(0)! - 0x60) : k);

export function getKanaRelatedChars(meta: GlyphMeta, maxCount: number): string[] {
  const isKata = meta.scriptType === 'katakana', ch = meta.char;
  const { out, push } = makeCollector(ch, maxCount);
  const proj = (h: string) => (isKata ? toKata(h) : h);

  if (ch === 'ヴ') { push('う'); push('ウ'); }
  else if (ch === 'ヵ' || ch === 'ヶ') { push(ch === 'ヵ' ? 'か' : 'け'); push(ch === 'ヵ' ? 'カ' : 'ケ'); push(ch === 'ヵ' ? 'ヶ' : 'ヵ'); }
  else push(isKata ? toHira(ch) : toKata(ch));

  const h = isKata ? toHira(ch) : ch;
  if (h === 'ん') { for (const c of 'わをなにぬねのあいうえお') push(proj(c)); return out; }

  const smallIdx = HIRA_SMALL_PAIRS.indexOf(h);
  if (smallIdx >= 0 && smallIdx % 2 === 0) {
    const base = HIRA_SMALL_PAIRS[smallIdx + 1];
    push(proj(base));
    for (const c of (smallIdx < 10 ? 'ぁぃぅぇぉゃゅょっゎ' : 'ゃゅょっゎぁぃぅぇぉ')) push(proj(c));
    const row = HIRA_BASE.find((r) => r.includes(base));
    if (row) for (const c of row) if (c !== ' ') push(proj(c));
    return out;
  }

  const vRowIdx = HIRA_VOICED.findIndex((r) => r.includes(h));
  if (vRowIdx >= 0) {
    const col = HIRA_VOICED[vRowIdx].indexOf(h);
    push(proj(h.normalize('NFD')[0]));
    if (vRowIdx === 3) push(proj(HIRA_VOICED[4][col]));
    if (vRowIdx === 4) push(proj(HIRA_VOICED[3][col]));
    for (const c of HIRA_VOICED[vRowIdx]) push(proj(c));
    for (const r of HIRA_VOICED) push(proj(r[col]));
    for (const r of HIRA_BASE) if (r[col] !== ' ') push(proj(r[col]));
    return out;
  }

  const bRowIdx = HIRA_BASE.findIndex((r) => r.includes(h));
  if (bRowIdx >= 0) {
    const col = HIRA_BASE[bRowIdx].indexOf(h);
    for (const c of HIRA_BASE[bRowIdx]) if (c !== ' ') push(proj(c));
    for (const r of HIRA_VOICED) if (r[col].normalize('NFD')[0] === h) push(proj(r[col]));
    for (let i = 0; i < HIRA_SMALL_PAIRS.length; i += 2) if (HIRA_SMALL_PAIRS[i + 1] === h) push(proj(HIRA_SMALL_PAIRS[i]));
    if (isKata && h === 'う') push('ヴ');
    for (const r of HIRA_BASE) if (r[col] !== ' ') push(proj(r[col]));
  }
  return out;
}

// --- Hangul Syllables (U+AC00..U+D7A3) & Compatibility Jamo ---
const LEAD = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const VOWEL = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ';
const TAIL = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ';
const JAMO_FAMILIES = ['ㄱㄲㅋ','ㄷㄸㅌㄴㄹ','ㅂㅃㅍㅁ','ㅅㅆㅈㅉㅊ','ㅇㅎ','ㅏㅑㅐㅒ','ㅓㅕㅔㅖ','ㅗㅛㅘㅙㅚ','ㅜㅠㅝㅞㅟ','ㅡㅣㅢ'];
const JAMO_CLUSTERS = 'ㄳㄱㅅ ㄵㄴㅈ ㄶㄴㅎ ㄺㄹㄱ ㄻㄹㅁ ㄼㄹㅂ ㄽㄹㅅ ㄾㄹㅌ ㄿㄹㅍ ㅀㄹㅎ ㅄㅂㅅ'.split(' ');
const composeHangul = (l: number, v: number, t: number): string => String.fromCharCode(0xac00 + (l * 21 + v) * 28 + t);

function rankSyllables(cands: string[], counts: Record<string, number>, seen: Set<string>): string[] {
  const list: Array<{ ch: string; drawn: number; prio: number }> = [];
  for (const ch of cands) {
    if (seen.has(ch)) continue;
    const m = CATALOG_BY_CHAR[ch];
    if (m && (m.tier ?? 1) === 1) list.push({ ch, drawn: (counts[m.id] || 0) > 0 ? 1 : 0, prio: m.priority ?? 999999 });
  }
  list.sort((a, b) => b.drawn - a.drawn || a.prio - b.prio);
  return list.map((x) => x.ch);
}

export function getHangulSyllableRelatedChars(meta: GlyphMeta, counts: Record<string, number>, maxCount: number): string[] {
  const cp = meta.char.codePointAt(0) ?? 0;
  if (cp < 0xac00 || cp > 0xd7a3) return [];
  const idx = cp - 0xac00, L = Math.floor(idx / 588), V = Math.floor((idx % 588) / 28), T = idx % 28;
  const { out, seen, push } = makeCollector(meta.char, maxCount);
  const jamoParts = T > 0 ? [LEAD[L], VOWEL[V], TAIL[T]] : [LEAD[L], VOWEL[V]];
  const sylCap = Math.max(0, maxCount - jamoParts.length);

  if (T > 0 && out.length < sylCap) { const open = composeHangul(L, V, 0); if (CATALOG_BY_CHAR[open]?.tier === 1) push(open); }
  const sameLV: string[] = [], sameVT: string[] = [], sameLT: string[] = [];
  for (let t = 0; t < 28; t++) if (t !== T) sameLV.push(composeHangul(L, V, t));
  for (let l = 0; l < 19; l++) if (l !== L) sameVT.push(composeHangul(l, V, T));
  for (let v = 0; v < 21; v++) if (v !== V) sameLT.push(composeHangul(L, v, T));

  for (const ch of rankSyllables(sameLV, counts, seen).slice(0, T > 0 ? 3 : 4)) if (out.length < sylCap) push(ch);
  for (const ch of rankSyllables(sameVT, counts, seen).slice(0, 3)) if (out.length < sylCap) push(ch);
  for (const ch of rankSyllables(sameLT, counts, seen)) if (out.length < sylCap) push(ch);
  if (out.length < sylCap) {
    const sameLOpen = Array.from({ length: 21 }, (_, v) => composeHangul(L, v, 0));
    for (const ch of rankSyllables(sameLOpen, counts, seen)) if (out.length < sylCap) push(ch);
  }
  for (const j of jamoParts) push(j);
  return out;
}

export function getHangulJamoRelatedChars(meta: GlyphMeta, counts: Record<string, number>, maxCount: number): string[] {
  const ch = meta.char, { out, seen, push } = makeCollector(ch, maxCount);
  const cluster = JAMO_CLUSTERS.find((c) => c[0] === ch);
  if (cluster) {
    push(cluster[1]); push(cluster[2]);
    for (const c of JAMO_CLUSTERS) if (c[1] === cluster[1] || c[2] === cluster[2]) push(c[0]);
    for (const c of JAMO_CLUSTERS) push(c[0]);
    return out;
  }
  for (const fam of JAMO_FAMILIES) if (fam.includes(ch)) for (const c of fam) push(c);
  for (const c of JAMO_CLUSTERS) if (c[1] === ch || c[2] === ch) push(c[0]);

  const lIdx = LEAD.indexOf(ch), vIdx = VOWEL.indexOf(ch);
  const syls: string[] = [];
  if (lIdx >= 0) for (const v of [0, 4, 8, 13, 18, 20]) for (const t of [0, 4, 8, 16, 21]) syls.push(composeHangul(lIdx, v, t));
  else if (vIdx >= 0) for (const l of [0, 2, 5, 6, 7, 9, 11, 12, 18]) { syls.push(composeHangul(l, vIdx, 0)); syls.push(composeHangul(l, vIdx, 4)); }
  for (const s of rankSyllables(syls, counts, seen).slice(0, 4)) push(s);
  for (const c of (vIdx >= 0 ? 'ㅏㅑㅓㅕㅗㅛㅜㅠㅡㅣㅐㅔ' : 'ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ')) push(c);
  return out;
}

// --- Bopomofo & East Asian Punctuation ---
const BOPO_GROUPS = ['ㄅㄆㄇㄈ','ㄉㄊㄋㄌ','ㄍㄎㄏ','ㄐㄑㄒ','ㄓㄔㄕㄖ','ㄗㄘㄙ','ㄧㄨㄩ','ㄚㄛㄜㄝ','ㄞㄟㄠㄡ','ㄢㄣㄤㄥㄦ','ˊˇˋ˙'];
export function getBopomofoRelatedChars(meta: GlyphMeta, maxCount: number): string[] {
  const { out, push } = makeCollector(meta.char, maxCount);
  const gIdx = BOPO_GROUPS.findIndex((g) => g.includes(meta.char));
  if (gIdx >= 0) {
    for (const c of BOPO_GROUPS[gIdx]) push(c);
    for (let d = 1; d < BOPO_GROUPS.length && out.length < maxCount; d++) {
      if (gIdx + d < BOPO_GROUPS.length) for (const c of BOPO_GROUPS[gIdx + d]) push(c);
      if (gIdx - d >= 0) for (const c of BOPO_GROUPS[gIdx - d]) push(c);
    }
  }
  return out;
}

const PUNCT_PAIRS = '「」『』《》（）〈〉【】“”‘’';
const PUNCT_GROUPS = ['「」『』《》（）〈〉【】“”‘’', '。、，：；！？…—～', 'ー々・〆'];
export function getPunctuationRelatedChars(meta: GlyphMeta, maxCount: number): string[] {
  const ch = meta.char, { out, push } = makeCollector(ch, maxCount);
  const pIdx = PUNCT_PAIRS.indexOf(ch);
  if (pIdx >= 0) push(PUNCT_PAIRS[pIdx ^ 1]);
  const grp = PUNCT_GROUPS.find((g) => g.includes(ch));
  if (grp) for (const c of grp) push(c);
  for (const g of PUNCT_GROUPS) for (const c of g) push(c);
  return out;
}
