/**
 * Curated everyday natural CJKV words & phrases for freehand unboxed capture (#2870).
 * Rising-floor prompt selection smoothly favors lower-count regional phrases (no hard cutoffs).
 */
import type { RegionId } from '$lib/types';

export interface PhrasePrompt {
  id: string;
  phrase: string;
  region: RegionId;
  reading: string;
  hint: string;
  chars: string[];
}

type PhraseSeed = readonly [id: string, phrase: string, region: RegionId, reading: string, hint: string];

const SEEDS: ReadonlyArray<PhraseSeed> = [
  // Japan (jp) — kana/kanji rhythm, small sokuon/yōon & optical tucking
  ['jp-chotto', 'ちょっと待って', 'jp', 'chotto matte', 'Small ょ/っ tuck naturally into neighboring kanji'],
  ['jp-arigatou', 'ありがとう', 'jp', 'arigatō', 'Flowing hiragana cursive balance'],
  ['jp-ohayou', 'おはようございます', 'jp', 'ohayō gozaimasu', 'Natural morning greeting rhythm'],
  ['jp-otsukare', 'お疲れ様', 'jp', 'otsukaresama', 'Mixed hiragana-kanji size harmony'],
  ['jp-daijoubu', '大丈夫', 'jp', 'daijōbu', 'Three-kanji tight optical kerning'],
  ['jp-sumimasen', 'すみません', 'jp', 'sumimasen', 'Continuous 5-kana horizontal flow'],
  ['jp-yoroshiku', 'よろしく', 'jp', 'yoroshiku', 'Everyday polite sign-off'],
  ['jp-ganbatte', '頑張って', 'jp', 'ganbatte', 'Dense kanji beside small っ and て'],
  ['jp-konnichiwa', 'こんにちは', 'jp', 'konnichiwa', 'Open hiragana baseline sway'],
  ['jp-oishii', '美味しい', 'jp', 'oishii', 'Kanji-kana transition spacing'],
  ['jp-tanoshii', '楽しい', 'jp', 'tanoshii', 'Compact 3-char emotional adjective'],
  ['jp-itadakimasu', 'いただきます', 'jp', 'itadakimasu', 'Six-kana dining phrase'],

  // Taiwan (tw) — Traditional Hanzi, bracket kerning & everyday phrasing
  ['tw-jiayou', '台灣加油', 'tw', 'Táiwān jiāyóu', 'Four-char cheering phrase with dense/open mix'],
  ['tw-weather', '今天天氣真好', 'tw', 'jīntiān tiānqì zhēn hǎo', 'Six-char everyday sentence cadence'],
  ['tw-excuse', '請問一下', 'tw', 'qǐngwèn yīxià', 'Dense 請 beside slim 一'],
  ['tw-little', '一點點', 'tw', 'yīdiǎndiǎn', 'Extreme width contrast: 一 next to 點'],
  ['tw-newyear', '新年快樂', 'tw', 'xīnnián kuàilè', 'Classic 4-char festive wish'],
  ['tw-ai-quote', '「愛」字', 'tw', '“ài” zì', 'Corner brackets hugging a full kanji'],
  ['tw-xiexie', '謝謝你', 'tw', 'xièxie nǐ', 'Repeated dense character rhythm'],
  ['tw-zheshi', '沒問題', 'tw', 'méi wèntí', 'Everyday reassurance triad'],
  ['tw-zaoan', '早安你好', 'tw', 'zǎoān nǐhǎo', 'Warm morning greeting'],
  ['tw-haochi', '真好吃', 'tw', 'zhēn hǎochī', 'Compact 3-char food compliment'],
  ['tw-pingan', '平安健康', 'tw', 'píngān jiànkāng', 'Traditional blessing idiom'],
  ['tw-manzou', '慢慢來', 'tw', 'mànmàn lái', 'Doubled kanji natural drift'],

  // Mainland China (cn) — Simplified Hanzi everyday phrases & chengyu
  ['cn-pingan', '一路平安', 'cn', 'yīlù píngān', 'Slim 一 transitions directly into 路'],
  ['cn-xuexi', '好好学习', 'cn', 'hǎohǎo xuéxí', 'Balanced 4-char motivational phrase'],
  ['cn-buhaoyisi', '不好意思', 'cn', 'bù hǎoyìsi', 'Natural conversational apology'],
  ['cn-meiguanxi', '没关系', 'cn', 'méi guānxi', 'Compact 3-char reassuring reply'],
  ['cn-shunli', '一切顺利', 'cn', 'yīqiè shùnlì', 'Horizontal 一 opening a 4-char wish'],
  ['cn-jiayou', '加油吧', 'cn', 'jiāyóu ba', 'Short encouraging exclamation'],
  ['cn-xiexie', '谢谢大家', 'cn', 'xièxie dàjiā', 'Dense 谢 contrasted with open 大'],
  ['cn-xinku', '辛苦了', 'cn', 'xīnkǔ le', 'Kanji paired with slim final 了'],
  ['cn-mingtian', '明天见', 'cn', 'míngtiān jiàn', 'Casual farewell cadence'],
  ['cn-kaixin', '天天开心', 'cn', 'tiāntiān kāixīn', 'Symmetric repeated strokes'],
  ['cn-wanan', '晚安好梦', 'cn', 'wǎnān hǎomèng', 'Calm evening 4-char phrase'],
  ['cn-henhao', '非常好', 'cn', 'fēicháng hǎo', 'Three-char emphatic praise'],

  // Korea (kr) — Hangul syllable blocks & vowel/batchim visual packing
  ['kr-sarang', '사랑해요', 'kr', 'saranghaeyo', 'Round ㅇ blocks paired with tall vowels'],
  ['kr-gamsa', '감사합니다', 'kr', 'gamsahamnida', 'Five-syllable formal gratitude'],
  ['kr-annyeong', '안녕하세요', 'kr', 'annyeonghaseyo', 'Dense batchim beside open syllables'],
  ['kr-gwaenchan', '괜찮아요', 'kr', 'gwaenchanayo', 'Complex compound vowels & soft endings'],
  ['kr-hwaiting', '화이팅', 'kr', 'hwaiting', 'Three-block cheering expression'],
  ['kr-gomawo', '고마워요', 'kr', 'gomawoyo', 'Friendly everyday thanks'],
  ['kr-bogo', '보고싶어', 'kr', 'bogosipeo', 'Open-to-dense Hangul rhythm'],
  ['kr-jalja', '잘자요', 'kr', 'jaljayo', 'Short goodnight greeting'],
  ['kr-matitda', '맛있어요', 'kr', 'masisseoyo', 'Double-consonant block spacing'],
  ['kr-johayo', '좋아요', 'kr', 'johayo', 'Compact 3-syllable approval'],
  ['kr-sugo', '수고했어요', 'kr', 'sugohaesseoyo', 'Five-syllable encouragement'],
  ['kr-haengbok', '행복하세요', 'kr', 'haengbokhaseyo', 'Warm blessing with mixed heights'],

  // Hong Kong (hk) — Cantonese everyday expressions & Traditional forms
  ['hk-doje', '多謝晒', 'hk', 'do1 ze6 saai3', 'Classic Cantonese heartfelt thanks'],
  ['hk-yumcha', '飲茶未', 'hk', 'jam2 caa4 mei6', 'Iconic greeting across dense & slim forms'],
  ['hk-mgoi', '唔該晒', 'hk', 'm4 goi1 saai3', 'Everyday polite Cantonese phrase'],
  ['hk-jousan', '早晨呀', 'hk', 'zou2 san4 aa3', 'Lively Hong Kong morning hello'],
  ['hk-haocheng', '好正呀', 'hk', 'hou2 zeng3 aa3', 'Casual praise with mouth-radical flow'],
  ['hk-ganyau', '一齊加油', 'hk', 'jat1 cai4 gaa1 jau4', 'Slim 一 opening a 4-char rally'],
  ['hk-mouman', '冇問題', 'hk', 'mou5 man6 tai4', 'Cantonese colloquial reassurance'],
  ['hk-hoisam', '開心啲', 'hk', 'hoi1 sam1 di1', 'Three-char cheerful wish'],
  ['hk-manman', '慢慢行', 'hk', 'maan6 maan6 haang4', 'Gentle farewell cadence'],
  ['hk-siksaai', '食飯未', 'hk', 'sik6 faan6 mei6', 'Classic Cantonese care greeting'],
  ['hk-geng', '好犀利', 'hk', 'hou2 sai1 lei6', 'Natural 3-char admiration'],
];

export const PHRASE_CATALOG: ReadonlyArray<PhrasePrompt> = Object.freeze(
  SEEDS.map(([id, phrase, region, reading, hint]) =>
    Object.freeze({
      id,
      phrase,
      region,
      reading,
      hint,
      chars: Object.freeze(Array.from(phrase).filter((ch) => !/\s/.test(ch))) as unknown as string[],
    })
  )
);

const BY_PHRASE = new Map<string, PhrasePrompt>();
const BY_ID = new Map<string, PhrasePrompt>();
for (const p of PHRASE_CATALOG) {
  BY_PHRASE.set(p.phrase, p);
  BY_ID.set(p.id, p);
}

export function lookupPhrasePrompt(phrase: string): PhrasePrompt | null {
  const key = String(phrase || '').trim();
  if (!key) return null;
  return BY_PHRASE.get(key) ?? BY_ID.get(key) ?? null;
}

/**
 * Selects a round of natural phrases with smooth rising-floor preference for
 * lower-count regional items (no rigid step cutoffs).
 */
export function pickPhraseRound(
  region: RegionId,
  count = 3,
  countsByPhrase: Record<string, number> = {},
  seenPhrases: ReadonlyArray<string> = [],
  rng: () => number = Math.random
): PhrasePrompt[] {
  const target = Math.max(1, Math.min(PHRASE_CATALOG.length, Math.round(count) || 3));
  const seen = new Set(seenPhrases.map((s) => String(s || '').trim()).filter(Boolean));
  const unseen = PHRASE_CATALOG.filter((p) => !seen.has(p.phrase) && !seen.has(p.id));
  const pool = unseen.length >= target ? unseen.slice() : PHRASE_CATALOG.slice();

  const countOf = (p: PhrasePrompt): number => {
    const v = countsByPhrase?.[p.phrase];
    return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
  };

  let minCount = Infinity;
  for (const p of pool) {
    const c = countOf(p);
    if (c < minCount) minCount = c;
  }
  if (!Number.isFinite(minCount)) minCount = 0;

  const scored = pool.map((p) => {
    const regionalAffinity = region === 'other' ? 1.0 : p.region === region ? 25.0 : 0.05;
    const excess = Math.max(0, countOf(p) - minCount);
    const risingFloor = 1 / Math.pow(1 + excess * 0.9, 1.55);
    return { prompt: p, weight: regionalAffinity * risingFloor };
  });

  const picked: PhrasePrompt[] = [];
  const available = scored.slice();
  for (let i = 0; i < target && available.length > 0; i++) {
    let totalW = 0;
    for (const item of available) totalW += item.weight;
    let pickIdx = 0;
    if (totalW > 0) {
      let r = Math.min(0.9999999, Math.max(0, rng())) * totalW;
      for (let j = 0; j < available.length; j++) {
        r -= available[j].weight;
        if (r <= 0) {
          pickIdx = j;
          break;
        }
      }
    }
    picked.push(available[pickIdx].prompt);
    available.splice(pickIdx, 1);
  }
  return picked;
}
