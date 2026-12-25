import type { GlyphMeta } from '$lib/types';
import { NON_DECOMPOSING_COMPAT_SET } from '$lib/domain/catalogRanges';
import {
  EXTRA_HANZI_CHUNKS, EXTRA_READING_VOCAB, EXTRA_TOP_READINGS,
  KS_X_1001_HANGUL_BITSET_B64, TOP_HANGUL_SYLLABLES,
} from './catalogExtra';

const B64_MASK = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_MASK_INV: Record<string, number> = Object.fromEntries([...B64_MASK].map((c, i) => [c, i]));
const READ_ALPH = '!#$%&()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~';
const READ_ALPH_INV: Record<string, number> = Object.fromEntries([...READ_ALPH].map((c, i) => [c, i]));
const READING_VOCAB_LIST = EXTRA_READING_VOCAB ? EXTRA_READING_VOCAB.split(',') : [];

const ORIGIN_NOTE_BY_SCRIPT: Record<string, string> = {
  hanzi_shared: 'Shared East Asian Hanzi / Kanji / Hanja',
  hanzi_trad: 'Traditional Hanzi (Taiwan / Hong Kong / Korea / Japan)',
  hanzi_simp: 'Simplified Hanzi (Mainland China)',
  kanji_jp: 'Japanese Kanji / Shinjitai',
};

const FLAGS_BY_MASK = new Array<string>(32);
const GROUPS_BY_MASK = new Array<string[]>(32);
const SCRIPT_BY_MASK = new Array<string>(32);
const ORIGIN_BY_MASK = new Array<string>(32);

for (let m = 1; m < 32; m++) {
  let fl = '';
  const grps: string[] = [];
  if (m & 1) { fl += '🇨🇳'; grps.push('cn'); }
  if (m & 2) { fl += '🇯🇵'; grps.push('jp'); }
  if (m & 4) { fl += '🇰🇷'; grps.push('kr'); }
  if (m & 8) { fl += '🇹🇼'; grps.push('tw'); }
  if (m & 16) { fl += '🇭🇰'; grps.push('hk'); }
  let sc = 'hanzi_shared';
  if (m === 1) sc = 'hanzi_simp';
  else if (m === 2) sc = 'kanji_jp';
  else if ((m & 1) && (m & 24)) sc = 'hanzi_shared';
  else if (m & 24) sc = 'hanzi_trad';
  else if (m & 1) sc = 'hanzi_simp';
  FLAGS_BY_MASK[m] = fl;
  GROUPS_BY_MASK[m] = grps;
  SCRIPT_BY_MASK[m] = sc;
  ORIGIN_BY_MASK[m] = ORIGIN_NOTE_BY_SCRIPT[sc];
}

export function decodeHanziExtras(existingChars: Set<string>, startPriority: number): {
  tier1: GlyphMeta[]; tier2: GlyphMeta[]; nextPriority: number;
} {
  const tier1: GlyphMeta[] = [], tier2: GlyphMeta[] = [];
  let p1 = startPriority, seqIdx = 0;
  const topReadLen = EXTRA_TOP_READINGS.length;

  for (const chunk of EXTRA_HANZI_CHUNKS) {
    if (!chunk) continue;
    for (let i = 0; i < chunk.length; ) {
      const cp = chunk.codePointAt(i)!;
      const char = String.fromCodePoint(cp);
      i += cp > 0xffff ? 2 : 1;
      const maskChar = chunk[i++];
      const rawIdx = seqIdx++;
      if (!char || existingChars.has(char)) continue;
      if (cp >= 0xf900 && cp <= 0xfaff && !NON_DECOMPOSING_COMPAT_SET.has(cp)) continue;
      const rawMask = B64_MASK_INV[maskChar];
      if (rawMask === undefined) continue;
      const flagMask = rawMask & 31;
      if (flagMask === 0) continue;
      const tier = rawMask & 32 ? 2 : 1;
      existingChars.add(char);

      let reading = '';
      if (rawIdx * 2 + 1 < topReadLen) {
        const hi = READ_ALPH_INV[EXTRA_TOP_READINGS[rawIdx * 2]];
        const lo = READ_ALPH_INV[EXTRA_TOP_READINGS[rawIdx * 2 + 1]];
        if (hi !== undefined && lo !== undefined) reading = READING_VOCAB_LIST[hi * 91 + lo] || '';
      }
      const glyph: GlyphMeta = {
        id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
        char, flags: FLAGS_BY_MASK[flagMask], groups: GROUPS_BY_MASK[flagMask],
        scriptType: SCRIPT_BY_MASK[flagMask], originNote: ORIGIN_BY_MASK[flagMask],
        reading, meaning: '', cognates: [], strokeOrderNote: '', priority: tier === 1 ? p1++ : 0, tier,
      };
      if (tier === 1) tier1.push(glyph);
      else tier2.push(glyph);
    }
  }
  return { tier1, tier2, nextPriority: p1 };
}

const HANGUL_LEAD = ['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
const HANGUL_VOWEL = ['a','ae','ya','yae','eo','e','yeo','ye','o','wa','wae','oe','yo','u','wo','we','wi','yu','eu','ui','i'];
const HANGUL_TAIL = ['','k','k','k','n','n','n','t','l','l','l','l','l','l','l','l','m','p','p','t','t','ng','t','t','k','t','p','t'];
const KR_GROUPS = ['kr'];

function decodeBase64Bytes(b64: string): Uint8Array {
  const std = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const inv = new Uint8Array(128);
  for (let i = 0; i < std.length; i++) inv[std.charCodeAt(i)] = i;
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let oi = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = inv[clean.charCodeAt(i)], b = inv[clean.charCodeAt(i + 1)];
    const c = i + 2 < clean.length ? inv[clean.charCodeAt(i + 2)] : 0;
    const d = i + 3 < clean.length ? inv[clean.charCodeAt(i + 3)] : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (oi < out.length) out[oi++] = (triple >> 16) & 255;
    if (oi < out.length) out[oi++] = (triple >> 8) & 255;
    if (oi < out.length) out[oi++] = triple & 255;
  }
  return out;
}

const romanizeHangulIdx = (idx: number): string =>
  HANGUL_LEAD[Math.floor(idx / 588)] + HANGUL_VOWEL[Math.floor((idx % 588) / 28)] + HANGUL_TAIL[idx % 28];

export function buildAllHangulSyllables(existingChars: Set<string>, startPriority: number): {
  tier1: GlyphMeta[]; tier2: GlyphMeta[]; nextPriority: number;
} {
  const ksBits = decodeBase64Bytes(KS_X_1001_HANGUL_BITSET_B64);
  const isKs = (idx: number): boolean => (ksBits[idx >> 3] & (1 << (idx & 7))) !== 0;
  const tier1: GlyphMeta[] = [], tier2: GlyphMeta[] = [];
  let p1 = startPriority;

  const makeSyllable = (idx: number, tier: number, priority: number): GlyphMeta => {
    const cp = 0xac00 + idx;
    return {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCharCode(cp), flags: '🇰🇷', groups: KR_GROUPS, scriptType: 'hangul_syllable',
      originNote: tier === 1 ? 'Korea (KS X 1001 everyday Hangul syllable)' : 'Korea (Unicode extended Hangul syllable)',
      reading: romanizeHangulIdx(idx), meaning: '', cognates: [], strokeOrderNote: '', priority, tier,
    };
  };

  for (const ch of TOP_HANGUL_SYLLABLES) {
    if (existingChars.has(ch)) continue;
    const idx = ch.charCodeAt(0) - 0xac00;
    if (idx < 0 || idx >= 11172 || !isKs(idx)) continue;
    existingChars.add(ch);
    tier1.push(makeSyllable(idx, 1, p1++));
  }
  for (let idx = 0; idx < 11172; idx++) {
    const ch = String.fromCharCode(0xac00 + idx);
    if (existingChars.has(ch)) continue;
    existingChars.add(ch);
    if (isKs(idx)) tier1.push(makeSyllable(idx, 1, p1++));
    else tier2.push(makeSyllable(idx, 2, 0));
  }
  return { tier1, tier2, nextPriority: p1 };
}

export const BMP_EXT_GROUPS = ['cn', 'jp', 'tw', 'hk'];
export const BMP_EXT_FLAGS = '🇨🇳🇯🇵🇹🇼🇭🇰';
export const LEGACY_COMPAT_GROUPS = ['cn', 'jp', 'kr', 'tw', 'hk'];
export const LEGACY_COMPAT_FLAGS = '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰';
export const EMPTY_COGNATES: string[] = [];

export function buildRemainingBmpCjk(existingChars: Set<string>, startPriority: number): GlyphMeta[] {
  const out: GlyphMeta[] = [];
  let p = startPriority;
  const ranges: ReadonlyArray<[number, number, string]> = [
    [0x4e00, 0x9fff, 'Unicode CJK Unified Ideographs (URO)'],
    [0x3400, 0x4dbf, 'Unicode CJK Unified Ideographs Extension A'],
  ];
  for (const [start, end, originNote] of ranges) {
    for (let cp = start; cp <= end; cp++) {
      const char = String.fromCharCode(cp);
      if (existingChars.has(char)) continue;
      existingChars.add(char);
      out.push({
        id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
        char, flags: BMP_EXT_FLAGS, groups: BMP_EXT_GROUPS, scriptType: 'hanzi_shared',
        originNote, reading: '', meaning: '', cognates: EMPTY_COGNATES, strokeOrderNote: '', priority: p++, tier: 2,
      });
    }
  }
  return out;
}
