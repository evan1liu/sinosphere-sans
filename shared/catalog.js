/**
 * Sinosphere Sans — Unified East Asian Character Catalog
 *
 * Combines all four Sinosphere writing traditions into one living typeface:
 *   1. tw_hk — Taiwan & Hong Kong (Traditional Hanzi 繁體字 + full 37 Bopomofo 注音符號)
 *   2. cn    — China (Simplified Hanzi 简体汉字)
 *   3. jp    — Japan (Kanji 漢字 + full 46 Hiragana 平仮名 + full 46 Katakana 片仮名)
 *   4. kr    — Korea (full 24 Hangul Jamo 한글 자모 + core Hangul syllables + Hanja 한자)
 *
 * Characters are prioritized with the most common, iconic Sinosphere characters first,
 * and every glyph carries explicit region flags (🇹🇼 🇭🇰 🇨🇳 🇯🇵 🇰🇷) and origin metadata.
 */

import {
  EXTRA_HANZI_CHUNKS,
  EXTRA_READING_VOCAB,
  EXTRA_TOP_READINGS,
  KS_X_1001_HANGUL_BITSET_B64,
  TOP_HANGUL_SYLLABLES,
} from './catalogExtra.js';

export const FLAG_POPULATION_ORDER = ['🇨🇳', '🇯🇵', '🇰🇷', '🇹🇼', '🇭🇰'];
const FLAG_RANK = Object.fromEntries(FLAG_POPULATION_ORDER.map((f, i) => [f, i]));
const FLAG_TO_GROUP = {
  '🇨🇳': 'cn',
  '🇯🇵': 'jp',
  '🇰🇷': 'kr',
  '🇹🇼': 'tw',
  '🇭🇰': 'hk',
};

/**
 * Sorts any string of regional indicator flag emojis strictly by population:
 * 🇨🇳 China (~1.41B) > 🇯🇵 Japan (~123M) > 🇰🇷 Korea (~51.7M) > 🇹🇼 Taiwan (~23.4M) > 🇭🇰 Hong Kong (~7.5M)
 */
export function sortFlagsByPopulation(flagStr) {
  const matches = String(flagStr || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu);
  if (!matches || matches.length <= 1) return flagStr || '';
  const unique = Array.from(new Set(matches));
  unique.sort((a, b) => (FLAG_RANK[a] ?? 99) - (FLAG_RANK[b] ?? 99));
  return unique.join('');
}

function deriveGroupsFromFlags(sortedFlagStr, fallbackGroups = []) {
  const matches = String(sortedFlagStr || '').match(/[\u{1F1E6}-\u{1F1FF}]{2}/gu) || [];
  const derived = matches.map((f) => FLAG_TO_GROUP[f]).filter(Boolean);
  return derived.length > 0 ? derived : fallbackGroups;
}

export const GROUPS = [
  {
    id: 'all',
    flags: '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰',
    shortLabel: 'All',
    nativeLabel: '全部',
    label: 'All Sinosphere',
    description: 'Every script combined into one shared typeface',
  },
  {
    id: 'cn',
    flags: '🇨🇳',
    shortLabel: 'China',
    nativeLabel: '简体汉字',
    label: 'China',
    description: 'Simplified Hanzi & shared characters',
  },
  {
    id: 'jp',
    flags: '🇯🇵',
    shortLabel: 'Japan',
    nativeLabel: '漢字 · 仮名',
    label: 'Japan',
    description: 'Kanji, Shinjitai, Hiragana & Katakana',
  },
  {
    id: 'kr',
    flags: '🇰🇷',
    shortLabel: 'Korea',
    nativeLabel: '한글 · 한자',
    label: 'Korea',
    description: 'All 11,172 Hangul syllables, 51 Jamo & Hanja',
  },
  {
    id: 'tw',
    flags: '🇹🇼',
    shortLabel: 'Taiwan',
    nativeLabel: '繁體 · 注音',
    label: 'Taiwan',
    description: 'Traditional Hanzi & Bopomofo (Zhuyin)',
  },
  {
    id: 'hk',
    flags: '🇭🇰',
    shortLabel: 'Hong Kong',
    nativeLabel: '繁體漢字',
    label: 'Hong Kong',
    description: 'Traditional Hanzi & shared characters',
  },
];

export const REGION_OPTIONS = [
  { id: 'cn', flags: '🇨🇳', label: 'China', native: '中国' },
  { id: 'jp', flags: '🇯🇵', label: 'Japan', native: '日本' },
  { id: 'kr', flags: '🇰🇷', label: 'Korea', native: '한국' },
  { id: 'tw', flags: '🇹🇼', label: 'Taiwan', native: '臺灣' },
  { id: 'hk', flags: '🇭🇰', label: 'Hong Kong', native: '香港' },
  { id: 'other', flags: '🌐', label: 'Global', native: 'Global' },
];

export const SCRIPT_LABELS = {
  hanzi_shared: { en: 'Shared Hanzi / Kanji / Hanja', zhTW: '漢字圈通用', zhCN: '汉字圈通用', ja: '漢字圏共通', ko: '한자권 공통' },
  hanzi_trad: { en: 'Traditional Hanzi', zhTW: '繁體漢字', zhCN: '繁体汉字', ja: '繁体字・正字体', ko: '번체 한자' },
  hanzi_simp: { en: 'Simplified Hanzi', zhTW: '簡體漢字', zhCN: '简体汉字', ja: '簡体字', ko: '간체 한자' },
  kanji_jp: { en: 'Japanese Kanji / Shinjitai', zhTW: '日本新字體／國字', zhCN: '日本新字体／国字', ja: '新字体・国字', ko: '일본 신자체' },
  bopomofo: { en: 'Bopomofo (Zhuyin)', zhTW: '臺灣注音符號', zhCN: '台湾注音符号', ja: '注音符号', ko: '주음부호' },
  hiragana: { en: 'Hiragana', zhTW: '日文平假名', zhCN: '日文平假名', ja: '平仮名', ko: '히라가나' },
  katakana: { en: 'Katakana', zhTW: '日文片假名', zhCN: '日文片假名', ja: '片仮名', ko: '가타카나' },
  hangul_jamo: { en: 'Hangul Jamo', zhTW: '韓文字母', zhCN: '韩文字母', ja: 'ハングル字母', ko: '한글 자모' },
  hangul_syllable: { en: 'Hangul Syllable', zhTW: '韓文音節字', zhCN: '韩文音节字', ja: 'ハングル音節', ko: '한글 음절' },
  punctuation: { en: 'Sinosphere Punctuation', zhTW: '漢字圈標點', zhCN: '汉字圈标点', ja: '約物・記号', ko: '동아시아 문장부호' },
};

export function charToGlyphId(ch) {
  const cp = ch.codePointAt(0);
  return 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
}

function makeGlyph({
  char,
  flags,
  groups,
  scriptType,
  originNote,
  reading,
  meaning,
  cognates = [],
  strokeOrderNote = '',
  priority = 50,
  tier = 1,
}) {
  const sortedFlags = sortFlagsByPopulation(flags);
  return {
    id: charToGlyphId(char),
    char,
    flags: sortedFlags,
    groups: deriveGroupsFromFlags(sortedFlags, groups),
    scriptType,
    originNote,
    reading,
    meaning,
    cognates,
    strokeOrderNote,
    priority,
    tier,
  };
}

// ---------------------------------------------------------------------------
// 1. TIER-1 COMMON & ICONIC HANZI / KANJI / HANJA (Prioritized first!)
// ---------------------------------------------------------------------------
const CORE_COMMON_HANZI = [
  // Iconic everyday & culturally celebrated characters with famous stroke orders
  ['愛', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); also Korean Hanja', 'ài / ai / ae', 'love', ['爱'], 'Heart (心) inside 爫 + 冖 + 夂; check how hands order the three dots of 心.', 1],
  ['爱', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi, 1956 reform)', 'ài', 'love', ['愛'], 'Simplified with 友 at the bottom instead of 心 + 夂.', 2],
  ['必', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'bì / hitsu / pil', 'must / certain', [], 'Famous Sinosphere stroke-order divide: China starts with top dot → curve → diagonal, Taiwan starts with top dot → diagonal → curve, Japan starts with curve first!', 3],
  ['山', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shān / yama / san', 'mountain', [], 'Standard order starts with the center vertical stroke, though many hands draw left-to-right.', 4],
  ['水', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shuǐ / mizu / su', 'water', [], 'Center hook first, then left flick, then right falling strokes.', 5],
  ['火', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'huǒ / hi / hwa', 'fire', [], 'Most traditions write left dot → right dot → center curve → right stroke; some write outer 人 first.', 6],
  ['心', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'xīn / kokoro / sim', 'heart / mind', [], 'Left dot, curved hook, top dot, right dot — fast writers often swap the final two dots.', 7],
  ['人', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'rén / hito / in', 'person', [], 'Left falling stroke (丿) first, then right support (㇏).', 8],
  ['永', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yǒng / ei / yeong', 'eternity', [], 'The Eight Principles of Yong (永字八法) — contains all eight fundamental calligraphic strokes.', 9],
  ['龍', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'lóng / yong', 'dragon', ['竜', '龙'], 'Traditional 16-stroke dragon; right side has varied hook orders across hands.', 10],
  ['竜', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji)', 'ryū / tatsu', 'dragon', ['龍', '龙'], 'Japanese simplified form of 龍, keeping the sweeping base hook.', 11],
  ['龙', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'lóng', 'dragon', ['龍', '竜'], 'Five-stroke simplified form; dot at top-right is drawn last.', 12],
  ['國', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'guó / guk', 'country / nation', ['国'], 'Outer frame opens first, interior 或 completes, bottom bar closes last.', 13],
  ['国', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'guó / kuni', 'country / nation', ['國'], 'Shared simplification using 玉 (jade) inside the enclosure 囗.', 14],
  ['風', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); also Korean Hanja', 'fēng / kaze / pung', 'wind', ['风'], 'Outer 几 sweeps first, followed by interior 虫.', 15],
  ['风', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'fēng', 'wind', ['風'], 'Four strokes: left curve, sweeping hook, cross strokes inside.', 16],
  ['右', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yòu / migi / u', 'right', ['左'], 'Classic Japan vs. China/Taiwan divergence: Japan writes 丿 first then 一; China & Taiwan write 一 first then 丿!', 17],
  ['左', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'zuǒ / hidari / jwa', 'left', ['右'], 'Usually 一 then 丿 across regions, contrasting with Japanese 右.', 18],
  ['方', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'fāng / kata / bang', 'direction / square', [], 'Another classic split: Taiwan & Japan draw the curved hook before 丿; Mainland China draws 丿 or hook depending on schooling.', 19],
  ['王', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'wáng / ō / wang', 'king', [], 'China/Taiwan write top 一 → middle 一 → vertical 丨 → bottom 一; Japan writes top 一 → vertical 丨 → middle 一 → bottom 一!', 20],
  ['田', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'tián / ta / jeon', 'field', [], 'China/Taiwan draw vertical 丨 before horizontal 一 inside; Japan draws horizontal 一 before vertical 丨!', 21],
  ['天', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'tiān / ten / cheon', 'heaven / sky', [], 'Two horizontals top-to-bottom, then 人.', 22],
  ['地', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'dì / chi / ji', 'earth / ground', [], 'Earth radical 土 on the left, 也 on the right.', 23],
  ['日', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'rì / hi / il', 'sun / day', [], 'Left vertical, top-right corner, inner bar, bottom close.', 24],
  ['月', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yuè / tsuki / wol', 'moon / month', [], 'Left curve, right hook, two inner bars.', 25],
  ['木', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'mù / ki / mok', 'tree / wood', [], 'Horizontal, vertical, left sweep, right sweep.', 26],
  ['金', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'jīn / kane / geum', 'gold / metal', [], 'Roof 人 first, then 王 core, two side dots, base bar.', 27],
  ['土', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'tǔ / tsuchi / to', 'soil / earth', [], 'Short horizontal, vertical, wide base horizontal.', 28],
  ['中', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'zhōng / naka / jung', 'center / middle', [], 'Draw 口 first, then pierce cleanly down the middle with 丨 last.', 29],
  ['文', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'wén / bun / mun', 'script / culture', [], 'Top dot, horizontal, left sweep, right sweep.', 30],
  ['字', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'zì / ji / ja', 'character / letter', [], 'Roof 宀 then 子 underneath.', 31],
  ['道', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'dào / michi / do', 'way / path', [], 'Inner 首 is written first; the walking radical 辶 wraps underneath last.', 32],
  ['和', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'hé / wa / hwa', 'harmony / peace', [], 'Grain radical 禾 on the left, mouth 口 on the right.', 33],
  ['花', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'huā / hana / hwa', 'flower', [], 'Grass top 艹 (3 or 4 strokes depending on region), then 化.', 34],
  ['雨', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yǔ / ame / u', 'rain', [], 'Top bar, frame, central drop stem, then four raindrops.', 35],
  ['雪', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'xuě / yuki / seol', 'snow', [], 'Rain radical 雨 above 彐.', 36],
  ['春', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'chūn / haru / chun', 'spring', [], 'Three horizontals, sweeping 人 across them, sun 日 underneath.', 37],
  ['夏', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'xià / natsu / ha', 'summer', [], 'Top bar, 自 core, 夂 base.', 38],
  ['秋', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'qiū / aki / chu', 'autumn', [], 'Grain 禾 on left, fire 火 on right.', 39],
  ['冬', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'dōng / fuyu / dong', 'winter', [], 'Top 夂 followed by two ice dots at the bottom.', 40],
  ['大', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'dà / ō / dae', 'big / great', [], 'Horizontal 一, then left sweep 丿, then right sweep ㇏.', 41],
  ['小', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'xiǎo / chii / so', 'small', [], 'Center hook first, then left dot, then right dot.', 42],
  ['口', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'kǒu / kuchi / gu', 'mouth', [], 'Three strokes: left vertical, top-right corner, bottom close.', 43],
  ['手', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shǒu / te / su', 'hand', [], 'Top flick, two horizontals, central vertical hook last.', 44],
  ['目', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'mù / me / mok', 'eye', [], 'Outer frame, two interior horizontals, closing base.', 45],
  ['耳', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'ěr / mimi / i', 'ear', [], 'Top bar, left vertical, two inner bars, rising base, long right vertical.', 46],
  ['力', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'lì / chikara / ryeok', 'strength / power', [], 'Two strokes: horizontal-turn-hook first, then sweeping 丿.', 47],
  ['本', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'běn / hon / bon', 'root / book / origin', [], 'Write 木 first, then add the short root bar near the bottom.', 48],
  ['生', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shēng / i / saeng', 'life / birth', [], 'Left flick, two horizontals, vertical, wide base.', 49],
  ['年', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'nián / toshi / nyeon', 'year', [], 'China/Taiwan end with the central vertical; some Japanese hands differ on the inner box.', 50],
  ['今', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'jīn / ima / geum', 'now / today', [], 'Roof 人, inner dot or short bar, angled hook.', 51],
  ['明', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'míng / aka / myeong', 'bright / tomorrow', [], 'Sun 日 + moon 月 side by side.', 52],
  ['友', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yǒu / tomo / u', 'friend', [], 'Horizontal, sweeping left, then 又.', 53],
  ['家', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'jiā / ie / ga', 'home / family', [], 'Roof 宀 over 豕.', 54],
  ['星', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'xīng / hoshi / seong', 'star', [], 'Sun 日 above 生.', 55],
  ['光', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'guāng / hikari / gwang', 'light', [], 'Center vertical first, side dots, horizontal bar, legs 儿.', 56],
  ['海', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'hǎi / umi / hae', 'sea / ocean', [], 'Water radical 氵 on left, 每 on right.', 57],
  ['空', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'kōng / sora / gong', 'sky / empty', [], 'Cave 穴 above 工.', 58],
  ['川', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'chuān / kawa / cheon', 'river', [], 'Three vertical strokes left to right.', 59],
  ['石', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shí / ishi / seok', 'stone', [], 'Top horizontal, diagonal sweep, 口 tucked underneath.', 60],
  ['竹', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'zhú / take / juk', 'bamboo', [], 'Two symmetrical halves drawn left half then right half.', 61],
  ['一', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'yī / ichi / il', 'one', [], 'Single confident horizontal stroke left to right.', 62],
  ['二', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'èr / ni / i', 'two', [], 'Shorter upper bar, longer lower bar.', 63],
  ['三', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'sān / san / sam', 'three', [], 'Three horizontal strokes top to bottom.', 64],
  ['四', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'sì / yon / sa', 'four', [], 'Outer box, inner legs, closing bottom bar.', 65],
  ['五', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'wǔ / go / o', 'five', [], 'Top bar, center slant, middle corner, wide base.', 66],
  ['六', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'liù / roku / yuk', 'six', [], 'Top dot, horizontal, left dot, right dot.', 67],
  ['七', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'qī / nana / chil', 'seven', [], 'Slightly rising horizontal, then vertical curving right.', 68],
  ['八', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'bā / hachi / pal', 'eight', [], 'Left sweep, then right sweep.', 69],
  ['九', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'jiǔ / kyū / gu', 'nine', [], 'Left curve first, then horizontal-turn-hook.', 70],
  ['十', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Taiwan, Hong Kong, China, Japan & Korea', 'shí / jū / sip', 'ten', [], 'Horizontal first, then vertical straight down.', 71],
];

// ---------------------------------------------------------------------------
// 2. REGIONAL COGNATES (Traditional TW/HK, Simplified CN, Japanese Shinjitai, Korean Hanja)
// ---------------------------------------------------------------------------
const REGIONAL_HANZI = [
  // Traditional + Japan / Korea vs Simplified pairs
  ['夢', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'mèng / yume / mong', 'dream', ['梦'], '', 72],
  ['梦', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'mèng', 'dream', ['夢'], 'Forest 林 over evening 夕.', 73],
  ['書', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'shū / sho / seo', 'book / calligraphy', ['书'], 'Brush radical 聿 over 日.', 74],
  ['书', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'shū', 'book / write', ['書'], 'Four cursive-derived strokes ending with the top-right dot.', 75],
  ['學', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'xué / hak', 'study / learn', ['学'], '', 76],
  ['学', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'xué / gaku', 'study / learn', ['學'], 'Three top dots, roof 冖, then 子.', 77],
  ['飛', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'fēi / tobu / bi', 'fly', ['飞'], 'Wing curves have notable regional stroke-order differences.', 78],
  ['飞', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'fēi', 'fly', ['飛'], 'Three strokes: sweeping wing hook, flick, dot.', 79],
  ['雲', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'yún / kumo / un', 'cloud', ['云'], '', 80],
  ['云', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'yún', 'cloud', ['雲'], '', 81],
  ['馬', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'mǎ / uma / ma', 'horse', ['马'], 'Watch the order of the inner vertical vs. horizontals across TW/CN/JP!', 82],
  ['马', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'mǎ', 'horse', ['馬'], 'Three strokes.', 83],
  ['門', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'mén / mon / mun', 'gate / door', ['门'], '', 84],
  ['门', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'mén', 'gate / door', ['門'], 'Top-left dot, vertical, right corner hook.', 85],
  ['體', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'tǐ / che', 'body / style', ['体'], '', 86],
  ['体', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'tǐ / karada', 'body / style', ['體'], 'Person 亻 + root 本.', 87],
  ['樂', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'lè / yuè / ak', 'music / joy', ['楽', '乐'], '', 88],
  ['楽', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji)', 'raku / gaku', 'music / joy', ['樂', '乐'], '', 89],
  ['乐', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'lè / yuè', 'music / joy', ['樂', '楽'], '', 90],
  ['氣', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'qì / gi', 'spirit / air / qi', ['気', '气'], '', 91],
  ['気', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji)', 'ki', 'spirit / energy', ['氣', '气'], '', 92],
  ['气', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'qì', 'air / spirit', ['氣', '気'], '', 93],
  ['華', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'huá / hana / hwa', 'splendor / Chinese', ['华'], '', 94],
  ['华', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'huá', 'splendor / Chinese', ['華'], '', 95],
  ['臺', '🇹🇼🇭🇰', ['tw_hk'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional form of Taiwan / platform)', 'tái', 'platform / Taiwan', ['台'], '', 96],
  ['台', '🇹🇼🇭🇰🇨🇳🇯🇵', ['tw_hk', 'cn', 'jp'], 'hanzi_shared', 'China (Simplified), Japan (Shinjitai) & everyday Taiwan/HK shorthand', 'tái / dai', 'platform / Taiwan', ['臺'], '', 97],
  ['港', '🇹🇼🇭🇰🇨🇳🇯🇵🇰🇷', ['tw_hk', 'cn', 'jp', 'kr'], 'hanzi_shared', 'Shared across Hong Kong, Taiwan, China, Japan & Korea', 'gǎng / minato / hang', 'harbor / Hong Kong', [], '', 98],
  ['漢', '🇹🇼🇭🇰🇯🇵🇰🇷', ['tw_hk', 'jp', 'kr'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional), Japan & Korea (Hanja)', 'hàn / kan / han', 'Han / Sinosphere', ['汉'], '', 99],
  ['汉', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'hàn', 'Han / Chinese', ['漢'], '', 100],
  ['韓', '🇹🇼🇭🇰🇯🇵🇰🇷', ['tw_hk', 'jp', 'kr'], 'hanzi_trad', 'Korea (Hanja for Korea), Taiwan, Hong Kong & Japan', 'hán / kan / han', 'Korea', ['韩'], '', 101],
  ['韩', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'hán', 'Korea', ['韓'], '', 102],
  ['語', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'yǔ / go / eo', 'language', ['语'], '', 103],
  ['语', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'yǔ', 'language', ['語'], '', 104],
  ['寫', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'xiě / sa', 'write', ['写'], '', 105],
  ['写', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'xiě / sha', 'write / copy', ['寫'], '', 106],
  ['畫', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'huà / hwa', 'draw / stroke', ['画'], '', 107],
  ['画', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'huà / ga', 'draw / picture', ['畫'], '', 108],
  ['聲', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'shēng / seong', 'voice / sound', ['声'], '', 109],
  ['声', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'shēng / koe', 'voice / sound', ['聲'], '', 110],
  ['電', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'diàn / den / jeon', 'electricity / lightning', ['电'], '', 111],
  ['电', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'diàn', 'electricity', ['電'], '', 112],
  ['魚', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'yú / sakana / eo', 'fish', ['鱼'], '', 113],
  ['鱼', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'yú', 'fish', ['魚'], '', 114],
  ['鳥', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'niǎo / tori / jo', 'bird', ['鸟'], '', 115],
  ['鸟', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'niǎo', 'bird', ['鳥'], '', 116],
  ['藝', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'yì / ye', 'art / craft', ['芸', '艺'], '', 117],
  ['芸', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji)', 'gei', 'art / performance', ['藝', '艺'], '', 118],
  ['艺', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'yì', 'art / craft', ['藝', '芸'], '', 119],
  ['圓', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'yuán / won', 'circle / round', ['円', '圆'], '', 120],
  ['円', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji & Yen)', 'en', 'circle / yen', ['圓', '圆'], '', 121],
  ['圆', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'yuán', 'circle / round', ['圓', '円'], '', 122],
  ['東', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'dōng / higashi / dong', 'east', ['东'], '', 123],
  ['东', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'dōng', 'east', ['東'], '', 124],
  ['時', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'shí / toki / si', 'time', ['时'], '', 125],
  ['时', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'shí', 'time', ['時'], '', 126],
  ['見', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'jiàn / miru / gyeon', 'see / meet', ['见'], '', 127],
  ['见', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'jiàn', 'see / meet', ['見'], '', 128],
  ['來', '🇹🇼🇭🇰🇰🇷', ['tw_hk', 'kr'], 'hanzi_trad', 'Taiwan & Hong Kong (Traditional) and Korea (Hanja)', 'lái / rae', 'come', ['来'], '', 129],
  ['来', '🇨🇳🇯🇵', ['cn', 'jp'], 'hanzi_simp', 'Mainland China (Simplified) & Japan (Shinjitai Kanji)', 'lái / kuru', 'come', ['來'], '', 130],
  ['長', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'cháng / nagai / jang', 'long / elder', ['长'], '', 131],
  ['长', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'cháng', 'long / grow', ['長'], '', 132],
  ['開', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'kāi / hiraku / gae', 'open', ['开'], '', 133],
  ['开', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'kāi', 'open', ['開'], '', 134],
  ['無', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'hanzi_trad', 'Taiwan, Hong Kong (Traditional) & Japan (standard Kanji); Korean Hanja', 'wú / mu', 'nothingness / without', ['无'], '', 135],
  ['无', '🇨🇳', ['cn'], 'hanzi_simp', 'Mainland China (Simplified Hanzi)', 'wú', 'without', ['無'], '', 136],
  // Distinctive Japanese Shinjitai & Kokuji (Japan-coined Kanji)
  ['桜', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — cherry blossom)', 'sakura', 'cherry blossom', [], '', 137],
  ['駅', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — station)', 'eki', 'station', [], '', 138],
  ['広', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — wide)', 'hiroi', 'wide / spacious', [], '', 139],
  ['読', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — read)', 'yomu', 'read', [], '', 140],
  ['変', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — change)', 'hen / kawaru', 'change', [], '', 141],
  ['沢', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Shinjitai Kanji — marsh / stream)', 'sawa', 'mountain stream', [], '', 142],
  ['働', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Kokuji — Kanji coined in Japan)', 'hataraku', 'work', [], 'Japanese-invented Kanji combining person 亻 + move 動.', 143],
  ['峠', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Kokuji — Kanji coined in Japan)', 'tōge', 'mountain pass', [], 'Mountain 山 + up 上 + down 下.', 144],
  ['辻', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Kokuji — Kanji coined in Japan)', 'tsuji', 'crossroads', [], 'Road 辶 + cross 十.', 145],
  ['畑', '🇯🇵', ['jp'], 'kanji_jp', 'Japan (Kokuji — Kanji coined in Japan)', 'hatake', 'dry field / farm', [], 'Fire 火 + field 田.', 146],
];

// ---------------------------------------------------------------------------
// 3. TAIWAN — FULL 37 BOPOMOFO / ZHUYIN FUHAO + 4 TONE MARKS (注音符號 🇹🇼)
// ---------------------------------------------------------------------------
const BOPOMOFO_LIST = [
  ['ㄅ', 'b'], ['ㄆ', 'p'], ['ㄇ', 'm'], ['ㄈ', 'f'],
  ['ㄉ', 'd'], ['ㄊ', 't'], ['ㄋ', 'n'], ['ㄌ', 'l'],
  ['ㄍ', 'g'], ['ㄎ', 'k'], ['ㄏ', 'h'],
  ['ㄐ', 'j'], ['ㄑ', 'q'], ['ㄒ', 'x'],
  ['ㄓ', 'zh'], ['ㄔ', 'ch'], ['ㄕ', 'sh'], ['ㄖ', 'r'],
  ['ㄗ', 'z'], ['ㄘ', 'c'], ['ㄙ', 's'],
  ['ㄧ', 'i / y'], ['ㄨ', 'u / w'], ['ㄩ', 'ü'],
  ['ㄚ', 'a'], ['ㄛ', 'o'], ['ㄜ', 'e'], ['ㄝ', 'ê'],
  ['ㄞ', 'ai'], ['ㄟ', 'ei'], ['ㄠ', 'ao'], ['ㄡ', 'ou'],
  ['ㄢ', 'an'], ['ㄣ', 'en'], ['ㄤ', 'ang'], ['ㄥ', 'eng'], ['ㄦ', 'er'],
  ['ˊ', '2nd tone'], ['ˇ', '3rd tone'], ['ˋ', '4th tone'], ['˙', 'neutral tone'],
];

// ---------------------------------------------------------------------------
// 4. JAPAN — FULL JIS X 0208 HIRAGANA (83) & FULL JIS X 0208 KATAKANA (86) (仮名 🇯🇵)
// ---------------------------------------------------------------------------
const HIRAGANA_LIST = [
  // 46 basic Gojūon Hiragana
  ['あ', 'a'], ['い', 'i'], ['う', 'u'], ['え', 'e'], ['お', 'o'],
  ['か', 'ka'], ['き', 'ki'], ['く', 'ku'], ['け', 'ke'], ['こ', 'ko'],
  ['さ', 'sa'], ['し', 'shi'], ['す', 'su'], ['せ', 'se'], ['そ', 'so'],
  ['た', 'ta'], ['ち', 'chi'], ['つ', 'tsu'], ['て', 'te'], ['と', 'to'],
  ['な', 'na'], ['に', 'ni'], ['ぬ', 'nu'], ['ね', 'ne'], ['の', 'no'],
  ['は', 'ha'], ['ひ', 'hi'], ['ふ', 'fu'], ['へ', 'he'], ['ほ', 'ho'],
  ['ま', 'ma'], ['み', 'mi'], ['む', 'mu'], ['め', 'me'], ['も', 'mo'],
  ['や', 'ya'], ['ゆ', 'yu'], ['よ', 'yo'],
  ['ら', 'ra'], ['り', 'ri'], ['る', 'ru'], ['れ', 're'], ['ろ', 'ro'],
  ['わ', 'wa'], ['を', 'wo'], ['ん', 'n'],
  // 25 Dakuten & Handakuten Hiragana
  ['が', 'ga'], ['ぎ', 'gi'], ['ぐ', 'gu'], ['げ', 'ge'], ['ご', 'go'],
  ['ざ', 'za'], ['じ', 'ji'], ['ず', 'zu'], ['ぜ', 'ze'], ['ぞ', 'zo'],
  ['だ', 'da'], ['ぢ', 'ji'], ['づ', 'zu'], ['で', 'de'], ['ど', 'do'],
  ['ば', 'ba'], ['び', 'bi'], ['ぶ', 'bu'], ['べ', 'be'], ['ぼ', 'bo'],
  ['ぱ', 'pa'], ['ぴ', 'pi'], ['ぷ', 'pu'], ['ぺ', 'pe'], ['ぽ', 'po'],
  // 10 Small Hiragana + historical wi/we
  ['ぁ', 'a'], ['ぃ', 'i'], ['ぅ', 'u'], ['ぇ', 'e'], ['ぉ', 'o'],
  ['ゃ', 'ya'], ['ゅ', 'yu'], ['ょ', 'yo'], ['っ', 'tsu'], ['ゎ', 'wa'],
  ['ゐ', 'wi'], ['ゑ', 'we'],
];

const KATAKANA_LIST = [
  // 46 basic Gojūon Katakana
  ['ア', 'a'], ['イ', 'i'], ['ウ', 'u'], ['エ', 'e'], ['オ', 'o'],
  ['カ', 'ka'], ['キ', 'ki'], ['ク', 'ku'], ['ケ', 'ke'], ['コ', 'ko'],
  ['サ', 'sa'], ['シ', 'shi'], ['ス', 'su'], ['セ', 'se'], ['ソ', 'so'],
  ['タ', 'ta'], ['チ', 'chi'], ['ツ', 'tsu'], ['テ', 'te'], ['ト', 'to'],
  ['ナ', 'na'], ['ニ', 'ni'], ['ヌ', 'nu'], ['ネ', 'ne'], ['ノ', 'no'],
  ['ハ', 'ha'], ['ヒ', 'hi'], ['フ', 'fu'], ['ヘ', 'he'], ['ホ', 'ho'],
  ['マ', 'ma'], ['ミ', 'mi'], ['ム', 'mu'], ['メ', 'me'], ['モ', 'mo'],
  ['ヤ', 'ya'], ['ユ', 'yu'], ['ヨ', 'yo'],
  ['ラ', 'ra'], ['リ', 'ri'], ['ル', 'ru'], ['レ', 're'], ['ロ', 'ro'],
  ['ワ', 'wa'], ['ヲ', 'wo'], ['ン', 'n'],
  // 25 Dakuten & Handakuten Katakana + Vu
  ['ガ', 'ga'], ['ギ', 'gi'], ['グ', 'gu'], ['ゲ', 'ge'], ['ゴ', 'go'],
  ['ザ', 'za'], ['ジ', 'ji'], ['ズ', 'zu'], ['ゼ', 'ze'], ['ゾ', 'zo'],
  ['ダ', 'da'], ['ヂ', 'ji'], ['ヅ', 'zu'], ['デ', 'de'], ['ド', 'do'],
  ['バ', 'ba'], ['ビ', 'bi'], ['ブ', 'bu'], ['ベ', 'be'], ['ボ', 'bo'],
  ['パ', 'pa'], ['ピ', 'pi'], ['プ', 'pu'], ['ペ', 'pe'], ['ポ', 'po'],
  ['ヴ', 'vu'],
  // 12 Small Katakana + historical wi/we
  ['ァ', 'a'], ['ィ', 'i'], ['ゥ', 'u'], ['ェ', 'e'], ['ォ', 'o'],
  ['ャ', 'ya'], ['ュ', 'yu'], ['ョ', 'yo'], ['ッ', 'tsu'], ['ヮ', 'wa'],
  ['ヵ', 'ka'], ['ヶ', 'ke'], ['ヰ', 'wi'], ['ヱ', 'we'],
];

// ---------------------------------------------------------------------------
// 5. KOREA — FULL 51 HANGUL COMPATIBILITY JAMO + 32 ICONIC SYLLABLES (한글 🇰🇷)
// ---------------------------------------------------------------------------
const HANGUL_JAMO_LIST = [
  // 24 Basic Hangul Jamo
  ['ㄱ', 'g / k', 'consonant giyeok'], ['ㄴ', 'n', 'consonant nieun'],
  ['ㄷ', 'd / t', 'consonant digeut'], ['ㄹ', 'r / l', 'consonant rieul'],
  ['ㅁ', 'm', 'consonant mieum'], ['ㅂ', 'b / p', 'consonant bieup'],
  ['ㅅ', 's', 'consonant siot'], ['ㅇ', 'ng / silent', 'consonant ieung'],
  ['ㅈ', 'j', 'consonant jieut'], ['ㅊ', 'ch', 'consonant chieut'],
  ['ㅋ', 'k', 'consonant kieuk'], ['ㅌ', 't', 'consonant tieut'],
  ['ㅍ', 'p', 'consonant pieup'], ['ㅎ', 'h', 'consonant hieut'],
  ['ㅏ', 'a', 'vowel a'], ['ㅑ', 'ya', 'vowel ya'],
  ['ㅓ', 'eo', 'vowel eo'], ['ㅕ', 'yeo', 'vowel yeo'],
  ['ㅗ', 'o', 'vowel o'], ['ㅛ', 'yo', 'vowel yo'],
  ['ㅜ', 'u', 'vowel u'], ['ㅠ', 'yu', 'vowel yu'],
  ['ㅡ', 'eu', 'vowel eu'], ['ㅣ', 'i', 'vowel i'],
  // 5 Tense (Double) Consonants
  ['ㄲ', 'kk', 'double consonant ssanggiyeok'], ['ㄸ', 'tt', 'double consonant ssangdigeut'],
  ['ㅃ', 'pp', 'double consonant ssangbieup'], ['ㅆ', 'ss', 'double consonant ssangsiot'],
  ['ㅉ', 'jj', 'double consonant ssangjieut'],
  // 11 Compound Vowels
  ['ㅐ', 'ae', 'vowel ae'], ['ㅒ', 'yae', 'vowel yae'],
  ['ㅔ', 'e', 'vowel e'], ['ㅖ', 'ye', 'vowel ye'],
  ['ㅘ', 'wa', 'vowel wa'], ['ㅙ', 'wae', 'vowel wae'], ['ㅚ', 'oe', 'vowel oe'],
  ['ㅝ', 'wo', 'vowel wo'], ['ㅞ', 'we', 'vowel we'], ['ㅟ', 'wi', 'vowel wi'],
  ['ㅢ', 'ui', 'vowel ui'],
  // 11 Compound Final Consonants (Batchim clusters)
  ['ㄳ', 'gs', 'cluster giyeok-siot'], ['ㄵ', 'nj', 'cluster nieun-jieut'],
  ['ㄶ', 'nh', 'cluster nieun-hieut'], ['ㄺ', 'lg', 'cluster rieul-giyeok'],
  ['ㄻ', 'lm', 'cluster rieul-mieum'], ['ㄼ', 'lb', 'cluster rieul-bieup'],
  ['ㄽ', 'ls', 'cluster rieul-siot'], ['ㄾ', 'lt', 'cluster rieul-tieut'],
  ['ㄿ', 'lp', 'cluster rieul-pieup'], ['ㅀ', 'lh', 'cluster rieul-hieut'],
  ['ㅄ', 'bs', 'cluster bieup-siot'],
];

const HANGUL_SYLLABLES_LIST = [
  ['한', 'han', 'Han / great / Korea (한글)'],
  ['글', 'geul', 'script / writing (한글)'],
  ['사', 'sa', 'love (사랑)'],
  ['랑', 'rang', 'love (사랑)'],
  ['안', 'an', 'peace / hello (안녕)'],
  ['녕', 'nyeong', 'well-being (안녕)'],
  ['하', 'ha', 'sky / do (하늘)'],
  ['늘', 'neul', 'sky (하늘)'],
  ['세', 'se', 'world (세계)'],
  ['요', 'yo', 'polite ending'],
  ['서', 'seo', 'Seoul (서울)'],
  ['울', 'ul', 'Seoul (서울)'],
  ['봄', 'bom', 'spring'],
  ['여', 'yeo', 'summer (여름)'],
  ['름', 'reum', 'summer (여름)'],
  ['가', 'ga', 'autumn (가을)'],
  ['을', 'eul', 'autumn (가을)'],
  ['겨', 'gyeo', 'winter (겨울)'],
  ['나', 'na', 'tree / I (나무)'],
  ['무', 'mu', 'tree (나무)'],
  ['별', 'byeol', 'star'],
  ['달', 'dal', 'moon'],
  ['꽃', 'kkot', 'flower'],
  ['꿈', 'kkum', 'dream'],
  ['빛', 'bit', 'light'],
  ['길', 'gil', 'road / path'],
  ['물', 'mul', 'water'],
  ['불', 'bul', 'fire'],
  ['바', 'ba', 'sea (바다)'],
  ['다', 'da', 'sea (바다)'],
  ['마', 'ma', 'heart (마음)'],
  ['음', 'eum', 'heart / sound (마음)'],
];

// ---------------------------------------------------------------------------
// 6. FULLWIDTH SINOSPHERE CJK PUNCTUATION & ITERATION MARKS (30 chars)
// ---------------------------------------------------------------------------
const PUNCTUATION_LIST = [
  ['。', '🇹🇼🇭🇰🇨🇳🇯🇵', ['tw_hk', 'cn', 'jp'], 'Ideographic full stop (Taiwan, Hong Kong, China & Japan)', 'jùhào / kuten', 'full stop'],
  ['、', '🇹🇼🇭🇰🇨🇳🇯🇵', ['tw_hk', 'cn', 'jp'], 'Ideographic comma (Taiwan, Hong Kong, China & Japan)', 'dùnhào / tōten', 'pause comma'],
  ['「', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'Corner quote open (Taiwan, Hong Kong & Japan)', 'kagikakko', 'left quote'],
  ['」', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'Corner quote close (Taiwan, Hong Kong & Japan)', 'kagikakko', 'right quote'],
  ['『', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'Double corner quote open (Taiwan, Hong Kong & Japan)', 'nijū kagikakko', 'double quote'],
  ['』', '🇹🇼🇭🇰🇯🇵', ['tw_hk', 'jp'], 'Double corner quote close (Taiwan, Hong Kong & Japan)', 'nijū kagikakko', 'double quote'],
  ['《', '🇹🇼🇭🇰🇨🇳', ['tw_hk', 'cn'], 'Book title mark open (Taiwan, Hong Kong & China)', 'shūmínghào', 'title bracket'],
  ['》', '🇹🇼🇭🇰🇨🇳', ['tw_hk', 'cn'], 'Book title mark close (Taiwan, Hong Kong & China)', 'shūmínghào', 'title bracket'],
  ['ー', '🇯🇵', ['jp'], 'Japanese prolonged sound mark (Chōonpu)', 'chōonpu', 'long vowel'],
  ['々', '🇯🇵🇹🇼🇭🇰🇨🇳', ['jp', 'tw_hk', 'cn'], 'Ideographic iteration mark (most common in Japan)', 'noma / odoriji', 'repeat mark'],
  ['・', '🇯🇵🇹🇼🇭🇰', ['jp', 'tw_hk'], 'Katakana / East Asian middle dot', 'nakaguro', 'middle dot'],
  ['〆', '🇯🇵', ['jp'], 'Japanese closing / deadline mark', 'shime', 'closing mark'],
  ['！', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Fullwidth Sinosphere exclamation mark', 'gǎntànhào', 'exclamation mark'],
  ['？', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Fullwidth Sinosphere question mark', 'wènhào', 'question mark'],
  ['…', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Sinosphere horizontal ellipsis', 'shěnglüèhào', 'ellipsis'],
  ['—', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Sinosphere em dash', 'pòzhéhào', 'em dash'],
  ['（', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Fullwidth left parenthesis', 'kuòhào', 'left parenthesis'],
  ['）', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Fullwidth right parenthesis', 'kuòhào', 'right parenthesis'],
  ['〈', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Sinosphere single angle bracket open', 'jiānkuòhào', 'angle bracket open'],
  ['〉', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Sinosphere single angle bracket close', 'jiānkuòhào', 'angle bracket close'],
  ['【', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Black lenticular bracket open', 'sumitsukikakko', 'lenticular bracket open'],
  ['】', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Black lenticular bracket close', 'sumitsukikakko', 'lenticular bracket close'],
  ['～', '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰', ['cn', 'jp', 'kr', 'tw', 'hk'], 'Fullwidth wave dash / tilde', 'namisen', 'wave dash'],
  ['：', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Fullwidth colon', 'màohào', 'colon'],
  ['；', '🇨🇳🇯🇵🇹🇼🇭🇰', ['cn', 'jp', 'tw', 'hk'], 'Fullwidth semicolon', 'fēnhào', 'semicolon'],
  ['，', '🇨🇳🇹🇼🇭🇰', ['cn', 'tw', 'hk'], 'Fullwidth Chinese comma', 'dòuhào', 'comma'],
  ['“', '🇨🇳🇰🇷', ['cn', 'kr'], 'Double curved quotation mark open', 'yǐnhào', 'left double quote'],
  ['”', '🇨🇳🇰🇷', ['cn', 'kr'], 'Double curved quotation mark close', 'yǐnhào', 'right double quote'],
  ['‘', '🇨🇳🇰🇷', ['cn', 'kr'], 'Single curved quotation mark open', 'dānyǐnhào', 'left single quote'],
  ['’', '🇨🇳🇰🇷', ['cn', 'kr'], 'Single curved quotation mark close', 'dānyǐnhào', 'right single quote'],
];

// ---------------------------------------------------------------------------
// 7. COMPACT DECODERS FOR ~20,816 UNIHAN HANZI + ALL 11,172 HANGUL SYLLABLES
// ---------------------------------------------------------------------------
const B64_MASK = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const B64_MASK_INV = Object.fromEntries([...B64_MASK].map((c, i) => [c, i]));
const READ_ALPH = '!#$%&()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvwxyz{|}~';
const READ_ALPH_INV = Object.fromEntries([...READ_ALPH].map((c, i) => [c, i]));
const READING_VOCAB_LIST = EXTRA_READING_VOCAB ? EXTRA_READING_VOCAB.split(',') : [];

const ORIGIN_NOTE_BY_SCRIPT = {
  hanzi_shared: 'Shared East Asian Hanzi / Kanji / Hanja',
  hanzi_trad: 'Traditional Hanzi (Taiwan / Hong Kong / Korea / Japan)',
  hanzi_simp: 'Simplified Hanzi (Mainland China)',
  kanji_jp: 'Japanese Kanji / Shinjitai',
};

// Precompute 32-entry metadata tables indexed by 5-bit flag mask (cn=1, jp=2, kr=4, tw=8, hk=16)
const FLAGS_BY_MASK = new Array(32);
const GROUPS_BY_MASK = new Array(32);
const SCRIPT_BY_MASK = new Array(32);
const ORIGIN_BY_MASK = new Array(32);

for (let m = 1; m < 32; m++) {
  let fl = '';
  const grps = [];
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

function decodeHanziExtras(existingChars, startPriority) {
  const tier1 = [];
  const tier2 = [];
  let p1 = startPriority;
  let seqIdx = 0;
  const topReadLen = EXTRA_TOP_READINGS.length;

  for (const chunk of EXTRA_HANZI_CHUNKS) {
    if (!chunk) continue;
    for (let i = 0; i < chunk.length; ) {
      const cp = chunk.codePointAt(i);
      const char = String.fromCodePoint(cp);
      i += cp > 0xFFFF ? 2 : 1;
      const maskChar = chunk[i++];
      const rawIdx = seqIdx++;
      if (!char || existingChars.has(char)) continue;
      // Skip CJK Compatibility Ideographs (U+F900..U+FAFF): auto-aliased in fontBuilder.js,
      // kept lazily resolvable via lookupGlyphById/CATALOG_BY_ID for legacy D1 rows/URLs.
      if (cp >= 0xF900 && cp <= 0xFAFF) continue;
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
        if (hi !== undefined && lo !== undefined) {
          reading = READING_VOCAB_LIST[hi * 91 + lo] || '';
        }
      }

      const glyph = {
        id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
        char,
        flags: FLAGS_BY_MASK[flagMask],
        groups: GROUPS_BY_MASK[flagMask],
        scriptType: SCRIPT_BY_MASK[flagMask],
        originNote: ORIGIN_BY_MASK[flagMask],
        reading,
        meaning: '',
        cognates: [],
        strokeOrderNote: '',
        priority: tier === 1 ? p1++ : 0,
        tier,
      };
      if (tier === 1) tier1.push(glyph);
      else tier2.push(glyph);
    }
  }
  return { tier1, tier2, nextPriority: p1 };
}

// Algorithmic Hangul Revised Romanization & KS X 1001 bitset decoder (all 11,172 U+AC00..U+D7A3)
const HANGUL_LEAD = ['g','kk','n','d','tt','r','m','b','pp','s','ss','','j','jj','ch','k','t','p','h'];
const HANGUL_VOWEL = ['a','ae','ya','yae','eo','e','yeo','ye','o','wa','wae','oe','yo','u','wo','we','wi','yu','eu','ui','i'];
const HANGUL_TAIL = ['','k','k','k','n','n','n','t','l','l','l','l','l','l','l','l','m','p','p','t','t','ng','t','t','k','t','p','t'];
const KR_GROUPS = ['kr'];

function decodeBase64Bytes(b64) {
  const std = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const inv = new Uint8Array(128);
  for (let i = 0; i < std.length; i++) inv[std.charCodeAt(i)] = i;
  const clean = b64.replace(/=+$/, '');
  const out = new Uint8Array((clean.length * 3) >> 2);
  let oi = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = inv[clean.charCodeAt(i)];
    const b = inv[clean.charCodeAt(i + 1)];
    const c = i + 2 < clean.length ? inv[clean.charCodeAt(i + 2)] : 0;
    const d = i + 3 < clean.length ? inv[clean.charCodeAt(i + 3)] : 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (oi < out.length) out[oi++] = (triple >> 16) & 255;
    if (oi < out.length) out[oi++] = (triple >> 8) & 255;
    if (oi < out.length) out[oi++] = triple & 255;
  }
  return out;
}

function romanizeHangulIdx(idx) {
  const l = Math.floor(idx / 588);
  const v = Math.floor((idx % 588) / 28);
  const t = idx % 28;
  return HANGUL_LEAD[l] + HANGUL_VOWEL[v] + HANGUL_TAIL[t];
}

function buildAllHangulSyllables(existingChars, startPriority) {
  const ksBits = decodeBase64Bytes(KS_X_1001_HANGUL_BITSET_B64);
  const isKs = (idx) => (ksBits[idx >> 3] & (1 << (idx & 7))) !== 0;

  const tier1 = [];
  const tier2 = [];
  let p1 = startPriority;

  const makeSyllable = (idx, tier, priority) => {
    const cp = 0xAC00 + idx;
    return {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCharCode(cp),
      flags: '🇰🇷',
      groups: KR_GROUPS,
      scriptType: 'hangul_syllable',
      originNote:
        tier === 1
          ? 'Korea (KS X 1001 everyday Hangul syllable)'
          : 'Korea (Unicode extended Hangul syllable)',
      reading: romanizeHangulIdx(idx),
      meaning: '',
      cognates: [],
      strokeOrderNote: '',
      priority,
      tier,
    };
  };

  // 1. Most frequent everyday KS X 1001 Hangul syllables first (after the 32 base iconic syllables)
  for (const ch of TOP_HANGUL_SYLLABLES) {
    if (existingChars.has(ch)) continue;
    const idx = ch.charCodeAt(0) - 0xAC00;
    if (idx < 0 || idx >= 11172 || !isKs(idx)) continue;
    existingChars.add(ch);
    tier1.push(makeSyllable(idx, 1, p1++));
  }

  // 2. Remaining KS X 1001 syllables (tier 1) + all 8,822 mathematical syllables (tier 2)
  for (let idx = 0; idx < 11172; idx++) {
    const ch = String.fromCharCode(0xAC00 + idx);
    if (existingChars.has(ch)) continue;
    existingChars.add(ch);
    if (isKs(idx)) {
      tier1.push(makeSyllable(idx, 1, p1++));
    } else {
      tier2.push(makeSyllable(idx, 2, 0));
    }
  }

  return { tier1, tier2, nextPriority: p1 };
}

const BASE_CATALOG = [
  ...CORE_COMMON_HANZI.map(([char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority]) =>
    makeGlyph({ char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority, tier: 1 })
  ),
  ...REGIONAL_HANZI.map(([char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority]) =>
    makeGlyph({ char, flags, groups, scriptType, originNote, reading, meaning, cognates, strokeOrderNote, priority, tier: 1 })
  ),
  ...BOPOMOFO_LIST.map(([char, reading], idx) =>
    makeGlyph({
      char,
      flags: '🇹🇼',
      groups: ['tw'],
      scriptType: 'bopomofo',
      originNote: 'Taiwan (Bopomofo / Zhuyin Fuhao phonetic system)',
      reading,
      meaning: idx >= 37 ? `Zhuyin ${reading}` : `Zhuyin “${reading}”`,
      strokeOrderNote: char === 'ㄧ' ? 'Drawn horizontally in horizontal text, vertically in traditional vertical text.' : '',
      priority: 150 + idx,
      tier: 1,
    })
  ),
  ...HIRAGANA_LIST.map(([char, reading], idx) =>
    makeGlyph({
      char,
      flags: '🇯🇵',
      groups: ['jp'],
      scriptType: 'hiragana',
      originNote: 'Japan (Hiragana syllabary, derived from cursive Man’yōgana)',
      reading,
      meaning: `Hiragana “${reading}”`,
      strokeOrderNote:
        char === 'あ' ? 'Horizontal top, gently curving vertical, then sweeping continuous loop.' :
        char === 'も' ? 'Vertical curved hook first, then the two horizontal bars — opposite of what many learners guess!' :
        char === 'や' ? 'Loop first, small top-right dot second, diagonal stem last.' : '',
      priority: 200 + idx,
      tier: 1,
    })
  ),
  ...KATAKANA_LIST.map(([char, reading], idx) =>
    makeGlyph({
      char,
      flags: '🇯🇵',
      groups: ['jp'],
      scriptType: 'katakana',
      originNote: 'Japan (Katakana syllabary, derived from Kanji fragments)',
      reading,
      meaning: `Katakana “${reading}”`,
      strokeOrderNote:
        char === 'シ' ? 'Two nearly horizontal dots stacked vertically, then an upward sweep from bottom-left!' :
        char === 'ツ' ? 'Two nearly vertical dots side-by-side, then a downward sweep from top-right!' : '',
      priority: 300 + idx,
      tier: 1,
    })
  ),
  ...HANGUL_JAMO_LIST.map(([char, reading, desc], idx) =>
    makeGlyph({
      char,
      flags: '🇰🇷',
      groups: ['kr'],
      scriptType: 'hangul_jamo',
      originNote: 'Korea (Hangul Jamo, promulgated by King Sejong in 1446)',
      reading,
      meaning: `Hangul ${desc}`,
      strokeOrderNote:
        char === 'ㅂ' ? 'Left vertical, right vertical, middle bar, bottom bar (4 strokes).' :
        char === 'ㅁ' ? 'Left vertical, top-right corner, bottom bar (3 strokes).' :
        char === 'ㄹ' ? 'Three strokes: top corner, middle bar, bottom L-bend.' : '',
      priority: 400 + idx,
      tier: 1,
    })
  ),
  ...HANGUL_SYLLABLES_LIST.map(([char, reading, meaning], idx) =>
    makeGlyph({
      char,
      flags: '🇰🇷',
      groups: ['kr'],
      scriptType: 'hangul_syllable',
      originNote: 'Korea (KS X 1001 everyday Hangul syllable)',
      reading,
      meaning,
      strokeOrderNote: 'Written top-to-bottom, left-to-right: initial consonant → vowel → final consonant (batchim).',
      priority: 460 + idx,
      tier: 1,
    })
  ),
  ...PUNCTUATION_LIST.map(([char, flags, groups, originNote, reading, meaning], idx) =>
    makeGlyph({
      char,
      flags,
      groups,
      scriptType: 'punctuation',
      originNote,
      reading,
      meaning,
      priority: 500 + idx,
      tier: 1,
    })
  ),
];

// 22 authentic everyday Hong Kong Cantonese characters not in CN/TW national standards (flagged 🇭🇰)
const HK_CANTONESE_LIST = [
  ['嘅', 'ge3', 'of / possessive (Cantonese)'],
  ['咗', 'zo2', 'completed aspect (Cantonese)'],
  ['喺', 'hai2', 'at / in (Cantonese)'],
  ['嘢', 'je5', 'thing / stuff (Cantonese)'],
  ['冇', 'mou5', 'not have (Cantonese)'],
  ['佢', 'keoi5', 'he / she / they (Cantonese)'],
  ['啲', 'di1', 'some / plural (Cantonese)'],
  ['靚', 'leng3', 'pretty / beautiful (Cantonese)'],
  ['咁', 'gam2', 'so / thus (Cantonese)'],
  ['嗰', 'go2', 'that (Cantonese)'],
  ['搵', 'wan2', 'find / look for (Cantonese)'],
  ['嚟', 'lai4', 'come (Cantonese)'],
  ['㗎', 'gaa3', 'sentence-final particle (Cantonese)'],
  ['啩', 'gwaa3', 'probably / I suppose (Cantonese)'],
  ['攞', 'lo2', 'take / fetch (Cantonese)'],
  ['摷', 'caau3', 'rummage / search (Cantonese)'],
  ['噏', 'ngap1', 'chatter / mumble (Cantonese)'],
  ['啱', 'ngaam1', 'right / fit / just (Cantonese)'],
  ['哋', 'dei6', 'plural pronoun suffix (Cantonese)'],
  ['唞', 'tau2', 'rest / take a break (Cantonese)'],
  ['瞓', 'fan3', 'sleep (Cantonese)'],
  ['攰', 'gui6', 'tired / exhausted (Cantonese)'],
];

const HK_GLYPHS = HK_CANTONESE_LIST.map(([char, reading, meaning], idx) =>
  makeGlyph({
    char,
    flags: '🇭🇰',
    groups: ['hk'],
    scriptType: 'hanzi_trad',
    originNote: 'Hong Kong (Written Cantonese)',
    reading,
    meaning,
    priority: 540 + idx,
    tier: 1,
  })
);

const SEEN_CHAR_SET = new Set([
  ...BASE_CATALOG.map((g) => g.char),
  ...HK_GLYPHS.map((g) => g.char),
]);

const hanziExtra = decodeHanziExtras(SEEN_CHAR_SET, 600);
const hangulExtra = buildAllHangulSyllables(SEEN_CHAR_SET, hanziExtra.nextPriority);

// Programmatically materialize ALL remaining BMP CJK Unified Ideographs (URO + Ext A)
const BMP_EXT_GROUPS = ['cn', 'jp', 'tw', 'hk'];
const BMP_EXT_FLAGS = '🇨🇳🇯🇵🇹🇼🇭🇰';
const LEGACY_COMPAT_GROUPS = ['cn', 'jp', 'kr', 'tw', 'hk'];
const LEGACY_COMPAT_FLAGS = '🇨🇳🇯🇵🇰🇷🇹🇼🇭🇰';
const EMPTY_COGNATES = [];

function buildRemainingBmpCjk(existingChars, startPriority) {
  const out = [];
  let p = startPriority;
  const ranges = [
    [0x4E00, 0x9FFF, 'Unicode CJK Unified Ideographs (URO)'],
    [0x3400, 0x4DBF, 'Unicode CJK Unified Ideographs Extension A'],
  ];
  for (const [start, end, originNote] of ranges) {
    for (let cp = start; cp <= end; cp++) {
      const char = String.fromCharCode(cp);
      if (existingChars.has(char)) continue;
      existingChars.add(char);
      out.push({
        id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
        char,
        flags: BMP_EXT_FLAGS,
        groups: BMP_EXT_GROUPS,
        scriptType: 'hanzi_shared',
        originNote,
        reading: '',
        meaning: '',
        cognates: EMPTY_COGNATES,
        strokeOrderNote: '',
        priority: p++,
        tier: 2,
      });
    }
  }
  return out;
}

let tier2Priority = hangulExtra.nextPriority;
for (const g of hanziExtra.tier2) g.priority = tier2Priority++;
for (const g of hangulExtra.tier2) g.priority = tier2Priority++;
const bmpCjkExtra = buildRemainingBmpCjk(SEEN_CHAR_SET, tier2Priority);

export const CATALOG = [
  ...BASE_CATALOG,
  ...HK_GLYPHS,
  ...hanziExtra.tier1,
  ...hangulExtra.tier1,
  ...hanziExtra.tier2,
  ...hangulExtra.tier2,
  ...bmpCjkExtra,
];

// Unicode 16.0 CJK Unified Ideographs Extensions B–I (+68,190 non-materialized chars, Tier 3)
export const EXTENDED_CJK_BLOCKS = [
  { name: 'Ext B', start: 0x20000, end: 0x2A6DF },
  { name: 'Ext C', start: 0x2A700, end: 0x2B739 },
  { name: 'Ext D', start: 0x2B740, end: 0x2B81D },
  { name: 'Ext E', start: 0x2B820, end: 0x2CEA1 },
  { name: 'Ext F', start: 0x2CEB0, end: 0x2EBE0 },
  { name: 'Ext I', start: 0x2EBF0, end: 0x2EE5D },
  { name: 'Ext G', start: 0x30000, end: 0x3134A },
  { name: 'Ext H', start: 0x31350, end: 0x323AF },
];

function findExtendedCjkBlock(cp) {
  if (cp < 0x20000 || cp > 0x323AF) return null;
  for (let i = 0; i < EXTENDED_CJK_BLOCKS.length; i++) {
    const b = EXTENDED_CJK_BLOCKS[i];
    if (cp >= b.start && cp <= b.end) return b;
  }
  return null;
}

const RAW_CATALOG_BY_ID = Object.create(null);
const RAW_CATALOG_BY_CHAR = Object.create(null);
let materializedInExtBlocks = 0;
for (let i = 0; i < CATALOG.length; i++) {
  const g = CATALOG[i];
  RAW_CATALOG_BY_ID[g.id] = g;
  RAW_CATALOG_BY_CHAR[g.char] = g;
  const cp = g.char.codePointAt(0);
  if (cp >= 0x20000 && findExtendedCjkBlock(cp)) materializedInExtBlocks++;
}

let totalExtBlockCodepoints = 0;
for (let i = 0; i < EXTENDED_CJK_BLOCKS.length; i++) {
  totalExtBlockCodepoints += EXTENDED_CJK_BLOCKS[i].end - EXTENDED_CJK_BLOCKS[i].start + 1;
}

export const TOTAL_CATALOG_COUNT = CATALOG.length + (totalExtBlockCodepoints - materializedInExtBlocks);

const LAZY_CACHE_LIMIT = 4000;
const LAZY_GLYPH_BY_CP = new Map();
const GLYPH_ID_RE = /^U\+([0-9A-F]{4,6})$/;

function synthesizeLazyGlyph(cp) {
  const cached = LAZY_GLYPH_BY_CP.get(cp);
  if (cached) {
    LAZY_GLYPH_BY_CP.delete(cp);
    LAZY_GLYPH_BY_CP.set(cp, cached);
    return cached;
  }
  const block = findExtendedCjkBlock(cp);
  let glyph = null;
  if (block) {
    glyph = {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCodePoint(cp),
      flags: BMP_EXT_FLAGS,
      groups: BMP_EXT_GROUPS,
      scriptType: 'hanzi_shared',
      originNote: `Unicode CJK Unified Ideographs ${block.name}`,
      reading: '',
      meaning: '',
      cognates: EMPTY_COGNATES,
      strokeOrderNote: '',
      priority: 100000 + cp,
      tier: 3,
    };
  } else if (cp >= 0xF900 && cp <= 0xFAFF) {
    glyph = {
      id: 'U+' + cp.toString(16).toUpperCase().padStart(4, '0'),
      char: String.fromCodePoint(cp),
      flags: LEGACY_COMPAT_FLAGS,
      groups: LEGACY_COMPAT_GROUPS,
      scriptType: 'hanzi_shared',
      originNote: 'Unicode CJK Compatibility Ideograph (legacy alias)',
      reading: '',
      meaning: '',
      cognates: EMPTY_COGNATES,
      strokeOrderNote: '',
      priority: 100000 + cp,
      tier: 2,
    };
  }
  if (!glyph) return undefined;
  if (LAZY_GLYPH_BY_CP.size >= LAZY_CACHE_LIMIT) {
    LAZY_GLYPH_BY_CP.delete(LAZY_GLYPH_BY_CP.keys().next().value);
  }
  LAZY_GLYPH_BY_CP.set(cp, glyph);
  return glyph;
}

export function lookupGlyphById(id) {
  if (typeof id !== 'string') return undefined;
  const direct = RAW_CATALOG_BY_ID[id];
  if (direct) return direct;
  const m = GLYPH_ID_RE.exec(id);
  if (!m) return undefined;
  const cp = parseInt(m[1], 16);
  const canonical = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
  if (canonical !== id) return undefined;
  return synthesizeLazyGlyph(cp);
}

export function lookupGlyphByChar(ch) {
  if (typeof ch !== 'string' || ch.length === 0) return undefined;
  const direct = RAW_CATALOG_BY_CHAR[ch];
  if (direct) return direct;
  const cp = ch.codePointAt(0);
  if (cp === undefined) return undefined;
  if (ch.length !== (cp > 0xFFFF ? 2 : 1)) return undefined;
  return synthesizeLazyGlyph(cp);
}

export const CATALOG_BY_ID = new Proxy(RAW_CATALOG_BY_ID, {
  get(target, prop) {
    if (typeof prop !== 'string') return undefined;
    const hit = target[prop];
    return hit !== undefined ? hit : lookupGlyphById(prop);
  },
  has(target, prop) {
    if (typeof prop !== 'string') return false;
    return prop in target || lookupGlyphById(prop) !== undefined;
  },
});

export const CATALOG_BY_CHAR = new Proxy(RAW_CATALOG_BY_CHAR, {
  get(target, prop) {
    if (typeof prop !== 'string') return undefined;
    const hit = target[prop];
    return hit !== undefined ? hit : lookupGlyphByChar(prop);
  },
  has(target, prop) {
    if (typeof prop !== 'string') return false;
    return prop in target || lookupGlyphByChar(prop) !== undefined;
  },
});

const GROUP_CATALOG_CACHE = {};

export function getCatalogByGroup(groupId) {
  if (!groupId || groupId === 'all') return CATALOG;
  if (!GROUP_CATALOG_CACHE[groupId]) {
    const list = CATALOG.filter((g) => g.groups.includes(groupId));
    if (groupId === 'kr') {
      const rank = (g) => {
        if (g.scriptType === 'hangul_syllable') return g.tier === 2 ? 2 : 0;
        if (g.scriptType === 'hangul_jamo') return 1;
        return g.tier === 2 ? 4 : 3;
      };
      list.sort((a, b) => rank(a) - rank(b) || a.priority - b.priority);
    }
    GROUP_CATALOG_CACHE[groupId] = list;
  }
  return GROUP_CATALOG_CACHE[groupId];
}

function getAtlasCount(atlas, id) {
  const entry = atlas[id];
  return typeof entry === 'number' ? entry : entry?.n || 0;
}

/**
 * Ranks a filtered catalog list for display:
 * - On `all`: pins 「愛」 #1 (matches demo video & About page), keeps Tier-1 everyday glyphs
 *   ahead of Tier-2 extended glyphs, and sorts by drawing count descending.
 * - On a specific country tab: leads with Tier-1 country-unique glyphs (bucket 0),
 *   Tier-1 regional-distinct glyphs (bucket 1), and Tier-1 shared glyphs (bucket 2)
 *   before Tier-2 rare glyphs (buckets 3–5), sorting within each bucket by drawing count descending.
 */
export function rankCatalogForView(list, groupId = 'all', atlas = {}) {
  const isAll = !groupId || groupId === 'all';
  const bucketOf = (g) => {
    const isExtTier = g.tier >= 2;
    if (isAll) return isExtTier ? 1 : 0;
    const base = isExtTier ? 3 : 0;
    if (g.groups.length === 1 && g.groups[0] === groupId) return base;
    if ((groupId === 'tw' || groupId === 'hk') && !g.groups.includes('cn')) return base + 1;
    return base + 2;
  };
  return [...list].sort((a, b) => {
    if (isAll) {
      if (a.id === 'U+611B' && b.id !== 'U+611B') return -1;
      if (b.id === 'U+611B' && a.id !== 'U+611B') return 1;
    }
    const ba = bucketOf(a);
    const bb = bucketOf(b);
    if (ba !== bb) return ba - bb;
    const na = getAtlasCount(atlas, a.id);
    const nb = getAtlasCount(atlas, b.id);
    return nb - na;
  });
}

let GROUP_COUNTS_CACHE = null;

export function getGroupCounts() {
  if (!GROUP_COUNTS_CACHE) {
    GROUP_COUNTS_CACHE = {
      all: CATALOG.length,
      cn: getCatalogByGroup('cn').length,
      jp: getCatalogByGroup('jp').length,
      kr: getCatalogByGroup('kr').length,
      tw: getCatalogByGroup('tw').length,
      hk: getCatalogByGroup('hk').length,
    };
  }
  return { ...GROUP_COUNTS_CACHE };
}
