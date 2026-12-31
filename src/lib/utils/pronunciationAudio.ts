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

const SPEAKABLE_KANA_RE = /[\u3041-\u3096\u30A1-\u30FA]/;
const HANGUL_SYLLABLE_RE = /[\uAC00-\uD7A3]/;
const TOKEN_SPLIT_RE = /[/\u00B7・,、\s]+/;
const EDGE_WRAP_RE = /^[()（）「」『』[\]]+|[()（）「」『』[\]]+$/g;

const NOVELTY_VOICE_RE =
  /\b(eloquence|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|albert|bad\s*news|bahh|bells|boing|bubbles|cellos|good\s*news|jester|organ|superstar|trinoids|whisper|wobble|zarvox)\b/i;
const NATURAL_VOICE_RE =
  /\b(tingting|ting-ting|meijia|mei-jia|sinji|sin-ji|kyoko|o-ren|hattori|yuna|sora|siri|enhanced|premium|natural|neural|google)\b/i;
const ENHANCED_VOICE_RE = /\b(siri|enhanced|premium|natural|neural)\b/i;

// Official South Korean names for all 30 Hangul Compatibility Consonants (U+3131..U+314E).
// Compatibility vowels (U+314F..U+3163) are composed algorithmically with initial ㅇ (U+C544..U+C774).
const HANGUL_COMPAT_CONSONANT_NAMES: ReadonlyArray<string> = [
  '기역', '쌍기역', '기역 시옷', '니은', '니은 지읒', '니은 히읗',
  '디귿', '쌍디귿', '리을', '리을 기역', '리을 미음', '리을 비읍',
  '리을 시옷', '리을 티읕', '리을 피읖', '리을 히읗', '미음', '비읍',
  '쌍비읍', '비읍 시옷', '시옷', '쌍시옷', '이응', '지읒',
  '쌍지읒', '치읓', '키읔', '티읕', '피읖', '히읗',
];

// Modern Unicode Hangul Jamo Choseong (U+1100..U+1112, 19 consonants).
const HANGUL_CHOSEONG_NAMES: ReadonlyArray<string> = [
  '기역', '쌍기역', '니은', '디귿', '쌍디귿', '리을', '미음', '비읍', '쌍비읍',
  '시옷', '쌍시옷', '이응', '지읒', '쌍지읒', '치읓', '키읔', '티읕', '피읖', '히읗',
];

// Modern Unicode Hangul Jamo Jongseong (U+11A8..U+11C2, 27 codas).
const HANGUL_JONGSEONG_NAMES: ReadonlyArray<string> = [
  '기역', '쌍기역', '기역 시옷', '니은', '니은 지읒', '니은 히읗', '디귿',
  '리을', '리을 기역', '리을 미음', '리을 비읍', '리을 시옷', '리을 티읕', '리을 피읖', '리을 히읗',
  '미음', '비읍', '비읍 시옷', '시옷', '쌍시옷', '이응', '지읒', '치읓', '키읔', '티읕', '피읖', '히읗',
];

// Official Taiwan MOE Mandarin syllable equivalents for all 43 Bopomofo (U+3105..U+312F)
// so both server TTS and OS voices pronounce every Zhuyin glyph cleanly.
const BOPOMOFO_SPEAKABLE =
  '波坡摸佛得特訥勒哥科喝基欺希知蚩詩日資雌思啊喔鵝耶哀欸熬歐安恩昂鞥兒衣烏迂微嗯尼資喔嗯';

// Small Hiragana/Katakana and Katakana Phonetic Extensions produce silence in TTS when spoken bare;
// normalize single glyphs to their full-size speakable Kana or standard reading.
const SMALL_KANA_MAP: Readonly<Record<string, string>> = {
  ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ',
  ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ', ゕ: 'か', ゖ: 'け',
  ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ',
  ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ',
  ㇰ: 'ク', ㇱ: 'シ', ㇲ: 'ス', ㇳ: 'ト', ㇴ: 'ヌ', ㇵ: 'ハ', ㇶ: 'ヒ', ㇷ: 'フ',
  ㇸ: 'ヘ', ㇹ: 'ホ', ㇺ: 'ム', ㇻ: 'ラ', ㇼ: 'リ', ㇽ: 'ル', ㇾ: 'レ', ㇿ: 'ロ',
};

const JAPANESE_SYMBOL_SPEAKABLE: Readonly<Record<string, string>> = {
  'ー': 'ちょうおんぷ',
  '々': 'のま',
  '〆': 'しめ',
};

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

// Tone-aware BMP Mandarin homophone map (410 syllables x 4 tones) used ONLY when a character
// is a rare non-BMP CJK Extension B-J ideograph (cp >= 0x20000) that TTS engines read silently.
const PINYIN_TONE_CHARS: Readonly<Record<string, readonly [string, number]>> = {
  ā: ['a', 1], á: ['a', 2], ǎ: ['a', 3], à: ['a', 4],
  ē: ['e', 1], é: ['e', 2], ě: ['e', 3], è: ['e', 4],
  ī: ['i', 1], í: ['i', 2], ǐ: ['i', 3], ì: ['i', 4],
  ō: ['o', 1], ó: ['o', 2], ǒ: ['o', 3], ò: ['o', 4],
  ū: ['u', 1], ú: ['u', 2], ǔ: ['u', 3], ù: ['u', 4],
  ǖ: ['v', 1], ǘ: ['v', 2], ǚ: ['v', 3], ǜ: ['v', 4], ü: ['v', 0],
  ń: ['n', 2], ň: ['n', 3], ǹ: ['n', 4], ḿ: ['m', 2],
};

const PACKED_PINYIN_BMP =
  'a:啊...|ai:埃癌藹愛|an:安玵俺暗|ang:骯昂.盎|ao:凹熬袄傲|ba:八拔把爸|bai:掰白佰拜|ban:搬.板半|bang:幫.膀棒|bao:包薄保抱|bei:杯.北被|ben:奔.本笨|beng:崩甭琫蹦|bi:逼鼻比必|bian:边.扁便|biao:標.表俵|bie:憋别瘪彆|bin:賓..鬓|bing:冰.丙病|bo:播伯跛擘|bu:逋醭捕不|ca:擦.礤囃|cai:猜才彩菜|can:餐残慘灿|cang:倉藏.賶|cao:操嘈草肏|ce:...冊|cen:嵾岑..|ceng:噌曾.蹭|cha:插茶衩差|chai:拆柴茝虿|chan:掺蟬產颤|chang:昌常場唱|chao:超朝吵耖|che:車.扯撤|chen:琛晨碜趁|cheng:稱成逞秤|chi:吃池尺翅|chong:充蟲宠銃|chou:抽愁丑臭|chu:出除楚处|chua:歘...|chuai:揣膗.踹|chuan:川船喘串|chuang:窗床闯创|chui:吹垂..|chun:春脣蠢.|chuo:戳..绰|ci:疵詞此次|cong:聰從.謥|cou:...凑|cu:粗徂.促|cuan:蹿巑.篡|cui:催.璀脆|cun:村存忖寸|cuo:撮嵯脞錯|da:搭答打大|dai:呆.逮待|dan:單.胆但|dang:当.党档|dao:刀捯島道|de:嘚得..|den:...扽|deng:燈.等凳|di:低敵底第|dia:..嗲.|dian:滇.点電|diao:雕.屌掉|die:跌蝶.眰|ding:丁.頂定|diu:丟...|dong:冬.懂動|dou:都.抖豆|du:督讀赌度|duan:端.短段|dui:堆.頧对|dun:敦.盹盾|duo:多奪躲惰|e:婀鵝噁恶|ei:.诶..|en:恩.峎摁|eng:鞥...|er:.而耳二|fa:发乏法珐|fan:帆烦反飯|fang:方房訪放|fei:飛肥匪費|fen:分墳粉份|feng:風逢讽奉|fiao:...覅|fo:.坲..|fou:.紑否.|fu:夫服府父|ga:嘎噶尕尬|gai:該.改概|gan:竿.感干|gang:剛.港杠|gao:高.搞告|ge:哥格舸个|gei:..给.|gen:跟哏艮亘|geng:耕.梗更|gong:工.拱共|gou:鈎.狗够|gu:姑鶻古故|gua:瓜.寡掛|guai:乖.拐怪|guan:关.管慣|guang:光.廣逛|gui:規.鬼貴|gun:..滾棍|guo:鍋國果过|ha:哈蛤奤.|hai:嗨还海害|han:酣韓喊漢|hang:夯航.沆|hao:蒿毫好號|he:喝和.賀|hei:黑...|hen:.痕很恨|heng:亨衡.堼|hong:轟紅唝讧|hou:齁喉吼后|hu:忽蝴虎護|hua:花華.畫|huai:.懷.壞|huan:欢環緩換|huang:慌黃謊滉|hui:灰回悔会|hun:婚魂.混|huo:豁活火或|ji:机級己記|jia:家颊假架|jian:间.減見|jiang:将.讲降|jiao:交.角叫|jie:接結姐界|jin:金.緊近|jing:经.警淨|jiong:扃.窘.|jiu:究.九就|ju:居局舉句|juan:捐.卷倦|jue:撅觉..|jun:军..俊|ka:咖.卡.|kai:開.凯忾|kan:刊.砍看|kang:康扛.抗|kao:尻.考靠|ke:科殼可克|kei:剋...|ken:..肯裉|keng:坑...|kong:空.恐控|kou:抠.口扣|ku:哭.苦酷|kua:夸.垮跨|kuai:..蒯快|kuan:寬.款.|kuang:筐狂夼況|kui:盔魁傀愧|kun:昆.捆困|kuo:...括|la:拉旯喇辣|lai:.來.赖|lan:.藍懶爛|lang:啷狼朗浪|lao:捞勞老酪|le:...樂|lei:勒雷蕾类|leng:.棱冷愣|li:哩离里力|lia:..俩.|lian:.連臉練|liang:.涼兩亮|liao:撩聊蓼料|lie:..咧列|lin:拎林凛賃|ling:.零領令|liu:溜留柳六|long:.龍拢哢|lou:瞜楼搂漏|lu:噜炉鲁路|luan:.峦卵乱|lun:抡輪碖论|luo:啰罗裸落|lv:.驴旅綠|lve:...略|m:.呣..|ma:妈麻馬骂|mai:.埋買賣|man:嫚蛮滿慢|mang:牤忙莽.|mao:貓毛卯帽|me:...濹|mei:.没美妹|men:.門.悶|meng:.蒙猛夢|mi:咪迷米蜜|mian:.棉免面|miao:喵苗秒妙|mie:咩..滅|min:.民敏.|ming:.明酩命|miu:...谬|mo:摸模抹默|mou:哞谋某.|mu:.毪母木|na:.拿哪那|nai:.孻奶耐|nan:囡男赧婻|nang:囔囊曩齉|nao:孬挠腦鬧|ne:...讷|nei:..馁內|nen:...嫩|neng:.能..|ng:...嗯|ni:妮泥你逆|nian:拈年捻念|niang:.娘.酿|niao:..鳥尿|nie:捏苶.孽|nin:.您拰.|ning:.凝.濘|niu:妞牛紐.|nong:.農繷弄|nou:.羺啂耨|nu:.奴努怒|nuan:.奻暖.|nuo:.挪橠诺|nv:..女衄|nve:...虐|o:喔哦..|ou:欧齵偶沤|pa:趴爬.怕|pai:拍排.派|pan:潘盤.判|pang:乓旁耪胖|pao:拋刨跑泡|pei:胚陪俖配|pen:噴盆呠喯|peng:砰朋捧碰|pi:批皮匹屁|pian:篇胼谝片|piao:飄瓢瞟票|pie:撇.苤嫳|pin:拼貧品聘|ping:乒平..|po:泊婆頗破|pou:剖裒婄.|pu:撲葡普曝|qi:七其起氣|qia:掐拤酠恰|qian:千前淺歉|qiang:槍強搶跄|qiao:敲橋巧撬|qie:苆聺且切|qin:親勤寝沁|qing:清情請慶|qiong:.窮..|qiu:秋球糗.|qu:曲渠取去|quan:圈全犬勸|que:缺瘸.确|qun:逡羣..|ran:.然染.|rang:.瓤壤让|rao:.饶扰绕|re:..惹熱|ren:.人忍任|reng:扔仍..|ri:...日|rong:.容冗.|rou:.柔楺肉|ru:嶿如辱入|rua:.挼..|ruan:.堧軟.|rui:.蕤蕊瑞|run:.瞤.潤|ruo:.捼.弱|sa:撒.洒萨|sai:塞..赛|san:三.傘散|sang:桑.嗓喪|sao:骚.掃瘙|se:...色|sen:森...|seng:僧...|sha:杀啥傻廈|shai:筛.繺曬|shan:山.閃扇|shang:商.賞上|shao:燒勺少绍|she:奢蛇舍社|shei:.誰..|shen:身什沈甚|sheng:生繩省勝|shi:失石始是|shou:收.手受|shu:書熟鼠數|shua:刷.耍.|shuai:摔.甩帅|shuan:栓..涮|shuang:雙.爽灀|shui:.脽水睡|shun:..吮順|shuo:说..朔|si:斯.死四|song:松.耸送|sou:搜.叟嗽|su:苏俗.诉|suan:酸.匴算|sui:雖隨髓歲|sun:孫.損.|suo:唆.所逤|ta:他蹹塔踏|tai:胎臺.太|tan:灘談坦探|tang:湯糖躺趟|tao:掏逃討套|te:...特|teng:熥疼.霯|ti:梯提體替|tian:天田舔掭|tiao:挑條窕跳|tie:貼.鐵餮|ting:聽停挺.|tong:通同桶痛|tou:偷頭妵透|tu:突途土兔|tuan:湍團疃彖|tui:推颓腿退|tun:吞豚氽.|tuo:托驼妥唾|wa:哇娃瓦袜|wai:歪.崴外|wan:彎完晚万|wang:汪王往望|wei:危圍尾为|wen:温文吻問|weng:翁.蓊瓮|wo:窩.我握|wu:屋無五物|xi:西習喜細|xia:瞎狹閜夏|xian:先嫌險现|xiang:相詳想像|xiao:消淆小笑|xie:些鞋寫谢|xin:心鐔伈信|xing:星行醒興|xiong:兄雄焽夐|xiu:休苬朽嗅|xu:需徐许序|xuan:宣旋選炫|xue:削學雪血|xun:勋尋.訓|ya:鴨牙雅亚|yan:烟言眼燕|yang:央羊養样|yao:腰搖咬要|ye:椰耶也葉|yi:一疑以藝|yin:因銀引印|ying:應迎影硬|yo:哟...|yong:佣喁永用|you:憂油友右|yu:迂魚雨育|yuan:冤圓遠院|yue:約..月|yun:晕雲允運|za:拶雜咋.|zai:栽.宰在|zan:簪咱攒贊|zang:髒.驵葬|zao:糟凿早造|ze:.责.仄|zei:.賊..|zen:..怎谮|zeng:增..贈|zha:扎札眨炸|zhai:摘宅窄債|zhan:粘.展站|zhang:張.長丈|zhao:招.找照|zhe:遮折者这|zhen:真.枕陣|zheng:爭.整正|zhi:知直只至|zhong:中.種重|zhou:週轴肘宙|zhu:豬竹主住|zhua:抓...|zhuai:..跩拽|zhuan:專.转赚|zhuang:裝..撞|zhui:追.沝坠|zhun:谆.准訰|zhuo:捉浞..|zi:滋.子字|zong:宗.總纵|zou:陬.走奏|zu:租足阻.|zuan:钻.纂攥|zui:厜.嘴最|zun:尊.撙捘|zuo:嘬昨左做';

const PINYIN_SPECIAL_FALLBACK: Readonly<Record<string, string>> = {
  biang: '比昂',
};

let pinyinBmpIndex: Map<string, string> | null = null;
function getPinyinBmpIndex(): Map<string, string> {
  if (!pinyinBmpIndex) {
    pinyinBmpIndex = new Map<string, string>();
    for (const entry of PACKED_PINYIN_BMP.split('|')) {
      const sep = entry.indexOf(':');
      if (sep > 0) pinyinBmpIndex.set(entry.slice(0, sep), entry.slice(sep + 1));
    }
  }
  return pinyinBmpIndex;
}

const SERVER_TTS_COOLDOWN_MS = 30_000;
const TTS_MAX_TEXT_LENGTH = 200;

let speakSeq = 0;
let activeTimer: ReturnType<typeof setTimeout> | null = null;
let sharedAudio: HTMLAudioElement | null = null;
let activeAudioUrl: string | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
let cachedVoices: SpeechSynthesisVoice[] = [];
let voicesWarmed = false;
let serverTtsUnavailableUntil = 0;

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

/**
 * Converts any Hangul Compatibility Jamo (U+3131..U+3163) or modern Hangul Jamo
 * (U+1100..U+1112, U+1161..U+1175, U+11A8..U+11C2) into speakable Korean Hangul syllables.
 */
export function hangulJamoToSpeakable(char: string): string | null {
  if (!char) return null;
  const cp = char.codePointAt(0);
  if (cp === undefined || Array.from(char).length !== 1) return null;
  if (cp >= 0x3131 && cp <= 0x314e) return HANGUL_COMPAT_CONSONANT_NAMES[cp - 0x3131] ?? null;
  if (cp >= 0x314f && cp <= 0x3163) {
    return String.fromCharCode(0xac00 + (11 * 21 + (cp - 0x314f)) * 28);
  }
  if (cp >= 0x1100 && cp <= 0x1112) return HANGUL_CHOSEONG_NAMES[cp - 0x1100] ?? null;
  if (cp >= 0x1161 && cp <= 0x1175) {
    return String.fromCharCode(0xac00 + (11 * 21 + (cp - 0x1161)) * 28);
  }
  if (cp >= 0x11a8 && cp <= 0x11c2) return HANGUL_JONGSEONG_NAMES[cp - 0x11a8] ?? null;
  return null;
}

/** Converts any Bopomofo / Zhuyin symbol (U+3105..U+312F) to its standard Mandarin syllable char. */
export function bopomofoToSpeakable(char: string): string | null {
  if (!char) return null;
  const cp = char.codePointAt(0);
  if (cp === undefined || Array.from(char).length !== 1) return null;
  if (cp >= 0x3105 && cp <= 0x312f) return BOPOMOFO_SPEAKABLE[cp - 0x3105] ?? null;
  return null;
}

/** Normalizes bare small Kana / Phonetic Katakana / Japanese symbols into speakable Kana. */
export function kanaToSpeakable(char: string): string | null {
  if (!char || Array.from(char).length !== 1) return null;
  return SMALL_KANA_MAP[char] ?? JAPANESE_SYMBOL_SPEAKABLE[char] ?? null;
}

/** Resolves a Pinyin reading token (e.g. `hē`, `biáng`) to a common BMP Mandarin homophone. */
export function pinyinToMandarinChar(reading: string): string | null {
  const token = extractFirstReadingToken(reading).normalize('NFC').toLowerCase();
  if (!token) return null;
  let base = '';
  let tone = 0;
  for (const ch of token) {
    if (ch >= 'a' && ch <= 'z') {
      base += ch;
    } else if (ch >= '1' && ch <= '4') {
      tone = Number(ch);
    } else {
      const hit = PINYIN_TONE_CHARS[ch];
      if (!hit) return null;
      base += hit[0];
      if (!tone && hit[1]) tone = hit[1];
    }
  }
  if (!base) return null;
  if (Object.prototype.hasOwnProperty.call(PINYIN_SPECIAL_FALLBACK, base)) {
    return PINYIN_SPECIAL_FALLBACK[base];
  }
  const slots = getPinyinBmpIndex().get(base);
  if (!slots) return null;
  if (tone >= 1 && tone <= 4 && slots[tone - 1] && slots[tone - 1] !== '.') {
    return slots[tone - 1];
  }
  for (const ch of slots) {
    if (ch !== '.') return ch;
  }
  return null;
}

function resolveMandarinCharText(char: string, reading: string): string {
  const bopomofo = bopomofoToSpeakable(char);
  if (bopomofo) return bopomofo;
  const cp = char.codePointAt(0);
  if (cp !== undefined && cp >= 0x20000 && reading) {
    return pinyinToMandarinChar(reading) ?? char;
  }
  return char;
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
    .normalize('NFC')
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
  const reading = item.reading || '';
  const hasHk = flags.includes('🇭🇰');
  const hasTw = flags.includes('🇹🇼');
  const hasCn = flags.includes('🇨🇳');
  const hasJp = flags.includes('🇯🇵');
  const hasKr = flags.includes('🇰🇷');

  // Shared CJK iteration symbol `々` carries Japanese reading `noma` across all 4 flags.
  if (char === '々' && hasJp) {
    const text = hepburnToHiragana(extractFirstReadingToken(reading)) ?? 'のま';
    return { lang: 'ja-JP', text, voiceLangPrefixes: ['ja-jp', 'ja'] };
  }

  if (hasHk && !hasTw && !hasCn) {
    return {
      lang: 'zh-HK',
      text: bopomofoToSpeakable(char) ?? char,
      voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'],
    };
  }
  if (hasHk) {
    if (uiLang === 'zh-TW' && hasTw) {
      return {
        lang: 'zh-TW',
        text: resolveMandarinCharText(char, reading),
        voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant'],
      };
    }
    if (uiLang === 'zh-CN' && hasCn) {
      return {
        lang: 'zh-CN',
        text: resolveMandarinCharText(char, reading),
        voiceLangPrefixes: ['zh-cn', 'zh-hans-cn', 'zh-hans', 'zh'],
      };
    }
    return {
      lang: 'zh-HK',
      text: bopomofoToSpeakable(char) ?? char,
      voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'],
    };
  }
  if (hasTw && !hasCn) {
    return {
      lang: 'zh-TW',
      text: resolveMandarinCharText(char, reading),
      voiceLangPrefixes: ['zh-tw', 'zh-hant-tw', 'zh-hant'],
    };
  }
  if (hasCn && hasTw) {
    const text = resolveMandarinCharText(char, reading);
    return uiLang === 'zh-TW'
      ? { lang: 'zh-TW', text, voiceLangPrefixes: ['zh-tw', 'zh-cn', 'zh'] }
      : { lang: 'zh-CN', text, voiceLangPrefixes: ['zh-cn', 'zh-tw', 'zh'] };
  }
  if (hasCn) {
    return {
      lang: 'zh-CN',
      text: resolveMandarinCharText(char, reading),
      voiceLangPrefixes: ['zh-cn', 'zh-hans-cn', 'zh-hans', 'zh'],
    };
  }
  if (hasJp) {
    const smallOrSymbol = kanaToSpeakable(char);
    const text = smallOrSymbol
      ? (JAPANESE_SYMBOL_SPEAKABLE[char]
          ? hepburnToHiragana(extractFirstReadingToken(reading)) ?? smallOrSymbol
          : smallOrSymbol)
      : SPEAKABLE_KANA_RE.test(char)
        ? char
        : extractScriptToken(reading, SPEAKABLE_KANA_RE) ??
          hepburnToHiragana(extractFirstReadingToken(reading)) ??
          char;
    return { lang: 'ja-JP', text, voiceLangPrefixes: ['ja-jp', 'ja'] };
  }
  if (hasKr) {
    const jamoText = hangulJamoToSpeakable(char);
    const text = jamoText
      ? jamoText
      : HANGUL_SYLLABLE_RE.test(char)
        ? char
        : extractScriptToken(reading, HANGUL_SYLLABLE_RE) ??
          romanizedKoreanToHangul(extractFirstReadingToken(reading)) ??
          char;
    return { lang: 'ko-KR', text, voiceLangPrefixes: ['ko-kr', 'ko'] };
  }
  if (uiLang === 'zh-HK') {
    return {
      lang: 'zh-HK',
      text: bopomofoToSpeakable(char) ?? char,
      voiceLangPrefixes: ['zh-hk', 'yue-hk', 'yue', 'zh-hant-hk'],
    };
  }
  return {
    lang: 'zh-CN',
    text: resolveMandarinCharText(char, reading),
    voiceLangPrefixes: ['zh'],
  };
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

const TTS_API_LANG_BY_BCP47: Readonly<Record<string, string>> = {
  'zh-tw': 'zh-TW',
  'zh-hant-tw': 'zh-TW',
  'zh-cn': 'zh-CN',
  'zh-hk': 'zh-HK',
  'zh-hant-hk': 'zh-HK',
  'yue-hk': 'zh-HK',
  yue: 'zh-HK',
  'ja-jp': 'ja',
  'ko-kr': 'ko',
};

export function buildTtsAudioUrl(lang: string, text: string): string | null {
  const apiLang = TTS_API_LANG_BY_BCP47[lang.toLowerCase()];
  if (!apiLang) return null;
  const cleaned = String(text || '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || Array.from(cleaned).length > TTS_MAX_TEXT_LENGTH) return null;
  return `/api/tts?lang=${encodeURIComponent(apiLang)}&text=${encodeURIComponent(cleaned)}`;
}

function ensureVoicesWarmed(synth: SpeechSynthesis): void {
  if (voicesWarmed) return;
  voicesWarmed = true;
  try {
    if (typeof synth.getVoices === 'function') {
      const initial = synth.getVoices();
      if (initial?.length) cachedVoices = initial;
    }
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', () => {
        try {
          const next = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
          if (next?.length) cachedVoices = next;
        } catch { /* ignore */ }
      });
    }
  } catch { /* ignore */ }
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window && window.speechSynthesis) {
  ensureVoicesWarmed(window.speechSynthesis);
}

function getAvailableVoices(synth: SpeechSynthesis): SpeechSynthesisVoice[] {
  try {
    const live = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    if (live?.length) {
      cachedVoices = live;
      return live;
    }
  } catch { /* ignore */ }
  return cachedVoices;
}

function cancelSpeechSynthesisSafely(synth: SpeechSynthesis): void {
  // WebKit (iPadOS/iOS/macOS Safari) and Chrome silently drop a subsequent speak() call
  // if cancel() is invoked while speechSynthesis is already idle.
  // Only cancel when speaking/pending is true (or in legacy test mocks without boolean flags).
  const hasStateFlags = typeof synth.speaking === 'boolean' || typeof synth.pending === 'boolean';
  if (hasStateFlags && !synth.speaking && !synth.pending) return;
  try { synth.cancel(); } catch { /* ignore */ }
}

function detachSharedAudioHandlers(audio: HTMLAudioElement): void {
  audio.onplaying = null;
  audio.onended = null;
  audio.onerror = null;
  audio.onloadedmetadata = null;
}

function canUseServerTtsAudio(): boolean {
  if (typeof window === 'undefined' || typeof Audio !== 'function') return false;
  return Date.now() >= serverTtsUnavailableUntil;
}

export function resetPronunciationAudioStateForTest(): void {
  stopPronunciationSpeech();
  sharedAudio = null;
  activeAudioUrl = null;
  cachedVoices = [];
  voicesWarmed = false;
  serverTtsUnavailableUntil = 0;
}

export function stopPronunciationSpeech(): void {
  speakSeq += 1;
  activeUtterance = null;
  if (activeTimer != null) {
    clearTimeout(activeTimer);
    activeTimer = null;
  }
  if (sharedAudio) {
    detachSharedAudioHandlers(sharedAudio);
    try { sharedAudio.pause(); } catch { /* ignore */ }
    if (sharedAudio.readyState !== 0) {
      try { sharedAudio.currentTime = 0; } catch { /* ignore */ }
    }
  }
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) return;
  cancelSpeechSynthesisSafely(window.speechSynthesis);
}

function speakWithWebSpeech(
  target: SpeechTarget,
  seq: number,
  callbacks: SpeakCallbacks | undefined,
  timeoutMs: number
): boolean {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) return false;
  const UtteranceCtor =
    typeof SpeechSynthesisUtterance !== 'undefined'
      ? SpeechSynthesisUtterance
      : (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
  if (typeof UtteranceCtor !== 'function') return false;

  const synth = window.speechSynthesis;
  ensureVoicesWarmed(synth);

  const utterance = new UtteranceCtor(target.text);
  utterance.lang = target.lang;
  utterance.rate = 0.9;
  try {
    const voices = getAvailableVoices(synth);
    const voice = pickBestVoice(voices, target.voiceLangPrefixes);
    if (voice) utterance.voice = voice;
  } catch { /* ignore */ }

  let finished = false;
  const finish = () => {
    if (finished || seq !== speakSeq) return;
    finished = true;
    if (activeUtterance === utterance) activeUtterance = null;
    if (activeTimer != null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    callbacks?.onEnd?.();
  };

  utterance.onstart = () => { if (seq === speakSeq) callbacks?.onStart?.(); };
  utterance.onend = finish;
  utterance.onerror = finish;
  activeUtterance = utterance;
  activeTimer = setTimeout(finish, timeoutMs);

  try {
    if (synth.paused === true && typeof synth.resume === 'function') {
      try { synth.resume(); } catch { /* ignore */ }
    }
    synth.speak(utterance);
    return true;
  } catch {
    finish();
    return false;
  }
}

function speakTarget(
  target: SpeechTarget,
  callbacks: SpeakCallbacks | undefined,
  timeoutMs: number
): boolean {
  const ttsUrl = canUseServerTtsAudio() ? buildTtsAudioUrl(target.lang, target.text) : null;
  if (!ttsUrl) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !window.speechSynthesis) return false;
    const UtteranceCtor =
      typeof SpeechSynthesisUtterance !== 'undefined'
        ? SpeechSynthesisUtterance
        : (window as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance }).SpeechSynthesisUtterance;
    if (typeof UtteranceCtor !== 'function') return false;
    stopPronunciationSpeech();
    return speakWithWebSpeech(target, speakSeq, callbacks, timeoutMs);
  }

  stopPronunciationSpeech();
  const seq = speakSeq;
  if (!sharedAudio) {
    sharedAudio = new Audio();
    sharedAudio.preload = 'auto';
    if ('playsInline' in sharedAudio) {
      try { (sharedAudio as HTMLAudioElement & { playsInline: boolean }).playsInline = true; } catch { /* ignore */ }
    }
    if (typeof sharedAudio.setAttribute === 'function') {
      try { sharedAudio.setAttribute('playsinline', ''); } catch { /* ignore */ }
    }
  }
  const audio = sharedAudio;
  let started = false;
  let finished = false;
  let fellBack = false;

  const finish = () => {
    if (finished || seq !== speakSeq) return;
    finished = true;
    detachSharedAudioHandlers(audio);
    if (activeTimer != null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    callbacks?.onEnd?.();
  };

  const fallbackToWebSpeech = (markServerUnavailable: boolean) => {
    if (fellBack || finished || seq !== speakSeq) return;
    fellBack = true;
    detachSharedAudioHandlers(audio);
    try { audio.pause(); } catch { /* ignore */ }
    if (activeTimer != null) {
      clearTimeout(activeTimer);
      activeTimer = null;
    }
    if (markServerUnavailable) {
      serverTtsUnavailableUntil = Date.now() + SERVER_TTS_COOLDOWN_MS;
    }
    const ok = speakWithWebSpeech(target, seq, callbacks, timeoutMs);
    if (!ok) {
      finished = true;
      callbacks?.onEnd?.();
    }
  };

  audio.onplaying = () => {
    if (seq !== speakSeq || started) return;
    started = true;
    callbacks?.onStart?.();
  };
  audio.onloadedmetadata = () => {
    if (seq !== speakSeq || finished || fellBack) return;
    if (Number.isFinite(audio.duration) && audio.duration > 0) {
      const neededMs = Math.max(timeoutMs, Math.ceil(audio.duration * 1000) + 1500);
      if (activeTimer != null) clearTimeout(activeTimer);
      activeTimer = setTimeout(finish, neededMs);
    }
  };
  audio.onended = finish;
  audio.onerror = () => fallbackToWebSpeech(true);

  activeTimer = setTimeout(finish, Math.max(timeoutMs, 4000));
  const canReuseLoadedSrc =
    activeAudioUrl === ttsUrl &&
    !audio.error &&
    typeof audio.readyState === 'number' &&
    audio.readyState >= 2;
  if (canReuseLoadedSrc) {
    try { audio.currentTime = 0; } catch { /* ignore */ }
  } else {
    activeAudioUrl = ttsUrl;
    audio.src = ttsUrl;
  }

  try {
    // Must call play() synchronously inside the user gesture so iPadOS/iOS Safari unlocks audio.
    const playResult = audio.play();
    if (playResult && typeof playResult.then === 'function') {
      playResult.catch((err: unknown) => {
        if (seq !== speakSeq) return;
        const name = (err as { name?: string } | null)?.name;
        if (name === 'AbortError') return;
        // NotAllowedError means browser blocked autoplay (not a server failure).
        fallbackToWebSpeech(name !== 'NotAllowedError');
      });
    }
    return true;
  } catch {
    fallbackToWebSpeech(true);
    return !finished;
  }
}

export function speakRegionalReading(
  item: RegionalReading,
  char: string,
  uiLang?: LangCode,
  callbacks?: SpeakCallbacks
): boolean {
  const target = resolveSpeechTarget(item, char, uiLang);
  if (!target.text.trim()) return false;
  return speakTarget(target, callbacks, 2500);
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

function normalizeRegionalText(region: 'cn' | 'tw' | 'hk' | 'jp' | 'kr', trimmed: string): string {
  if (Array.from(trimmed).length !== 1) return trimmed;
  if (region === 'kr') return hangulJamoToSpeakable(trimmed) ?? trimmed;
  if (region === 'jp') return kanaToSpeakable(trimmed) ?? trimmed;
  return bopomofoToSpeakable(trimmed) ?? trimmed;
}

export function speakRegionalText(
  region: 'cn' | 'tw' | 'hk' | 'jp' | 'kr',
  text: string,
  callbacks?: SpeakCallbacks
): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;

  const cfg = REGIONAL_TEXT_SPEECH_CONFIG[region];
  if (!cfg) return false;

  const normalizedText = normalizeRegionalText(region, trimmed);
  const timeoutMs = Math.max(4000, Math.min(12000, normalizedText.length * 450));
  return speakTarget(
    { lang: cfg.lang, text: normalizedText, voiceLangPrefixes: cfg.voiceLangPrefixes },
    callbacks,
    timeoutMs
  );
}
