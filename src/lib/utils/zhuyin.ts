import type { LangCode } from '$lib/types';

export type LexiconRegion = 'cn' | 'jp' | 'kr' | 'tw' | 'hk';

export const LEXICON_REGION_ORDER: ReadonlyArray<LexiconRegion> = ['cn', 'jp', 'kr', 'tw', 'hk'];

export interface ZhuyinParts {
  body: string;
  tone: string;
  isNeutral: boolean;
}

export interface AlignedZhuyinToken {
  ch: string;
  zhuyin: string;
  isHanzi: boolean;
}

const PINYIN_TONE_MAP: Readonly<Record<string, readonly [string, number]>> = {
  ā: ['a', 1], á: ['a', 2], ǎ: ['a', 3], à: ['a', 4],
  ē: ['e', 1], é: ['e', 2], ě: ['e', 3], è: ['e', 4],
  ī: ['i', 1], í: ['i', 2], ǐ: ['i', 3], ì: ['i', 4],
  ō: ['o', 1], ó: ['o', 2], ǒ: ['o', 3], ò: ['o', 4],
  ū: ['u', 1], ú: ['u', 2], ǔ: ['u', 3], ù: ['u', 4],
  ǖ: ['ü', 1], ǘ: ['ü', 2], ǚ: ['ü', 3], ǜ: ['ü', 4], ü: ['ü', 0],
  ń: ['n', 2], ň: ['n', 3], ǹ: ['n', 4],
  ḿ: ['m', 2],
  ê: ['ê', 0],
  ế: ['ê', 2], ề: ['ê', 4],
};

const ZHUYIN_INITIALS: ReadonlyArray<readonly [string, string]> = [
  ['zh', 'ㄓ'], ['ch', 'ㄔ'], ['sh', 'ㄕ'],
  ['b', 'ㄅ'], ['p', 'ㄆ'], ['m', 'ㄇ'], ['f', 'ㄈ'],
  ['d', 'ㄉ'], ['t', 'ㄊ'], ['n', 'ㄋ'], ['l', 'ㄌ'],
  ['g', 'ㄍ'], ['k', 'ㄎ'], ['h', 'ㄏ'],
  ['j', 'ㄐ'], ['q', 'ㄑ'], ['x', 'ㄒ'],
  ['r', 'ㄖ'], ['z', 'ㄗ'], ['c', 'ㄘ'], ['s', 'ㄙ'],
];

const ZHUYIN_FINALS: Readonly<Record<string, string>> = {
  a: 'ㄚ', o: 'ㄛ', e: 'ㄜ', ê: 'ㄝ',
  ai: 'ㄞ', ei: 'ㄟ', ao: 'ㄠ', ou: 'ㄡ',
  an: 'ㄢ', en: 'ㄣ', ang: 'ㄤ', eng: 'ㄥ', er: 'ㄦ',
  i: 'ㄧ', ia: 'ㄧㄚ', io: 'ㄧㄛ', ie: 'ㄧㄝ', iai: 'ㄧㄞ',
  iao: 'ㄧㄠ', iu: 'ㄧㄡ', iou: 'ㄧㄡ', ian: 'ㄧㄢ', in: 'ㄧㄣ',
  iang: 'ㄧㄤ', ing: 'ㄧㄥ', iong: 'ㄩㄥ',
  u: 'ㄨ', ua: 'ㄨㄚ', uo: 'ㄨㄛ', uai: 'ㄨㄞ', ui: 'ㄨㄟ',
  uei: 'ㄨㄟ', uan: 'ㄨㄢ', un: 'ㄨㄣ', uen: 'ㄨㄣ',
  uang: 'ㄨㄤ', ueng: 'ㄨㄥ', ong: 'ㄨㄥ',
  ü: 'ㄩ', üe: 'ㄩㄝ', üan: 'ㄩㄢ', ün: 'ㄩㄣ',
};

const ZHUYIN_STANDALONE: Readonly<Record<string, string>> = {
  zhi: 'ㄓ', chi: 'ㄔ', shi: 'ㄕ', ri: 'ㄖ',
  zi: 'ㄗ', ci: 'ㄘ', si: 'ㄙ',
  yi: 'ㄧ', ya: 'ㄧㄚ', yo: 'ㄧㄛ', ye: 'ㄧㄝ', yai: 'ㄧㄞ',
  yao: 'ㄧㄠ', you: 'ㄧㄡ', yan: 'ㄧㄢ', yin: 'ㄧㄣ',
  yang: 'ㄧㄤ', ying: 'ㄧㄥ', yong: 'ㄩㄥ',
  wu: 'ㄨ', wa: 'ㄨㄚ', wo: 'ㄨㄛ', wai: 'ㄨㄞ', wei: 'ㄨㄟ',
  wan: 'ㄨㄢ', wen: 'ㄨㄣ', wang: 'ㄨㄤ', weng: 'ㄨㄥ',
  yu: 'ㄩ', yue: 'ㄩㄝ', yuan: 'ㄩㄢ', yun: 'ㄩㄣ',
  er: 'ㄦ', r: 'ㄦ',
  m: 'ㄇ', hm: 'ㄏㄇ', n: 'ㄋ', ng: 'ㄫ', hng: 'ㄏㄫ',
};

const ZHUYIN_TONES: Readonly<Record<number, string>> = {
  1: '',
  2: 'ˊ',
  3: 'ˇ',
  4: 'ˋ',
  5: '˙',
};

const BOPOMOFO_RE = /[\u3105-\u312F]/;
const BOPOMOFO_TOKEN_RE = /˙?[\u3105-\u312F]+[ˊˇˋ˙]?/g;
const HANZI_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{323AF}]/u;
const KANA_RE = /[\u3041-\u309F\u30A1-\u30FF]/;
const HANGUL_RE = /[\uAC00-\uD7A3\u3131-\u3163]/;
const CJK_OR_PHONETIC_RE =
  /[\u3040-\u30FF\u3105-\u312F\u3131-\u3163\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7A3\uF900-\uFAFF\u{20000}-\u{323AF}]/u;

// Non-Mandarin phonetic markers: Hokkien POJ/Tâi-lô diacritics, Jyutping tones 6-9,
// letter-hyphen-letter compounds (e.g. `si̍t-chāi`, `bē-khuai-tit`), POJ/Tailo initials & checked codas.
const NON_MANDARIN_DIACRITIC_RE = /[âîôûÂÎÔÛ\u030d\u0358\u030b\u030f\u207f]/;
const LETTER_HYPHEN_RE = /[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]-[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]|--/;
const JYUTPING_TONE_DIGIT_RE = /[A-Za-z\u00C0-\u024F][6-9]\b/;
const NON_MANDARIN_TOKEN_RE =
  /^(?:chh|kh|ph|th|ts|ng[aeiouāáǎàēéěèīíǐìōóǒòūúǔù])|[ptkhm]$/i;
const VALID_PINYIN_WORD_RE =
  /^[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ](?:[uU]:|[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ'’0-5])*$/;
const NUMERIC_OR_RANGE_TOKEN_RE = /^\d+(?:[:\-–—~～.,/]\d+)*$/;
const TOKEN_DELIM_RE = /[\s,.;:!?()[\]{}"“”‘’「」『』（）【】《》，。！？；：、…—–~～·・/]+/;

export function isHanziChar(ch: string): boolean {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return false;
  return (
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x20000 && cp <= 0x323af)
  );
}

/** Normalizes trailing neutral tone mark (`ㄅㄚ˙`) to Taiwan MOE standard leading (`˙ㄅㄚ`). */
export function normalizeZhuyinSyllable(raw: string): string {
  const s = raw.trim();
  if (!s) return '';
  if (s.endsWith('˙') && !s.startsWith('˙')) {
    return `˙${s.slice(0, -1)}`;
  }
  return s;
}

/** Splits a single Zhuyin syllable into base symbols, tone mark, and neutral-tone flag. */
export function splitZhuyinParts(raw: string): ZhuyinParts {
  const norm = normalizeZhuyinSyllable(raw);
  if (!norm) return { body: '', tone: '', isNeutral: false };
  if (norm.startsWith('˙')) {
    return { body: norm.slice(1), tone: '˙', isNeutral: true };
  }
  const last = norm[norm.length - 1];
  if (last === 'ˊ' || last === 'ˇ' || last === 'ˋ') {
    return { body: norm.slice(0, -1), tone: last, isNeutral: false };
  }
  return { body: norm, tone: '', isNeutral: false };
}

interface ParsedPinyinSyllable {
  base: string;
  tone: number; // 1..5
  toneCount: number;
}

function parsePinyinSyllable(raw: string): ParsedPinyinSyllable | null {
  let s = raw.trim().normalize('NFC').toLowerCase();
  if (!s) return null;
  s = s.replace(/u:/g, 'ü').replace(/v/g, 'ü');

  let tone = 0;
  let toneCount = 0;
  const digitMatch = /([0-5])$/.exec(s);
  if (digitMatch) {
    const d = Number(digitMatch[1]);
    tone = d === 0 ? 5 : d;
    toneCount += 1;
    s = s.slice(0, -1);
  }

  let base = '';
  for (const ch of s) {
    if (ch >= 'a' && ch <= 'z') {
      base += ch;
      continue;
    }
    const hit = PINYIN_TONE_MAP[ch];
    if (hit) {
      base += hit[0];
      if (hit[1] > 0) {
        if (tone === 0) tone = hit[1];
        toneCount += 1;
      }
      continue;
    }
    // Handle combining tone marks on ê (e.g. ê̄, ê̌) that have no precomposed NFC codepoint
    if (ch === '\u0304' || ch === '\u0301' || ch === '\u030c' || ch === '\u0300') {
      const combTone = ch === '\u0304' ? 1 : ch === '\u0301' ? 2 : ch === '\u030c' ? 3 : 4;
      if (tone === 0) tone = combTone;
      toneCount += 1;
      continue;
    }
    return null;
  }

  if (!base || toneCount > 1) return null;
  return { base, tone: tone || 5, toneCount };
}

function baseToZhuyinBody(base: string): string {
  if (!base) return '';
  if (Object.prototype.hasOwnProperty.call(ZHUYIN_STANDALONE, base)) {
    return ZHUYIN_STANDALONE[base];
  }

  let init = '';
  let rest = base;
  for (const [pfx, zh] of ZHUYIN_INITIALS) {
    if (rest.startsWith(pfx)) {
      init = zh;
      rest = rest.slice(pfx.length);
      break;
    }
  }

  // A bare consonant initial without a vowel final is NEVER a valid Mandarin Pinyin syllable
  // (all valid consonantal/standalone syllables like zhi/chi/shi/ri/zi/ci/si/m/n/ng are in ZHUYIN_STANDALONE).
  if (!rest) return '';

  if (init === 'ㄐ' || init === 'ㄑ' || init === 'ㄒ') {
    if (rest.startsWith('u')) {
      rest = `ü${rest.slice(1)}`;
    }
    // j/q/x ONLY combine with i- or ü- medials/finals in Mandarin
    if (!rest.startsWith('i') && !rest.startsWith('ü')) return '';
  } else if (
    init === 'ㄓ' || init === 'ㄔ' || init === 'ㄕ' || init === 'ㄖ' ||
    init === 'ㄗ' || init === 'ㄘ' || init === 'ㄙ'
  ) {
    // Apical zhi/chi/shi/ri/zi/ci/si are handled by ZHUYIN_STANDALONE; never i- or ü- finals
    if (rest.startsWith('i') || rest.startsWith('ü')) return '';
  } else if (init === 'ㄍ' || init === 'ㄎ' || init === 'ㄏ') {
    if (rest.startsWith('i') || rest.startsWith('ü')) return '';
  } else if (init === 'ㄅ' || init === 'ㄆ' || init === 'ㄇ' || init === 'ㄈ' || init === 'ㄉ' || init === 'ㄊ') {
    if (rest.startsWith('ü')) return '';
    if (init === 'ㄈ' && rest.startsWith('i')) return '';
  }

  // Bare final `-o` ONLY combines with labial initials (b/p/m/f) in standard Mandarin
  // (eliminates false positives on English `to/do/no/go/so` and non-Mandarin readings).
  if (rest === 'o' && init && init !== 'ㄅ' && init !== 'ㄆ' && init !== 'ㄇ' && init !== 'ㄈ') {
    return '';
  }

  const fin = ZHUYIN_FINALS[rest] || '';
  if (!fin) return '';
  return init + fin;
}

/** Converts a single tone-marked or numbered Pinyin syllable to Zhuyin (Bopomofo). */
export function pinyinSyllableToZhuyin(raw: string): string {
  const parsed = parsePinyinSyllable(raw);
  if (!parsed) return '';
  const body = baseToZhuyinBody(parsed.base);
  if (body) {
    const mark = ZHUYIN_TONES[parsed.tone] ?? '';
    return parsed.tone === 5 ? `${mark}${body}` : `${body}${mark}`;
  }
  // Support erhua suffix (e.g. huār, diǎnr) when not matched as standalone
  if (parsed.base.length > 2 && parsed.base.endsWith('r')) {
    const stemBody = baseToZhuyinBody(parsed.base.slice(0, -1));
    if (stemBody) {
      const mark = ZHUYIN_TONES[parsed.tone] ?? '';
      return parsed.tone === 5 ? `${mark}${stemBody}ㄦ` : `${stemBody}${mark}ㄦ`;
    }
  }
  return '';
}

function startsWithConsonant(syllable: string): boolean {
  const ch = syllable[0]?.toLowerCase() ?? '';
  return ch >= 'a' && ch <= 'z' && ch !== 'a' && ch !== 'e' && ch !== 'i' && ch !== 'o' && ch !== 'u';
}

function segmentContiguousPinyinChunk(chunk: string): string[] | null {
  const chars = Array.from(chunk);
  const n = chars.length;
  if (n === 0) return [];

  // Reject single-word POJ/Tailo/Jyutping checked codas & initials (except Mandarin `er`/`m`/`n` handled via parse)
  if (NON_MANDARIN_TOKEN_RE.test(chunk) && chunk.toLowerCase() !== 'm') {
    // Allow Mandarin `zh`, `ch`, `sh` ONLY when followed by a vowel (never ending in `h`),
    // and never allow trailing `-p/-t/-k/-h/-m` or initial `chh/kh/ph/th/ts/ng+vowel`.
    return null;
  }

  // Single syllable fast path
  if (pinyinSyllableToZhuyin(chunk)) {
    return [chunk];
  }

  // Shortest-path DP over valid Pinyin syllables.
  // Cost prioritizes fewest syllables, then prefers consonant-initial on non-first syllables
  // (in standard Pinyin without apostrophe, e.g. fāngàn -> fān + gàn rather than fāng + àn).
  const dpCount = new Array<number>(n + 1).fill(Infinity);
  const dpPenalty = new Array<number>(n + 1).fill(Infinity);
  const prev = new Array<number>(n + 1).fill(-1);
  dpCount[0] = 0;
  dpPenalty[0] = 0;

  for (let i = 0; i < n; i++) {
    if (dpCount[i] === Infinity) continue;
    const maxLen = Math.min(7, n - i);
    for (let len = 1; len <= maxLen; len++) {
      const slice = chars.slice(i, i + len).join('');
      // Don't allow standalone 'r' mid-word; allow only at word end for erhua
      if (slice.toLowerCase() === 'r' && i + len < n) continue;
      // Don't allow single bare consonant 'm'/'n' inside a multi-syllable word
      if ((slice.toLowerCase() === 'm' || slice.toLowerCase() === 'n') && n > 1) continue;
      const parsed = parsePinyinSyllable(slice);
      if (!parsed) continue;
      if (!baseToZhuyinBody(parsed.base)) continue;

      const next = i + len;
      const candCount = dpCount[i] + 1;
      const vowelInitialPenalty = i > 0 && !startsWithConsonant(parsed.base) ? 10 : 0;
      const tonelessPenalty = parsed.toneCount === 0 ? 1 : 0;
      const candPenalty = dpPenalty[i] + vowelInitialPenalty + tonelessPenalty;

      if (
        candCount < dpCount[next] ||
        (candCount === dpCount[next] && candPenalty < dpPenalty[next])
      ) {
        dpCount[next] = candCount;
        dpPenalty[next] = candPenalty;
        prev[next] = i;
      }
    }
  }

  if (dpCount[n] === Infinity) return null;
  const out: string[] = [];
  for (let cur = n; cur > 0; cur = prev[cur]) {
    out.push(chars.slice(prev[cur], cur).join(''));
  }
  return out.reverse();
}

/** Segments a tone-marked or numbered Pinyin word (e.g. `bàba`, `Tiānqì`, `Xī'ān`) into syllables. */
export function segmentPinyinWord(raw: string): string[] | null {
  const cleaned = raw.trim().normalize('NFC');
  if (!cleaned) return null;
  if (NON_MANDARIN_DIACRITIC_RE.test(cleaned) || LETTER_HYPHEN_RE.test(cleaned) || JYUTPING_TONE_DIGIT_RE.test(cleaned)) {
    return null;
  }
  const parts = cleaned.split(/['’]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const result: string[] = [];
  for (const part of parts) {
    const segs = segmentContiguousPinyinChunk(part);
    if (!segs || segs.length === 0) return null;
    result.push(...segs);
  }
  return result;
}

/** Extracts or deterministically converts a reading string into an array of Zhuyin syllables. */
export function pinyinToZhuyinSyllables(text: string): string[] {
  const raw = String(text || '').trim();
  if (!raw) return [];

  // 1. If the reading already includes Zhuyin (e.g. `bà ba · ㄅㄚˋ ˙ㄅㄚ`), extract ONLY Zhuyin.
  if (BOPOMOFO_RE.test(raw)) {
    const zhuyinPart = raw.includes('·')
      ? raw
          .split('·')
          .filter((seg) => BOPOMOFO_RE.test(seg))
          .join(' ')
      : raw;
    const matches = zhuyinPart.match(BOPOMOFO_TOKEN_RE);
    return matches ? matches.map(normalizeZhuyinSyllable).filter(Boolean) : [];
  }

  // 2. Reject non-Mandarin strings structurally before tokenizing:
  //    - Hanzi / Kana / Hangul characters inside a reading string
  //    - Hokkien POJ / Tâi-lô diacritics & hyphenated compounds (`si̍t-chāi`, `bē-khuai-tit`, `lâng`)
  //    - Cantonese Jyutping tone digits 6-9 (`faa6`, `maai6`)
  const nfc = raw.normalize('NFC');
  if (
    HANZI_RE.test(nfc) ||
    KANA_RE.test(nfc) ||
    HANGUL_RE.test(nfc) ||
    NON_MANDARIN_DIACRITIC_RE.test(nfc) ||
    LETTER_HYPHEN_RE.test(nfc) ||
    JYUTPING_TONE_DIGIT_RE.test(nfc)
  ) {
    return [];
  }

  // Strip English tone-description annotations (e.g. `má · 2nd tone (rising)` or `(neutral tone)`)
  const withoutNotes = nfc
    .replace(/\s*·\s*[^·]*\b(?:tone|rising|falling|dipping|neutral)\b[^·]*/gi, '')
    .replace(/\([^)]*\b(?:tone|rising|falling|dipping|neutral|marks|with)\b[^)]*\)/gi, '')
    .replace(
      /([a-zA-ZāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ0-5]):(?=\s|$|[”"」』）)])/g,
      '$1 '
    )
    .trim();

  if (!withoutNotes) return [];

  // Strict delimiter tokenization: NEVER skip unknown characters inside a token!
  const tokens = withoutNotes
    .split(TOKEN_DELIM_RE)
    .map((tok) => tok.replace(/^['’]+|['’]+$/g, ''))
    .filter(Boolean);
  if (tokens.length === 0) return [];

  const out: string[] = [];
  let markedToneCount = 0;

  for (const tok of tokens) {
    if (NUMERIC_OR_RANGE_TOKEN_RE.test(tok)) continue;
    if (!VALID_PINYIN_WORD_RE.test(tok)) return [];
    const segs = segmentPinyinWord(tok);
    if (!segs) return [];
    for (const seg of segs) {
      const parsed = parsePinyinSyllable(seg);
      if (!parsed) return [];
      if (parsed.toneCount > 0) markedToneCount += 1;
      const zh = pinyinSyllableToZhuyin(seg);
      if (!zh) return [];
      out.push(zh);
    }
  }

  if (out.length === 0) return [];
  // Multi-syllable phrases/sentences (>=3 syllables) with ZERO marked tones are non-Mandarin
  // (e.g. English words like `Announcement` or unaccented romaji), not Taiwan Mandarin Pinyin.
  if (out.length >= 3 && markedToneCount === 0) return [];

  return out;
}

/** Converts Pinyin (including slash-separated readings like `xíng / háng`) to pure Zhuyin. */
export function pinyinToZhuyin(text: string): string {
  const raw = String(text || '').trim();
  if (!raw) return '';

  // Slash-separated alternative readings (e.g. Unihan multi-reading `xíng / háng`)
  if (raw.includes('/') && !BOPOMOFO_RE.test(raw)) {
    const parts = raw
      .split('/')
      .map((part) => pinyinToZhuyinSyllables(part).join(' '))
      .filter(Boolean);
    return parts.join(' / ');
  }

  const syllables = pinyinToZhuyinSyllables(raw);
  return syllables.join(' ');
}

/**
 * Aligns Zhuyin syllables 1-to-1 with Hanzi characters in a phrase or sentence.
 * Returns `aligned: null` when counts differ or input is non-Mandarin so the caller never emits gibberish.
 */
export function alignZhuyinToText(
  text: string,
  reading: string
): { aligned: AlignedZhuyinToken[] | null; fallbackZhuyin: string } {
  // Never double-annotate text that already contains Bopomofo symbols (e.g. `ㄇㄚˊ（麻）`).
  if (BOPOMOFO_RE.test(text)) {
    return { aligned: null, fallbackZhuyin: '' };
  }

  const rawSyllables = pinyinToZhuyinSyllables(reading);
  if (rawSyllables.length === 0) {
    return { aligned: null, fallbackZhuyin: '' };
  }

  const chars = Array.from(text);
  const hanziChars = chars.filter(isHanziChar);
  const hanziCount = hanziChars.length;
  const fallbackZhuyin = rawSyllables.join(' ');

  if (hanziCount === 0) {
    return { aligned: null, fallbackZhuyin };
  }

  // Expand erhua syllables (`ㄏㄨㄚㄦ` -> `ㄏㄨㄚ` + `ㄦ`) when paired with an explicit `兒`/`儿` character.
  let syllables = rawSyllables;
  if (hanziCount > rawSyllables.length) {
    const expanded: string[] = [];
    for (const syl of rawSyllables) {
      if (syl.length > 1 && syl.endsWith('ㄦ')) {
        expanded.push(syl.slice(0, -1), 'ㄦ');
      } else {
        expanded.push(syl);
      }
    }
    if (expanded.length === hanziCount) {
      syllables = expanded;
    }
  }

  if (hanziCount !== syllables.length) {
    return { aligned: null, fallbackZhuyin };
  }

  let si = 0;
  const aligned: AlignedZhuyinToken[] = chars.map((ch) => {
    if (isHanziChar(ch)) {
      return { ch, zhuyin: syllables[si++] ?? '', isHanzi: true };
    }
    return { ch, zhuyin: '', isHanzi: false };
  });

  return { aligned, fallbackZhuyin };
}

/** Returns true when a string looks like untranslated English prose/gloss with no East Asian script. */
export function isLikelyRawEnglish(text: string | null | undefined): boolean {
  const s = String(text || '').trim();
  if (!s) return false;
  if (CJK_OR_PHONETIC_RE.test(s)) return false;
  return /[A-Za-z]{2,}/.test(s);
}

/** Strips romaji from a Japanese reading string, returning Kana only (or `''` if pure romaji). */
export function formatJapaneseKanaOnly(reading: string): string {
  const raw = String(reading || '').trim();
  if (!raw) return '';
  // Remove parenthetical Latin/romaji like `(aijō)` or `(Ai o komete...)`
  let cleaned = raw.replace(/\s*[（(][^()（）]*[A-Za-zāīūēōĀĪŪĒŌ][^()（）]*[）)]/g, '').trim();
  // If dot-separated (`あさ · asa`), keep only Kana-bearing segments
  if (cleaned.includes('·') || cleaned.includes('・')) {
    cleaned = cleaned
      .split(/[·・]/)
      .map((seg) => seg.trim())
      .filter((seg) => KANA_RE.test(seg))
      .join('・');
  }
  if (!KANA_RE.test(cleaned)) return '';
  return cleaned;
}

/** Strips romaji from a Korean reading string, returning Hangul only (or `''` if pure romaji). */
export function formatKoreanHangulOnly(reading: string): string {
  const raw = String(reading || '').trim();
  if (!raw || !HANGUL_RE.test(raw)) return '';
  let cleaned = raw.replace(/\s*[（(][^()（）]*[A-Za-z][^()（）]*[）)]/g, '').trim();
  if (cleaned.includes('·') || cleaned.includes('/')) {
    cleaned = cleaned
      .split(/[·/]/)
      .map((seg) => seg.trim())
      .filter((seg) => HANGUL_RE.test(seg))
      .join(' · ');
  }
  return HANGUL_RE.test(cleaned) ? cleaned : '';
}

/** Formats a phrase/sentence reading according to native phonetic conventions for each locale. */
export function formatReadingForLocale(
  reading: string | null | undefined,
  region: LexiconRegion,
  lang: LangCode
): string {
  const raw = String(reading || '').trim();
  if (!raw) return '';

  // Taiwan ALWAYS uses pure Zhuyin (never Pinyin) across the Taiwan tab & zh-TW locale.
  if (region === 'tw') {
    return pinyinToZhuyin(raw);
  }
  if (lang === 'en') return raw;

  if (region === 'hk' && lang === 'zh-HK') {
    // Keep Jyutping only; strip any accidental `· Zhuyin` suffix
    return raw.replace(/\s*·\s*[\u3105-\u312Fˊˇˋ˙\s]+$/g, '').trim();
  }
  if (region === 'cn' && lang === 'zh-CN') {
    return raw.replace(/\s*·\s*[\u3105-\u312Fˊˇˋ˙\s]+$/g, '').trim();
  }
  if (region === 'jp' && lang === 'ja') {
    return formatJapaneseKanaOnly(raw);
  }
  if (region === 'kr' && lang === 'ko') {
    return formatKoreanHangulOnly(raw);
  }
  return raw;
}

/**
 * Formats a regional `meaning` line safely for every locale:
 * - On Taiwan (`region === 'tw'`), strips Pinyin and converts readings to pure Zhuyin (even in `en`).
 * - On non-English locales, strips untranslated English glosses from raw fallback strings.
 */
export function formatRegionMeaningForLocale(
  meaning: string | null | undefined,
  region: LexiconRegion,
  lang: LangCode
): string {
  const raw = String(meaning || '').trim();
  if (!raw) return '';

  // Strip English romaji note from Hangul syllable fallback on Korean UI
  if (lang === 'ko' && region === 'kr' && raw.includes('로마자')) {
    return raw.replace(/\s*[—-]\s*로마자\s+[a-z-]+(?=\))/i, '').trim();
  }

  // Pattern from R2 shards / fallback: `(reading) gloss_or_native_def` or `（reading）...`
  const parenMatch = /^[（(]([^)）]+)[)）]\s*(.*)$/.exec(raw);
  if (parenMatch) {
    const innerReading = parenMatch[1].trim();
    const rest = parenMatch[2].trim();
    if (lang === 'en') {
      if (region === 'tw') {
        const zh = pinyinToZhuyin(innerReading);
        if (zh) return rest ? `(${zh}) ${rest}` : zh;
      }
      return raw;
    }
    const formattedReading = formatReadingForLocale(innerReading, region, lang);
    if (!rest || isLikelyRawEnglish(rest)) {
      return formattedReading;
    }
    return formattedReading ? `(${formattedReading}) ${rest}` : rest;
  }

  // Handle unparenthesized Taiwan `pinyin · zhuyin` or pure Pinyin (e.g. `huā · ㄏㄨㄚ` or `huā`)
  if (region === 'tw') {
    const zh = pinyinToZhuyin(raw);
    if (zh && !HANZI_RE.test(raw)) {
      return zh;
    }
    // Strip any inline `pinyin · ` immediately preceding Bopomofo inside a Taiwan meaning line
    const strippedInlinePinyin = raw.replace(
      /[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ0-5\s'’/]+\s*·\s*(?=˙?[\u3105-\u312F])/g,
      ''
    ).trim();
    if (lang === 'en') return strippedInlinePinyin;
    if (!isLikelyRawEnglish(strippedInlinePinyin)) return strippedInlinePinyin;
    return '';
  }

  if (lang === 'en') return raw;
  if (!isLikelyRawEnglish(raw)) return raw;

  // Pure English gloss (e.g. `crafty; artful`) -> suppress on non-English UI
  return '';
}
