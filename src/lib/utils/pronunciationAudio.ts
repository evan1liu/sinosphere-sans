import type { LangCode, RegionalReading } from '$lib/types';

export interface SpeechTarget {
  lang: string;
  text: string;
  voiceLangPrefixes: string[];
}

export interface SpeakCallbacks {
  onStart?: () => void;
  onEnd?: () => void;
}

const KANA_RE = /[\u3040-\u30FF]/;
const HANGUL_RE = /[\uAC00-\uD7A3]/;
const TOKEN_SPLIT_RE = /[/\u00B7・,、\s]+/;
const EDGE_WRAP_RE = /^[()（）「」『』[\]]+|[()（）「」『』[\]]+$/g;

const NOVELTY_VOICE_RE =
  /\b(eloquence|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|bad\s*news|bahh|bells|boing|bubbles|cellos|good\s*news|jester|organ|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const NATURAL_VOICE_RE =
  /\b(tingting|ting-ting|meijia|mei-jia|sinji|sin-ji|kyoko|o-ren|hattori|yuna|sora|siri|enhanced|premium|natural|neural|google)\b/i;
const ENHANCED_VOICE_RE = /\b(siri|enhanced|premium|natural|neural)\b/i;

const KR_INITIALS: ReadonlyArray<readonly [string, number]> = [
  ['kk', 1], ['tt', 4], ['pp', 8], ['ss', 10], ['jj', 13], ['ch', 14],
  ['g', 0], ['n', 2], ['d', 3], ['r', 5], ['l', 5], ['m', 6],
  ['b', 7], ['s', 9], ['j', 12], ['k', 15], ['t', 16], ['p', 17], ['h', 18],
];
const KR_VOWELS: ReadonlyArray<readonly [string, number]> = [
  ['yae', 3], ['yeo', 6], ['wae', 10], ['weo', 14],
  ['ae', 1], ['ya', 2], ['eo', 4], ['ye', 7], ['wa', 9], ['oe', 11],
  ['yo', 12], ['wo', 14], ['we', 15], ['wi', 16], ['yu', 17], ['eu', 18], ['ui', 19],
  ['a', 0], ['e', 5], ['o', 8], ['u', 13], ['i', 20],
];
const KR_CODAS: Readonly<Record<string, number>> = {
  '': 0, k: 1, g: 1, n: 4, t: 7, d: 7, l: 8, r: 8, m: 16, p: 17, b: 17, ng: 21,
};

const JP_VOWEL_KEYS = 'aiueo';
const JP_VOWEL_KANA = 'あいうえお';
const JP_ROWS: Readonly<Record<string, string>> = {
  k: 'かきくけこ', s: 'さしすせそ', t: 'たちつてと', n: 'なにぬねの',
  h: 'はひふへほ', m: 'まみむめも', r: 'らりるれろ', g: 'がぎぐげご',
  z: 'ざじずぜぞ', d: 'だぢづでど', b: 'ばびぶべぼ', p: 'ぱぴぷぺぽ',
};
const JP_YOON: Readonly<Record<string, string>> = { a: 'ゃ', u: 'ゅ', o: 'ょ' };
const JP_SMALL_VOWEL: Readonly<Record<string, string>> = { a: 'ぁ', i: 'ぃ', u: 'ぅ', e: 'ぇ', o: 'ぉ' };
const JP_PALATAL: Readonly<Record<string, string>> = { sh: 'し', ch: 'ち', j: 'じ' };
const JP_Y_KANA: Readonly<Record<string, string>> = { a: 'や', u: 'ゆ', o: 'よ' };

let speakSeq = 0;
let activeTimer: ReturnType<typeof setTimeout> | null = null;

function extractScriptToken(reading: string, scriptRe: RegExp): string | null {
  if (!scriptRe.test(reading)) return null;
  for (const raw of reading.split(TOKEN_SPLIT_RE)) {
    const token = raw.replace(EDGE_WRAP_RE, '').trim();
    if (token && scriptRe.test(token)) return token;
  }
  return null;
}

function extractFirstReadingToken(reading: string): string {
  for (const raw of reading.split(TOKEN_SPLIT_RE)) {
    const token = raw.replace(EDGE_WRAP_RE, '').trim();
    if (token) return token;
  }
  return '';
}

export function romanizedKoreanToHangul(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || !/^[a-z-]+$/.test(cleaned)) return null;
  let out = '';
  for (const part of cleaned.split('-')) {
    if (!part) return null;
    let rest = part;
    let l = 11;
    for (const [key, idx] of KR_INITIALS) {
      if (rest.startsWith(key)) { l = idx; rest = rest.slice(key.length); break; }
    }
    let v = -1;
    for (const [key, idx] of KR_VOWELS) {
      if (rest.startsWith(key)) { v = idx; rest = rest.slice(key.length); break; }
    }
    if (v < 0 || !Object.prototype.hasOwnProperty.call(KR_CODAS, rest)) return null;
    out += String.fromCharCode(0xac00 + (l * 21 + v) * 28 + KR_CODAS[rest]);
  }
  return out || null;
}

export function hepburnToHiragana(raw: string): string | null {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/ā/g, 'aa')
    .replace(/ī/g, 'ii')
    .replace(/ū/g, 'uu')
    .replace(/ē/g, 'ee')
    .replace(/ō/g, 'ou');
  if (!s || !/^[a-z'-]+$/.test(s)) return null;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '-' || ch === "'") { i += 1; continue; }
    if (ch === 'n') {
      const next = s[i + 1];
      if (!next || next === "'" || next === '-') { out += 'ん'; i += next ? 2 : 1; continue; }
      if (!JP_VOWEL_KEYS.includes(next) && next !== 'y') { out += 'ん'; i += 1; continue; }
    }
    if (ch === 'm' && (s[i + 1] === 'b' || s[i + 1] === 'p' || s[i + 1] === 'm')) {
      out += 'ん'; i += 1; continue;
    }
    if (!JP_VOWEL_KEYS.includes(ch) && ch !== 'n' && ch !== 'm' && ch !== 'y' && ch !== 'w' && !out.endsWith('っ')) {
      if (s[i + 1] === ch || ((ch === 't' || ch === 'c') && s.startsWith('ch', i + 1))) {
        out += 'っ'; i += 1; continue;
      }
    }
    if (s.startsWith('tsu', i)) { out += 'つ'; i += 3; continue; }
    if (s.startsWith('dzu', i)) { out += 'づ'; i += 3; continue; }
    if (s.startsWith('dji', i)) { out += 'ぢ'; i += 3; continue; }
    const palKey = s.startsWith('sh', i) ? 'sh' : s.startsWith('ch', i) ? 'ch' : ch === 'j' ? 'j' : null;
    if (palKey) {
      const base = JP_PALATAL[palKey];
      const after = i + palKey.length;
      if (s[after] === 'i') { out += base; i = after + 1; continue; }
      const yOff = s[after] === 'y' ? 1 : 0;
      const v = s[after + yOff];
      if (v && JP_YOON[v]) { out += base + JP_YOON[v]; i = after + yOff + 1; continue; }
      if (!yOff && v === 'e') { out += base + 'ぇ'; i = after + 1; continue; }
      return null;
    }
    if (ch === 'f') {
      const v = s[i + 1];
      if (v === 'u') { out += 'ふ'; i += 2; continue; }
      if (v && JP_SMALL_VOWEL[v]) { out += 'ふ' + JP_SMALL_VOWEL[v]; i += 2; continue; }
      return null;
    }
    if (ch === 'y') {
      const v = s[i + 1];
      if (v && JP_Y_KANA[v]) { out += JP_Y_KANA[v]; i += 2; continue; }
      return null;
    }
    if (ch === 'w') {
      const v = s[i + 1];
      if (v === 'a') { out += 'わ'; i += 2; continue; }
      if (v === 'o') { out += 'を'; i += 2; continue; }
      return null;
    }
    const row = JP_ROWS[ch];
    if (row) {
      if (s[i + 1] === 'y' && s[i + 2] && JP_YOON[s[i + 2]]) {
        out += row[1] + JP_YOON[s[i + 2]]; i += 3; continue;
      }
      const next = s[i + 1];
      const vIdx = next ? JP_VOWEL_KEYS.indexOf(next) : -1;
      if (vIdx >= 0) { out += row[vIdx]; i += 2; continue; }
      return null;
    }
    const vIdx = JP_VOWEL_KEYS.indexOf(ch);
    if (vIdx >= 0) { out += JP_VOWEL_KANA[vIdx]; i += 1; continue; }
    return null;
  }
  return out || null;
}

export function resolveSpeechTarget(item: RegionalReading, char: string, uiLang?: LangCode): SpeechTarget {
  const flags = item.flags || '';
  const hasHk = flags.includes('🇭🇰');
  const hasTw = flags.includes('🇹🇼');
  const hasCn = flags.includes('🇨🇳');
  if (hasHk) return { lang: 'zh-HK', text: char, voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'] };
  if (hasTw && !hasCn) return { lang: 'zh-TW', text: char, voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant'] };
  if (hasCn && hasTw) {
    return uiLang === 'zh-TW'
      ? { lang: 'zh-TW', text: char, voiceLangPrefixes: ['zh-tw', 'zh-cn', 'zh'] }
      : { lang: 'zh-CN', text: char, voiceLangPrefixes: ['zh-cn', 'zh-tw', 'zh'] };
  }
  if (hasCn) return { lang: 'zh-CN', text: char, voiceLangPrefixes: ['zh-cn', 'zh-hans-cn', 'zh-hans', 'zh'] };
  if (flags.includes('🇯🇵')) {
    const reading = item.reading || '';
    const text = KANA_RE.test(char)
      ? char
      : extractScriptToken(reading, KANA_RE) ??
        hepburnToHiragana(extractFirstReadingToken(reading)) ??
        char;
    return { lang: 'ja-JP', text, voiceLangPrefixes: ['ja-jp', 'ja'] };
  }
  if (flags.includes('🇰🇷')) {
    const reading = item.reading || '';
    const text = HANGUL_RE.test(char)
      ? char
      : extractScriptToken(reading, HANGUL_RE) ??
        romanizedKoreanToHangul(extractFirstReadingToken(reading)) ??
        char;
    return { lang: 'ko-KR', text, voiceLangPrefixes: ['ko-kr', 'ko'] };
  }
  return { lang: 'zh-CN', text: char, voiceLangPrefixes: ['zh'] };
}

export function pickBestVoice(voices: SpeechSynthesisVoice[], prefixes: string[]): SpeechSynthesisVoice | null {
  if (!voices.length || !prefixes.length) return null;
  let noveltyFallback: SpeechSynthesisVoice | null = null;
  let noveltyFallbackScore = -Infinity;
  for (const rawPrefix of prefixes) {
    const prefix = rawPrefix.toLowerCase().replace(/_/g, '-');
    let best: SpeechSynthesisVoice | null = null;
    let bestScore = -Infinity;
    for (const v of voices) {
      const lang = (v.lang || '').toLowerCase().replace(/_/g, '-');
      const exact = lang === prefix;
      if (!exact && !lang.startsWith(`${prefix}-`)) continue;
      const label = `${v.name || ''} ${v.voiceURI || ''}`;
      const isNovelty = NOVELTY_VOICE_RE.test(label);
      const isNatural = !isNovelty && NATURAL_VOICE_RE.test(label);
      const isEnhanced = !isNovelty && ENHANCED_VOICE_RE.test(label);
      const nonCompact = !/compact/i.test(label);
      const score =
        (exact ? 16 : 0) +
        (isNatural ? 8 : 0) +
        (isEnhanced ? 2 : 0) +
        (v.localService ? 2 : 0) +
        (nonCompact ? 1 : 0) -
        (isNovelty ? 100 : 0);
      if (score > bestScore) {
        best = v;
        bestScore = score;
      }
    }
    if (best && bestScore >= 0) return best;
    if (best && bestScore > noveltyFallbackScore) {
      noveltyFallback = best;
      noveltyFallbackScore = bestScore;
    }
  }
  return noveltyFallback;
}

export function stopPronunciationSpeech(): void {
  speakSeq += 1;
  if (activeTimer != null) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try { window.speechSynthesis.cancel(); } catch { /* ignore */ }
}

export function speakRegionalReading(
  item: RegionalReading,
  char: string,
  uiLang?: LangCode,
  callbacks?: SpeakCallbacks
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  const UtteranceCtor =
    typeof SpeechSynthesisUtterance !== 'undefined'
      ? SpeechSynthesisUtterance
      : (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  if (typeof UtteranceCtor !== 'function') return false;

  stopPronunciationSpeech();
  const seq = speakSeq;
  const target = resolveSpeechTarget(item, char, uiLang);
  const synth = window.speechSynthesis;
  const utterance = new UtteranceCtor(target.text);
  utterance.lang = target.lang;
  utterance.rate = 0.9;
  try {
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const voice = pickBestVoice(voices, target.voiceLangPrefixes);
    if (voice) utterance.voice = voice;
  } catch { /* ignore */ }

  let finished = false;
  const finish = () => {
    if (finished || seq !== speakSeq) return;
    finished = true;
    if (activeTimer != null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    callbacks?.onEnd?.();
  };
  utterance.onstart = () => { if (seq === speakSeq) callbacks?.onStart?.(); };
  utterance.onend = finish;
  utterance.onerror = finish;
  activeTimer = setTimeout(finish, 2500);
  try {
    synth.speak(utterance);
    return true;
  } catch {
    finish();
    return false;
  }
}

const REGIONAL_TEXT_SPEECH_CONFIG: Readonly<
  Record<'cn' | 'tw' | 'hk' | 'jp' | 'kr', { lang: string; voiceLangPrefixes: string[] }>
> = {
  tw: { lang: 'zh-TW', voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant', 'zh'] },
  cn: { lang: 'zh-CN', voiceLangPrefixes: ['zh-cn', 'zh-hans-cn', 'zh-hans', 'zh'] },
  hk: { lang: 'zh-HK', voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'] },
  jp: { lang: 'ja-JP', voiceLangPrefixes: ['ja-jp', 'ja'] },
  kr: { lang: 'ko-KR', voiceLangPrefixes: ['ko-kr', 'ko'] },
};

export function speakRegionalText(
  region: 'cn' | 'tw' | 'hk' | 'jp' | 'kr',
  text: string,
  callbacks?: SpeakCallbacks
): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
  const UtteranceCtor =
    typeof SpeechSynthesisUtterance !== 'undefined'
      ? SpeechSynthesisUtterance
      : (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  if (typeof UtteranceCtor !== 'function') return false;

  const cfg = REGIONAL_TEXT_SPEECH_CONFIG[region];
  if (!cfg) return false;

  stopPronunciationSpeech();
  const seq = speakSeq;
  const synth = window.speechSynthesis;
  const utterance = new UtteranceCtor(trimmed);
  utterance.lang = cfg.lang;
  utterance.rate = 0.9;
  try {
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const voice = pickBestVoice(voices, cfg.voiceLangPrefixes);
    if (voice) utterance.voice = voice;
  } catch { /* ignore */ }

  let finished = false;
  const finish = () => {
    if (finished || seq !== speakSeq) return;
    finished = true;
    if (activeTimer != null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    callbacks?.onEnd?.();
  };
  utterance.onstart = () => { if (seq === speakSeq) callbacks?.onStart?.(); };
  utterance.onend = finish;
  utterance.onerror = finish;
  const timeoutMs = Math.max(4000, Math.min(12000, trimmed.length * 450));
  activeTimer = setTimeout(finish, timeoutMs);
  try {
    synth.speak(utterance);
    return true;
  } catch {
    finish();
    return false;
  }
}
