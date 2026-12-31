"""OpenCC converters, quality filters, script checks, gloss cleaners, and JP/KR romanizers."""
import re
from pathlib import Path

from opencc import OpenCC
import pykakasi

REPO_ROOT = Path(__file__).resolve().parents[2]
CORP_DIR = Path("/tmp/sinosphere-corpora")
OUT_DIR = Path("/tmp/sinosphere-lexicon-shards/lexicon/v1")

CC_S2TWP = OpenCC("s2twp")
CC_S2TW = OpenCC("s2tw")
CC_S2HK = OpenCC("s2hk")
CC_T2TW = OpenCC("t2tw")
CC_T2HK = OpenCC("t2hk")
CC_T2S = OpenCC("t2s")
CC_TW2SP = OpenCC("tw2sp")
KKS = pykakasi.kakasi()

# Strictly Japanese-only Shinjitai -> Taiwan Traditional map (used for JP cognate matching & sanitizing leaks)
SHINJITAI_TO_TW = {
    "実": "實", "駅": "驛", "読": "讀", "広": "廣", "仏": "佛", "黒": "黑",
    "気": "氣", "売": "賣", "転": "轉", "軽": "輕", "鉄": "鐵", "変": "變",
    "伝": "傳", "払": "拂", "圧": "壓", "囲": "圍", "塩": "鹽", "増": "增",
    "処": "處", "壱": "壹", "対": "對", "専": "專", "届": "屆", "属": "屬",
    "沢": "澤", "浜": "濱", "満": "滿", "滝": "瀧", "済": "濟", "渋": "澀",
    "渓": "溪", "浅": "淺", "浄": "淨", "湾": "灣", "湿": "濕", "絵": "繪",
    "経": "經", "総": "總", "続": "續", "継": "繼", "繊": "纖", "縁": "緣",
    "縄": "繩", "縦": "縱", "県": "縣", "聴": "聽", "脳": "腦", "臓": "臟",
    "蔵": "藏", "薬": "藥", "観": "觀", "覚": "覺", "覧": "覽", "訳": "譯",
    "証": "證", "譲": "讓", "豊": "豐", "賛": "贊", "辺": "邊", "遅": "遲",
    "鉱": "礦", "銭": "錢", "録": "錄", "鎮": "鎭", "関": "關", "閲": "閱",
    "闘": "鬥", "険": "險", "随": "隨", "隠": "隱", "雑": "雜", "霊": "靈",
    "静": "靜", "駆": "驅", "騒": "騷", "験": "驗", "髪": "髮", "鶏": "雞",
    "麦": "麥", "麺": "麵", "黙": "默", "点": "點", "党": "黨", "斉": "齊",
    "斎": "齋", "歯": "齒", "齢": "齡", "竜": "龍", "亀": "龜", "図": "圖",
    "団": "團", "声": "聲", "学": "學", "国": "國", "来": "來", "発": "發",
    "歴": "歷", "暦": "曆", "晩": "晚", "桜": "櫻", "栄": "榮", "営": "營",
    "応": "應", "仮": "假", "価": "價", "拡": "擴", "楽": "樂", "勧": "勸",
    "歓": "歡", "帰": "歸", "戯": "戲", "挙": "舉", "拠": "據", "暁": "曉",
    "区": "區", "径": "徑", "権": "權", "厳": "嚴", "剣": "劍", "検": "檢",
    "献": "獻", "顕": "顯", "効": "效", "号": "號", "砕": "碎", "剤": "劑",
    "参": "參", "惨": "慘", "桟": "棧", "蚕": "蠶", "残": "殘", "児": "兒",
    "辞": "辭", "写": "寫", "釈": "釋", "寿": "壽", "収": "收", "従": "從",
    "獣": "獸", "粛": "肅", "叙": "敘", "奨": "獎", "将": "將", "焼": "燒",
    "称": "稱", "乗": "乘", "剰": "剩", "壌": "壤", "嬢": "孃", "条": "條",
    "状": "狀", "畳": "疊", "醸": "釀", "嘱": "囑", "触": "觸", "寝": "寢",
    "尽": "盡", "粋": "粹", "酔": "醉", "穂": "穗", "髄": "髓", "枢": "樞",
    "数": "數", "瀬": "瀨", "摂": "攝", "戦": "戰", "潜": "潛", "践": "踐",
    "禅": "禪", "双": "雙", "壮": "壯", "争": "爭", "荘": "莊", "捜": "搜",
    "挿": "插", "巣": "巢", "痩": "瘦", "装": "裝", "堕": "墮", "体": "體",
    "帯": "帶", "滞": "滯", "択": "擇", "単": "單", "担": "擔", "胆": "膽",
    "弾": "彈", "断": "斷", "痴": "癡", "昼": "晝", "鋳": "鑄", "庁": "廳",
    "徴": "徵", "逓": "遞", "盗": "盜", "灯": "燈", "当": "當", "独": "獨",
    "弐": "貳", "悩": "惱", "廃": "廢", "拝": "拜", "抜": "拔", "蛮": "蠻",
    "舗": "舖", "宝": "寶", "毎": "每", "万": "萬", "戻": "戾", "弥": "彌",
    "薮": "藪", "与": "與", "誉": "譽", "揺": "搖", "様": "樣", "謡": "謠",
    "遥": "遙", "頼": "賴", "乱": "亂", "両": "兩", "猟": "獵", "緑": "綠",
    "涙": "淚", "塁": "壘", "励": "勵", "礼": "禮", "隷": "隸", "恋": "戀",
    "錬": "鍊", "炉": "爐", "労": "勞", "楼": "樓", "歩": "步",
}
SHINJITAI_TRANS = str.maketrans(SHINJITAI_TO_TW)

# ---------------------------------------------------------------------------
# Quality filters & text utilities
# ---------------------------------------------------------------------------
PROFANITY_RE = re.compile(
    r"\b(fuck\w*|shit\w*|cunt\w*|bitch\w*|asshole\w*|bastard\w*|whore\w*|slut\w*|"
    r"dickhead|dick\b|cock\b|cocksuck\w*|pussy\b|tits\b|boobs\b|blowjob|handjob|"
    r"masturbat\w*|ejaculat\w*|orgasm\w*|porn\w*|motherfuck\w*|nigger\w*|faggot\w*|"
    r"retard(?:ed)?|have\s+sex|sexual\s+intercourse|intercourse|make\s+love|"
    r"penis|vagina|vulva|clitoris|testicle\w*|scrotum|genital\w*|phallus|"
    r"fellatio|cunnilingus|sodomy|anal\s+sex|oral\s+sex|erection|horny|dildo|"
    r"prostitut\w*|brothel|bullshit|piss(?:ing|ed)?\b|obscene|profanity|expletive|"
    r"vulgar\s+(?:slang|expression|term|word|expletive)|male\s+organ|female\s+organ)\b",
    re.I,
)
ZH_PROFANITY_RE = re.compile(
    r"(操你|肏|屄|傻逼|牛逼|裝逼|装逼|草泥马|草泥馬|幹你|干你|靠北|靠腰|"
    r"屌|撚|仆街|冚家|柒頭|柒头|𨳒|𨳊|𨶙|𨳍|日㞗|吃㞗|㞗沒|㞗没|"
    r"鸡巴|雞巴|鸡掰|雞掰|机掰|機掰|他媽的|他妈的|媽的|妈的|你媽|你妈|"
    r"操蛋|滾蛋|滚蛋|王八蛋|臭婊|婊子|賣淫|卖淫|性交|做愛|做爱|打炮|"
    r"自慰|手淫|陰莖|阴茎|陰道|阴道|陽具|阳具|龜頭|龟头|勃起|射精|高潮)"
)
JA_PROFANITY_RE = re.compile(r"(ちんこ|まんこ|セックス|ファック|キチガイ|陰茎|性交|射精)")
KR_PROFANITY_RE = re.compile(r"(씨발|시발|병신|개새끼|좆|보지|자지|성교|음경)")

# Political propaganda, CCP slogans, & regional/ethnic slurs (rejected from tw & cn example sentences)
PROPAGANDA_SLUR_RE = re.compile(
    r"(黨和國家|党和国家|廉政建設|廉政建设|社會主義|社会主义|共產黨|共产党|"
    r"毛澤東|毛泽东|鄧小平|邓小平|習近平|习近平|無產階級|无产阶级|改革開放|改革开放|"
    r"馬克思|马克思|列寧|列宁|三中全會|三中全会|人民共和國|人民共和国|幹革命|干革命|"
    r"四渡赤水|中國特色|中国特色|黨中央|党中央|人民群眾|人民群众|解放軍|解放军|"
    r"文化大革命|階級鬥爭|阶级斗争|偉大復興|伟大复兴|黨的領導|党的领导|滿洲國|满洲国|"
    r"太土了|鄉巴佬|乡巴佬|支那|鬼子|棒子|台巴子|臺巴子|阿陸仔|死阿六|垃圾佬|"
    r"蠢豬|蠢猪|白痴|白癡|智障|賤人|贱人|滾開|滚开|東北話.*土|东北话.*土|"
    r"河南人.*偷|上海人.*小氣|上海人.*小气|臭子兒|臭子儿)"
)

VULGAR_TAGS = frozenset({
    "vulgar", "offensive", "slur", "derogatory", "profane", "obscene",
    "coarse", "taboo", "pejorative", "ethnic-slur", "dysphemistic",
    "漢語粗俗用語", "漢語髒話", "官話粗俗用語", "粵語粗俗用語", "粗俗", "髒話", "罵人",
})

NON_MANDARIN_TAG_RE = re.compile(
    r"(hokkien|min[-_ ]?(?:nan|dong|bei|zhong)|pe̍h|poj|tâi[-_ ]?lô|hakka|teochew|"
    r"\bwu\b|shanghainese|\bgan\b|\bxiang\b|\bjin\b|cantonese|jyutping|taishanese|"
    r"fuzhou|xiamen|quanzhou|zhangzhou|sixian|hailu|puxian|hainanese|leizhou|pinghua|"
    r"literary[-_ ]chinese|classical[-_ ]chinese|archaic|obsolete|wenyan|"
    r"閩南|闽南|台語|臺語|客家|吳語|吴语|粵語|粤语|潮州|晉語|晋语|贛語|赣语|湘語|湘语|白話字|文言)",
    re.I,
)

# Dialect characters/words that must NEVER appear in modern Taiwanese Mandarin (tw) sentences
DIALECT_CHARS_TW = frozenset("袂嗰啲嘅哋佢喺咗唔冇乜咁𫣆摎孲噃𠊎𢯭㑚儂嘸搿覅𢜶亻")
DIALECT_PHRASES_TW_RE = re.compile(
    r"(啥體|物事|辣海|囡仔|細孲|爺哀|豪𢜶|都係|係.*个|唔曉得|唔該|邊度|幾時|點解|冇錯|佢哋|我哋|你哋|喺度)"
)

# Non-Mandarin romanization markers (POJ, Hakka, Wu superscripts/subscripts, Jyutping)
# IMPORTANT: NEVER include valid Mandarin Pinyin syllables (like chē, sī, tī)!
NON_MANDARIN_ROMAN_RE = re.compile(
    r"([\u0358\u030dⁿ¹²³⁴⁵⁶⁷⁸⁹⁰₁₂₃₄₅₆₇₈₉₀]|m̄|"
    r"[âêîôûÂÊÎÔÛ][\u0300-\u030f]|"
    r"[a-zA-Z]+-[a-zA-Z]+-[a-zA-Z]+|"
    r"\b(?:goán|lāu|bô|khì|chhit|chhòng|ngiuk|ngài|hiáu|kóng|gheq|meq|laq|geq|seq|theq|tsy|jyut|keoi|m4|goi1|hou2|hai6)\b|"
    r"(?:chh|kh|ph|th|gh|ngi)[aeiou]|"
    r"[a-zA-Z][6789]\b)"
)

# Classical / archaic / dictionary-quote patterns rejected from modern tw/cn example sentences
CLASSICAL_SENT_RE = re.compile(
    r"([【】〈〉《》{}]|……|\.\.\.|<br>|陸⃝|臺⃝|"
    r"（[唐宋元明清漢魏晉南北朝隋周秦五代][^）]*）|"
    r"[唐宋元明清漢魏晉]·|出自《|^\S+[：:]\s*\S+也|"
    r"从.{1,3}聲|凡.{1,2}之屬|讀與.{1,2}同|"
    r"[曰矣兮乎焉哉]|之.{1,4}者也|者也[。！]?$|莫不|是以|弗能|乃有|不亦.{1,6}乎|"
    r"（[\u4e00-\u9fff]）)"
)

# Heavy Beijing / Northern colloquial erhua rejected from regions.tw sentences
BEIJING_ERHUA_RE = re.compile(
    r"([這那哪事會樣桌球勁子玩點一塊瓣塊門館哥姐門兒]兒|兒[呢吧了的，。！？])"
)

# Wiktionary meta-gloss rejection for phrase translations `t`
WIKT_META_GLOSS_RE = re.compile(
    r"(舊字體|旧字体|異體字|异体字|新字體|新字体|簡稱|简称|縮寫|缩写|同「|同“|"
    r"見「|參見|参见|方言|古字|通「|的漢字$|的汉字$|之同義詞|的截斷形式|的缩略形式|"
    r"的變體|的变体|漢字表記|漢語拼音|維基百科|维基百科|（見|（參見|省略|表記|略称|"
    r"諺漢|谚汉|混合表記|混合表记|諺文表記|谚文表记|韓文表記|韩文表记|韓語表記|韓國漢字|日本漢字|"
    r"旧称|当て字|異表記|の略|の古称|の異体|の旧字|の当て字|の俗称|に同じ|"
    r"의 한자|의 약자|의 준말|의 방언|의 옛말|의 고어|의 높임말|의 낮춤말|"
    r"指.+的人|原指|用來形容|用于|一種.+元素|一種.+植物|一種.+動物|一種.+魚|一種.+鳥|"
    r"部\+\d+畫|畫，共\d+畫|部件組合|Unicode|待分類|部首|画数|JIS|"
    r"classifier|alternative form|obsolete|archaic|dialect|surname|variant of)",
    re.I,
)

EN_STOPWORDS = frozenset({
    "a", "an", "the", "to", "of", "in", "on", "at", "for", "with", "by", "from",
    "as", "or", "and", "be", "is", "are", "was", "were", "it", "its", "one", "ones",
    "one's", "that", "this", "some", "something", "someone", "sb", "sth", "e.g", "etc",
    "fig", "lit", "coll", "tw", "pr", "cl", "used", "very", "more", "most", "make", "do",
    "get", "have", "take", "give", "go", "up", "out", "down", "into", "over", "person",
})


def is_vulgar_sense(sense: dict, entry: dict = None) -> bool:
    for key in ("tags", "raw_tags", "categories"):
        for val in sense.get(key) or ():
            v = str(val).strip()
            if v in VULGAR_TAGS or v.lower() in VULGAR_TAGS:
                return True
            if "粗俗" in v or "髒話" in v or "脏话" in v or "vulgar" in v.lower() or "slur" in v.lower():
                return True
    if entry:
        for key in ("tags", "raw_tags", "categories"):
            for val in entry.get(key) or ():
                v = str(val).strip()
                if v in VULGAR_TAGS or v.lower() in VULGAR_TAGS:
                    return True
                if "粗俗" in v or "髒話" in v or "脏话" in v:
                    return True
    return False


def is_clean_text(text: str, gloss: str = "") -> bool:
    if not text:
        return False
    if gloss and (PROFANITY_RE.search(gloss) or ZH_PROFANITY_RE.search(gloss)):
        return False
    if ZH_PROFANITY_RE.search(text) or JA_PROFANITY_RE.search(text) or KR_PROFANITY_RE.search(text):
        return False
    return True


def is_hanzi(ch: str) -> bool:
    cp = ord(ch)
    return (
        (0x3400 <= cp <= 0x4DBF)
        or (0x4E00 <= cp <= 0x9FFF)
        or (0xF900 <= cp <= 0xFAFF)
        or (0x20000 <= cp <= 0x33479)
    )


def is_zhuyin_hanzi(ch: str) -> bool:
    """Exact match to `isHanziChar` in `src/lib/utils/zhuyin.ts`."""
    cp = ord(ch)
    return (
        (0x3400 <= cp <= 0x4DBF)
        or (0x4E00 <= cp <= 0x9FFF)
        or (0xF900 <= cp <= 0xFAFF)
        or (0x20000 <= cp <= 0x323AF)
    )


def is_hangul_syllable(ch: str) -> bool:
    cp = ord(ch)
    return 0xAC00 <= cp <= 0xD7A3


def is_kana(ch: str) -> bool:
    cp = ord(ch)
    return (0x3041 <= cp <= 0x3096) or (0x30A1 <= cp <= 0x30FA) or cp in (0x30FC, 0x3005)


def has_cjk_char(s: str) -> bool:
    return any(is_hanzi(c) or is_kana(c) or is_hangul_syllable(c) for c in s)


def has_hanzi_char(s: str) -> bool:
    return any(is_hanzi(c) for c in s)


def has_japanese_script(s: str) -> bool:
    return any(is_kana(c) or is_hanzi(c) for c in s)


def has_hangul(s: str) -> bool:
    return any(is_hangul_syllable(c) for c in s)


def is_likely_raw_english(s: str) -> bool:
    s = (s or "").strip()
    if not s:
        return False
    if has_cjk_char(s) or any(0x3105 <= ord(c) <= 0x312F or 0x3131 <= ord(c) <= 0x3163 for c in s):
        return False
    return bool(re.search(r"[A-Za-z]{2,}", s))


def strip_unbalanced_tail(s: str) -> str:
    for op, cl in (("(", ")"), ("[", "]"), ("（", "）"), ("【", "】"), ("「", "」"), ("『", "』")):
        while s.count(op) > s.count(cl):
            idx = s.rfind(op)
            if idx >= 0:
                s = s[:idx].rstrip(" ;,/；，、-–—:")
            else:
                break
    return s


def clean_gloss(raw: str, max_len: int = 96) -> str:
    if not raw:
        return ""
    s = raw.strip()
    s = re.sub(r"\s*\(Classifier:[^)]*\)", "", s)
    s = re.sub(r"\s*CL:[^;/(]+", "", s)
    s = re.sub(r"\s*\(TW\)", "", s)
    s = re.sub(r"\s*\(Cantonese\)", "", s, flags=re.I)
    s = re.sub(r"\s+", " ", s).strip(" ;,/")
    if len(s) > max_len:
        cut = s[:max_len]
        for sep in ("; ", ", ", " "):
            idx = cut.rfind(sep)
            if idx >= max_len // 2:
                cut = cut[:idx]
                break
        s = cut.rstrip(" ;,/")
    s = strip_unbalanced_tail(s)
    return s.strip(" ;,/")


def clean_cjk_gloss(raw: str, max_len: int = 96) -> str:
    if not raw:
        return ""
    s = raw.replace("\n", " ").replace("\r", " ")
    s = re.sub(r"<br\s*/?>.*", "", s, flags=re.I)
    s = re.sub(r"[\s\u3000]+", " ", s).strip()
    s = re.sub(r"([。；，、！？])\s+", r"\1", s)
    s = s.strip(" ;,/；，、")
    if len(s) > max_len:
        cut = s[:max_len]
        for sep in ("。", "；", "、", "，", ". ", "; ", ", ", " "):
            idx = cut.rfind(sep)
            if idx >= max_len // 3:
                keep_sep = sep in ("。",)
                cut = cut[: idx + (1 if keep_sep else 0)]
                break
        s = cut.rstrip(" ;,/；，、")
    s = strip_unbalanced_tail(s)
    return s.strip(" ;,/；，、")


def clean_kangxi(raw: str, max_len: int = 92) -> str:
    s = raw.replace("\ueab1", "\n")
    s = re.sub(r"^《康熙字典》\s*〈[^〉]*〉\s*【[^】]*】\s*頁\d+第\d+\s*", "", s)
    m_gw = re.match(r"^\s*〔古文〕[：:][^\n]+\n+(.+)$", s, re.S)
    if m_gw and m_gw.group(1).strip():
        s = m_gw.group(1)
    s = re.sub(r"[\s\u3000]+", " ", s).strip()
    s = re.sub(r"([。；，、])\s+", r"\1", s)
    idx_an = s.find("〇按")
    if idx_an >= 10:
        s = s[:idx_an].strip()
    if len(s) > max_len:
        cut = s[:max_len]
        for sep in ("。", "；", "，"):
            idx = cut.rfind(sep)
            if idx >= max_len // 3:
                cut = cut[: idx + 1]
                break
        s = cut.strip()
    return s


def clean_moedict_reading(raw: str) -> str:
    """Strip MoeDict CSLD `<br>陸⃝...`, `臺⃝`, variant notes, fullwidth spaces."""
    if not raw:
        return ""
    s = re.split(r"<br\s*/?>|陸⃝|\(又音\)|（又音）|（語音）|（讀音）", raw, maxsplit=1)[0]
    s = s.replace("臺⃝", "").replace("(變)", "").replace("（變）", "").replace("\u3000", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s




TATOEBA_FURIGANA_RE = re.compile(r"\[([^|\]]+)\|([^\]]+)\]")


def parse_tatoeba_jpn_transcription(trans: str) -> str:
    return TATOEBA_FURIGANA_RE.sub(lambda m: m.group(2).replace("|", ""), trans).strip()


def jp_reading_with_romaji(text: str, kana: str = "") -> str:
    if not kana:
        res = KKS.convert(text)
        kana = "".join(item["hira"] for item in res).strip()
        rom = " ".join(item["hepburn"].strip() for item in res if item["hepburn"].strip())
    else:
        res = KKS.convert(kana)
        rom = "".join(item["hepburn"] for item in res).strip()
    rom = re.sub(r"\s+([,.!?。、！？])", r"\1", rom).strip()
    if kana and rom:
        return f"{kana} ({rom})"
    return kana or rom


# ---------------------------------------------------------------------------
# Korean Revised Romanization
# ---------------------------------------------------------------------------
KR_CHO_RR = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"]
KR_JUNG_RR = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"]
KR_JONG_RR = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"]
KR_JONG_LIAISON = {
    1: "g", 2: "kk", 4: "n", 7: "d", 8: "r", 16: "m", 17: "b",
    19: "s", 20: "ss", 22: "j", 23: "ch", 24: "k", 25: "t", 26: "p", 27: "",
}


def romanize_korean(text: str) -> str:
    cleaned = re.sub(r"\s*[（(][\u3400-\u9FFF\uF900-\uFAFF]+[）)]", "", text)
    chars = list(cleaned)
    out = []
    n = len(chars)
    for i, ch in enumerate(chars):
        cp = ord(ch)
        if 0xAC00 <= cp <= 0xD7A3:
            off = cp - 0xAC00
            l = off // 588
            v = (off % 588) // 28
            t = off % 28
            c_str = KR_CHO_RR[l]
            v_str = KR_JUNG_RR[v]
            t_str = KR_JONG_RR[t]
            if t != 0 and i + 1 < n and 0xAC00 <= ord(chars[i + 1]) <= 0xD7A3:
                nxt_l = (ord(chars[i + 1]) - 0xAC00) // 588
                if nxt_l == 11 and t in KR_JONG_LIAISON:
                    t_str = KR_JONG_LIAISON[t]
            out.append(c_str + v_str + t_str)
        elif ch in ".,!? ":
            out.append(ch)
        elif ch.isascii():
            out.append(ch)
    return re.sub(r"\s+", " ", "".join(out)).strip()


def english_content_tokens(s: str) -> set[str]:
    toks = set()
    for w in re.findall(r"[a-z]{3,}", (s or "").lower()):
        if w not in EN_STOPWORDS:
            toks.add(w)
            if w.endswith("s") and len(w) >= 4:
                toks.add(w[:-1])
            if w.endswith("ing") and len(w) >= 6:
                toks.add(w[:-3])
    return toks


def normalize_en_key(s: str) -> str:
    s = (s or "").lower().strip()
    s = re.sub(r"\([^)]*\)", "", s)
    s = re.sub(r"^(?:to |a |an |the )", "", s).strip()
    s = re.sub(r"[^a-z\s'-]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


# ---------------------------------------------------------------------------
# Main compiler
# ---------------------------------------------------------------------------
