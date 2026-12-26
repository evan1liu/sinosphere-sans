/**
 * Curated everyday natural CJKV words & phrases + principled OCR sub-sequence slices
 * for freehand unboxed capture.
 *
 * - Full 5-language translations (`en`, `zh-TW`, `zh-CN`, `ja`, `ko`) — zero English leakage.
 * - Country flags on every prompt (`REGION_FLAG_MAP`).
 * - Weighted random writing orientation (`pickPhraseDirection`): strongly favors horizontal
 *   while still collecting vertical handwriting data where culturally natural.
 * - Principled contiguous OCR sub-sequence generation (e.g. 早安你好 -> 早安你 / 安你好)
 *   so OCR models cannot memorize a small closed set of fixed whole idioms [R268].
 */
import { REGION_FLAG_MAP } from '$lib/constants';
import type { LangCode, RegionId } from '$lib/types';

export type PhraseDir = 'h' | 'v';

export interface PhrasePrompt {
  id: string;
  phrase: string;
  region: RegionId;
  flags: string;
  dir?: PhraseDir;
  translations: Record<LangCode, string>;
  chars: string[];
  sourcePhrase?: string;
  isSlice?: boolean;
}

type TranslationTuple = readonly [en: string, zhTW: string, zhCN: string, ja: string, ko: string];
type PhraseSeed = readonly [id: string, phrase: string, region: RegionId, tr: TranslationTuple];

const SEEDS: ReadonlyArray<PhraseSeed> = [
  // Japan (jp)
  ['jp-chotto', 'ちょっと待って', 'jp', ['Wait a moment', '等一下', '等一下', 'ちょっと待って', '잠깐만 기다려 주세요']],
  ['jp-arigatou', 'ありがとう', 'jp', ['Thank you', '謝謝', '谢谢', 'ありがとう', '고마워요']],
  ['jp-ohayou', 'おはようございます', 'jp', ['Good morning', '早安', '早上好', 'おはようございます', '좋은 아침이에요']],
  ['jp-otsukare', 'お疲れ様', 'jp', ['Good work today', '辛苦了', '辛苦了', 'お疲れ様', '수고하셨어요']],
  ['jp-daijoubu', '大丈夫', 'jp', ['It is okay', '沒關係', '没关系', '大丈夫', '괜찮아요']],
  ['jp-sumimasen', 'すみません', 'jp', ['Excuse me', '不好意思', '不好意思', 'すみません', '죄송합니다']],
  ['jp-yoroshiku', 'よろしく', 'jp', ['Nice to meet you', '請多指教', '请多关照', 'よろしく', '잘 부탁해요']],
  ['jp-ganbatte', '頑張って', 'jp', ['Do your best', '加油', '加油', '頑張って', '힘내세요']],
  ['jp-konnichiwa', 'こんにちは', 'jp', ['Hello', '你好', '你好', 'こんにちは', '안녕하세요']],
  ['jp-oishii', '美味しい', 'jp', ['Delicious', '好吃', '好吃', '美味しい', '맛있어요']],
  ['jp-tanoshii', '楽しい', 'jp', ['Fun and joyful', '開心', '开心', '楽しい', '즐거워요']],
  ['jp-itadakimasu', 'いただきます', 'jp', ['Thank you for the meal', '開動了', '开动了', 'いただきます', '잘 먹겠습니다']],

  // Taiwan (tw)
  ['tw-jiayou', '台灣加油', 'tw', ['Go Taiwan', '台灣加油', '台湾加油', '台湾がんばれ', '대만 파이팅']],
  ['tw-weather', '今天天氣真好', 'tw', ['Nice weather today', '今天天氣真好', '今天天气真好', '今日はいい天気ですね', '오늘 날씨가 정말 좋네요']],
  ['tw-excuse', '請問一下', 'tw', ['Excuse me', '請問一下', '请问一下', 'ちょっとすみません', '실례지만 여쭤볼게요']],
  ['tw-little', '一點點', 'tw', ['Just a little bit', '一點點', '一点点', 'ほんの少し', '아주 조금']],
  ['tw-newyear', '新年快樂', 'tw', ['Happy New Year', '新年快樂', '新年快乐', 'あけましておめでとう', '새해 복 많이 받으세요']],
  ['tw-ai-quote', '「愛」字', 'tw', ['The character "love"', '「愛」字', '「爱」字', '「愛」という字', '「사랑 애」 글자']],
  ['tw-xiexie', '謝謝你', 'tw', ['Thank you', '謝謝你', '谢谢你', 'ありがとう', '고마워요']],
  ['tw-zheshi', '沒問題', 'tw', ['No problem', '沒問題', '没问题', '問題ないよ', '문제없어요']],
  ['tw-zaoan', '早安你好', 'tw', ['Good morning, hello', '早安你好', '早安你好', 'おはよう、こんにちは', '좋은 아침이에요, 안녕하세요']],
  ['tw-haochi', '真好吃', 'tw', ['Really delicious', '真好吃', '真好吃', 'とても美味しい', '정말 맛있어요']],
  ['tw-pingan', '平安健康', 'tw', ['Peace and health', '平安健康', '平安健康', '無事で健康に', '평안하고 건강하세요']],
  ['tw-manzou', '慢慢來', 'tw', ['Take your time', '慢慢來', '慢慢来', 'ゆっくりどうぞ', '천천히 하세요']],

  // Mainland China (cn)
  ['cn-pingan', '一路平安', 'cn', ['Safe travels', '一路平安', '一路平安', '道中ご無事で', '안전한 여행 되세요']],
  ['cn-xuexi', '好好学习', 'cn', ['Study hard', '好好學習', '好好学习', 'しっかり勉強して', '열심히 공부하세요']],
  ['cn-buhaoyisi', '不好意思', 'cn', ['Excuse me, sorry', '不好意思', '不好意思', 'すみません', '죄송해요']],
  ['cn-meiguanxi', '没关系', 'cn', ['No worries', '沒關係', '没关系', '大丈夫ですよ', '괜찮아요']],
  ['cn-shunli', '一切顺利', 'cn', ['May all go smoothly', '一切順利', '一切顺利', 'すべて順調に', '모든 일이 잘 풀리길']],
  ['cn-jiayou', '加油吧', 'cn', ['Keep it up', '加油吧', '加油吧', 'がんばろう', '힘내요']],
  ['cn-xiexie', '谢谢大家', 'cn', ['Thank you everyone', '謝謝大家', '谢谢大家', '皆さんありがとう', '여러분 감사합니다']],
  ['cn-xinku', '辛苦了', 'cn', ['Thanks for your hard work', '辛苦了', '辛苦了', 'お疲れ様でした', '수고하셨어요']],
  ['cn-mingtian', '明天见', 'cn', ['See you tomorrow', '明天見', '明天见', 'また明日', '내일 봐요']],
  ['cn-kaixin', '天天开心', 'cn', ['Be happy every day', '天天開心', '天天开心', '毎日楽しく', '매일 행복하세요']],
  ['cn-wanan', '晚安好梦', 'cn', ['Good night, sweet dreams', '晚安好夢', '晚安好梦', 'おやすみ、いい夢を', '잘 자요, 좋은 꿈 꿔요']],
  ['cn-henhao', '非常好', 'cn', ['Very good', '非常好', '非常好', 'とても良い', '아주 좋아요']],

  // Korea (kr)
  ['kr-sarang', '사랑해요', 'kr', ['I love you', '我愛你', '我爱你', '愛しています', '사랑해요']],
  ['kr-gamsa', '감사합니다', 'kr', ['Thank you very much', '非常感謝', '非常感谢', 'ありがとうございます', '감사합니다']],
  ['kr-annyeong', '안녕하세요', 'kr', ['Hello', '你好', '你好', 'こんにちは', '안녕하세요']],
  ['kr-gwaenchan', '괜찮아요', 'kr', ['It is okay', '沒關係', '没关系', '大丈夫です', '괜찮아요']],
  ['kr-hwaiting', '화이팅', 'kr', ['You can do it', '加油', '加油', 'ファイト', '화이팅']],
  ['kr-gomawo', '고마워요', 'kr', ['Thanks', '謝謝', '谢谢', 'ありがとう', '고마워요']],
  ['kr-bogo', '보고싶어', 'kr', ['I miss you', '好想你', '好想你', '会いたいよ', '보고싶어']],
  ['kr-jalja', '잘자요', 'kr', ['Good night', '晚安', '晚安', 'おやすみ', '잘자요']],
  ['kr-matitda', '맛있어요', 'kr', ['It is delicious', '好好吃', '好好吃', '美味しいです', '맛있어요']],
  ['kr-johayo', '좋아요', 'kr', ['I like it', '很喜歡', '很喜欢', 'いいですね', '좋아요']],
  ['kr-sugo', '수고했어요', 'kr', ['Well done today', '辛苦了', '辛苦了', 'お疲れ様でした', '수고했어요']],
  ['kr-haengbok', '행복하세요', 'kr', ['Be happy', '祝你幸福', '祝你幸福', 'お幸せに', '행복하세요']],

  // Hong Kong (hk)
  ['hk-doje', '多謝晒', 'hk', ['Thank you so much', '非常感謝', '非常感谢', '本当にありがとう', '정말 감사합니다']],
  ['hk-yumcha', '飲茶未', 'hk', ['Had dim sum yet?', '去飲茶了嗎', '去喝早茶了吗', '飲茶はもう行った？', '얌차 드셨어요?']],
  ['hk-mgoi', '唔該晒', 'hk', ['Thanks for your help', '麻煩你了', '麻烦你了', '助かりました', '도와주셔서 고마워요']],
  ['hk-jousan', '早晨呀', 'hk', ['Good morning', '早安呀', '早上好呀', 'おはようございます', '좋은 아침이에요']],
  ['hk-haocheng', '好正呀', 'hk', ['So awesome', '超讚的', '超赞的', '最高だね', '정말 최고예요']],
  ['hk-ganyau', '一齊加油', 'hk', ['Let us cheer on together', '一起加油', '一起加油', '一緒にがんばろう', '함께 힘내요']],
  ['hk-mouman', '冇問題', 'hk', ['No problem', '沒問題', '没问题', '問題なし', '문제없어요']],
  ['hk-hoisam', '開心啲', 'hk', ['Cheer up', '開心一點', '开心一点', '元気を出して', '기운 내세요']],
  ['hk-manman', '慢慢行', 'hk', ['Walk safely, take care', '慢慢走', '慢慢走', '気をつけて帰ってね', '조심히 가세요']],
  ['hk-siksaai', '食飯未', 'hk', ['Have you eaten yet?', '吃飯了嗎', '吃饭了吗', 'ご飯は食べた？', '식사하셨어요?']],
  ['hk-geng', '好犀利', 'hk', ['So impressive', '好厲害', '好厉害', 'すごいね', '정말 대단해요']],
];

function buildTranslations(tr: TranslationTuple): Record<LangCode, string> {
  return Object.freeze({
    en: tr[0],
    'zh-TW': tr[1],
    'zh-CN': tr[2],
    ja: tr[3],
    ko: tr[4],
  });
}

export const PHRASE_CATALOG: ReadonlyArray<PhrasePrompt> = Object.freeze(
  SEEDS.map(([id, phrase, region, tr]) =>
    Object.freeze({
      id,
      phrase,
      region,
      flags: REGION_FLAG_MAP[region] || '🌐',
      translations: buildTranslations(tr),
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

const STRIP_PUNCT_RE = /[\s,，.。!！?？「」『』“”"'()（）・·]/g;

/**
 * Resolves the localized translation for a phrase prompt in the user's chosen language.
 * Omits redundant repetition when the translation text equals the prompt itself.
 */
export function getPhraseTranslation(prompt: PhrasePrompt | null | undefined, lang: LangCode): string {
  if (!prompt?.translations) return '';
  const text = prompt.translations[lang] || '';
  if (!text) return '';
  if (prompt.isSlice) return text;
  const normPrompt = prompt.phrase.replace(STRIP_PUNCT_RE, '');
  const normTrans = text.replace(STRIP_PUNCT_RE, '');
  if (normPrompt && normTrans && normPrompt === normTrans) return '';
  return text;
}

/**
 * Randomly assigns horizontal vs vertical writing direction, strongly weighted toward
 * horizontal (modern dominant flow) while retaining vertical capture for Hanzi/JP/Bopomofo.
 */
export function pickPhraseDirection(region: RegionId, rng: () => number = Math.random): PhraseDir {
  const horizontalProb = region === 'kr' ? 0.94 : 0.82;
  const r = Math.min(0.9999999, Math.max(0, rng()));
  return r < horizontalProb ? 'h' : 'v';
}

/**
 * Principled contiguous OCR sub-sequence slices from any phrase of length >= 4
 * (e.g. 早安你好 -> 早安你, 安你好, 早安, 你好) so OCR data covers arbitrary
 * multi-character spans rather than memorizing a small closed list of full idioms [R268].
 */
export function deriveOcrSlices(prompt: PhrasePrompt): PhrasePrompt[] {
  const chars = prompt.chars;
  if (chars.length < 4) return [];
  const seen = new Set<string>([prompt.phrase]);
  const out: PhrasePrompt[] = [];
  const candidates: Array<[number, number]> = [
    [0, 3],
    [chars.length - 3, chars.length],
    [0, 2],
    [chars.length - 2, chars.length],
  ];
  if (chars.length >= 5) {
    candidates.push([0, 4], [chars.length - 4, chars.length]);
  }
  for (const [start, end] of candidates) {
    if (start < 0 || end > chars.length || end - start < 2 || end - start > 4) continue;
    const subChars = chars.slice(start, end);
    const subText = subChars.join('');
    if (seen.has(subText)) continue;
    // Skip awkward single-bracket fragments like 「愛 or 愛」
    const openB = (subText.match(/[「『]/g) || []).length;
    const closeB = (subText.match(/[」』]/g) || []).length;
    if (openB !== closeB) continue;
    seen.add(subText);
    out.push(
      Object.freeze({
        id: `${prompt.id}__${start}_${end}`,
        phrase: subText,
        region: prompt.region,
        flags: prompt.flags,
        translations: prompt.translations,
        chars: Object.freeze(subChars) as unknown as string[],
        sourcePhrase: prompt.phrase,
        isSlice: true,
      })
    );
  }
  return out;
}

/**
 * Selects a round of natural phrases with smooth rising-floor preference for
 * lower-count regional items and weighted random horizontal/vertical orientation.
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
    const chosen = available[pickIdx].prompt;
    picked.push({ ...chosen, dir: pickPhraseDirection(chosen.region, rng) });
    available.splice(pickIdx, 1);
  }
  return picked;
}

/**
 * Picks a single 2–4 character freehand prompt for integration directly inside the
 * unified 10-character Start Drawing round.
 *
 * - Mixes complete natural 2–4 char phrases (~65%) with contiguous 2–3 char OCR slices (~35%,
 *   e.g. 早安你好 -> 早安你) so OCR data spans arbitrary word boundaries [R268].
 * - Favors the user's region (~75%) while mixing neighbor Sinosphere phrases (~25%).
 * - Assigns weighted random horizontal/vertical orientation.
 */
export function pickGamePhrase(
  region: RegionId,
  countsByPhrase: Record<string, number> = {},
  seenPhrases: ReadonlyArray<string> = [],
  rng: () => number = Math.random
): PhrasePrompt {
  const seen = new Set(seenPhrases.map((s) => String(s || '').trim()).filter(Boolean));
  const useSlice = rng() < 0.35;

  const fullCandidates = PHRASE_CATALOG.filter((p) => p.chars.length >= 2 && p.chars.length <= 4);
  const sliceCandidates = PHRASE_CATALOG.flatMap((p) => deriveOcrSlices(p));
  const primaryPool = useSlice && sliceCandidates.length > 0 ? sliceCandidates : fullCandidates;
  const unseen = primaryPool.filter((p) => !seen.has(p.phrase) && !seen.has(p.id));
  const pool = unseen.length > 0 ? unseen : primaryPool;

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

  // ~75% own-region, ~25% cross-region for regional users; balanced for 'other'
  const pickOwnRegion = region !== 'other' && rng() < 0.75;
  const regionFiltered =
    region === 'other'
      ? pool
      : pool.filter((p) => (pickOwnRegion ? p.region === region : p.region !== region));
  const finalPool = regionFiltered.length > 0 ? regionFiltered : pool;

  const scored = finalPool.map((p) => {
    const excess = Math.max(0, countOf(p) - minCount);
    const risingFloor = 1 / Math.pow(1 + excess * 0.9, 1.55);
    return { prompt: p, weight: risingFloor };
  });

  let totalW = 0;
  for (const item of scored) totalW += item.weight;
  let pickIdx = 0;
  if (totalW > 0) {
    let r = Math.min(0.9999999, Math.max(0, rng())) * totalW;
    for (let j = 0; j < scored.length; j++) {
      r -= scored[j].weight;
      if (r <= 0) {
        pickIdx = j;
        break;
      }
    }
  }
  const chosen = scored[pickIdx].prompt;
  return { ...chosen, dir: pickPhraseDirection(chosen.region, rng) };
}
