"""Exact Python port of `src/lib/utils/zhuyin.ts` for 100.0% guaranteed alignment."""
import re
import unicodedata

from .text_utils import has_hanzi_char, is_zhuyin_hanzi

# ---------------------------------------------------------------------------
# Exact Python port of `src/lib/utils/zhuyin.ts` for 100.0% guaranteed alignment
# ---------------------------------------------------------------------------
TONE_VOWELS = {
    "a": "āáǎàa",
    "e": "ēéěèe",
    "i": "īíǐìi",
    "o": "ōóǒòo",
    "u": "ūúǔùu",
    "ü": "ǖǘǚǜü",
}
PINYIN_TONE_MAP = {
    "ā": ("a", 1), "á": ("a", 2), "ǎ": ("a", 3), "à": ("a", 4),
    "ē": ("e", 1), "é": ("e", 2), "ě": ("e", 3), "è": ("e", 4),
    "ī": ("i", 1), "í": ("i", 2), "ǐ": ("i", 3), "ì": ("i", 4),
    "ō": ("o", 1), "ó": ("o", 2), "ǒ": ("o", 3), "ò": ("o", 4),
    "ū": ("u", 1), "ú": ("u", 2), "ǔ": ("u", 3), "ù": ("u", 4),
    "ǖ": ("ü", 1), "ǘ": ("ü", 2), "ǚ": ("ü", 3), "ǜ": ("ü", 4), "ü": ("ü", 0),
    "ń": ("n", 2), "ň": ("n", 3), "ǹ": ("n", 4),
    "ḿ": ("m", 2),
    "ê": ("ê", 0), "ế": ("ê", 2), "ề": ("ê", 4),
}

ZHUYIN_INITIALS = [
    ("zh", "ㄓ"), ("ch", "ㄔ"), ("sh", "ㄕ"),
    ("b", "ㄅ"), ("p", "ㄆ"), ("m", "ㄇ"), ("f", "ㄈ"),
    ("d", "ㄉ"), ("t", "ㄊ"), ("n", "ㄋ"), ("l", "ㄌ"),
    ("g", "ㄍ"), ("k", "ㄎ"), ("h", "ㄏ"),
    ("j", "ㄐ"), ("q", "ㄑ"), ("x", "ㄒ"),
    ("r", "ㄖ"), ("z", "ㄗ"), ("c", "ㄘ"), ("s", "ㄙ"),
]
ZHUYIN_FINALS = {
    "a": "ㄚ", "o": "ㄛ", "e": "ㄜ", "ê": "ㄝ",
    "ai": "ㄞ", "ei": "ㄟ", "ao": "ㄠ", "ou": "ㄡ",
    "an": "ㄢ", "en": "ㄣ", "ang": "ㄤ", "eng": "ㄥ", "er": "ㄦ",
    "i": "ㄧ", "ia": "ㄧㄚ", "io": "ㄧㄛ", "ie": "ㄧㄝ", "iai": "ㄧㄞ",
    "iao": "ㄧㄠ", "iu": "ㄧㄡ", "iou": "ㄧㄡ", "ian": "ㄧㄢ", "in": "ㄧㄣ",
    "iang": "ㄧㄤ", "ing": "ㄧㄥ", "iong": "ㄩㄥ",
    "u": "ㄨ", "ua": "ㄨㄚ", "uo": "ㄨㄛ", "uai": "ㄨㄞ", "ui": "ㄨㄟ",
    "uei": "ㄨㄟ", "uan": "ㄨㄢ", "un": "ㄨㄣ", "uen": "ㄨㄣ",
    "uang": "ㄨㄤ", "ueng": "ㄨㄥ", "ong": "ㄨㄥ",
    "ü": "ㄩ", "üe": "ㄩㄝ", "üan": "ㄩㄢ", "ün": "ㄩㄣ",
}
ZHUYIN_STANDALONE = {
    "zhi": "ㄓ", "chi": "ㄔ", "shi": "ㄕ", "ri": "ㄖ",
    "zi": "ㄗ", "ci": "ㄘ", "si": "ㄙ",
    "yi": "ㄧ", "ya": "ㄧㄚ", "yo": "ㄧㄛ", "ye": "ㄧㄝ", "yai": "ㄧㄞ",
    "yao": "ㄧㄠ", "you": "ㄧㄡ", "yan": "ㄧㄢ", "yin": "ㄧㄣ",
    "yang": "ㄧㄤ", "ying": "ㄧㄥ", "yong": "ㄩㄥ",
    "wu": "ㄨ", "wa": "ㄨㄚ", "wo": "ㄨㄛ", "wai": "ㄨㄞ", "wei": "ㄨㄟ",
    "wan": "ㄨㄢ", "wen": "ㄨㄣ", "wang": "ㄨㄤ", "weng": "ㄨㄥ",
    "yu": "ㄩ", "yue": "ㄩㄝ", "yuan": "ㄩㄢ", "yun": "ㄩㄣ",
    "er": "ㄦ", "r": "ㄦ",
    "m": "ㄇ", "hm": "ㄏㄇ", "n": "ㄋ", "ng": "ㄫ", "hng": "ㄏㄫ",
}
ZHUYIN_TONES = {1: "", 2: "ˊ", 3: "ˇ", 4: "ˋ", 5: "˙"}

PINYIN_SYL_RE = re.compile(r"([a-zA-ZüÜvV:]+)([1-5])")
BOPOMOFO_RE = re.compile(r"[\u3105-\u312F]")
BOPOMOFO_TOKEN_RE = re.compile(r"˙?[\u3105-\u312F]+[ˊˇˋ˙]?")
KANA_RE = re.compile(r"[\u3041-\u309F\u30A1-\u30FF]")
HANGUL_RE = re.compile(r"[\uAC00-\uD7A3\u3131-\u3163]")
NON_MANDARIN_DIACRITIC_RE = re.compile(r"[âîôûÂÎÔÛ\u030d\u0358\u030b\u030f\u207f]")
LETTER_HYPHEN_RE = re.compile(r"[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]-[A-Za-z\u00C0-\u024F\u1E00-\u1EFF]|--")
JYUTPING_TONE_DIGIT_RE = re.compile(r"[A-Za-z\u00C0-\u024F][6-9]\b")
NON_MANDARIN_TOKEN_RE = re.compile(
    r"^(?:chh|kh|ph|th|ts|ng[aeiouāáǎàēéěèīíǐìōóǒòūúǔù])|[ptkhm]$",
    re.I,
)
VALID_PINYIN_WORD_RE = re.compile(
    r"^[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ]"
    r"(?:[uU]:|[A-Za-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ'’0-5])*$"
)
NUMERIC_OR_RANGE_TOKEN_RE = re.compile(r"^\d+(?:[:\-–—~～.,/]\d+)*$")
TOKEN_DELIM_RE = re.compile(r"[\s,.;:!?()[\]{}\"“”‘’「」『』（）【】《》，。！？；：、…—–~～·・/]+")


def numbered_syllable_to_toned(syl: str, tone: int) -> str:
    s = syl.replace("u:", "ü").replace("U:", "Ü").replace("v", "ü").replace("V", "Ü")
    low = s.lower()
    if tone < 1 or tone > 5:
        return s
    idx = -1
    if "a" in low:
        idx = low.index("a")
    elif "e" in low:
        idx = low.index("e")
    elif "ou" in low:
        idx = low.index("o")
    else:
        for i in range(len(low) - 1, -1, -1):
            if low[i] in TONE_VOWELS:
                idx = i
                break
    if idx < 0:
        return s
    ch = low[idx]
    rep = TONE_VOWELS[ch][tone - 1]
    if s[idx].isupper():
        rep = rep.upper()
    return s[:idx] + rep + s[idx + 1 :]


def numbered_pinyin_to_toned(text: str) -> str:
    return PINYIN_SYL_RE.sub(lambda m: numbered_syllable_to_toned(m.group(1), int(m.group(2))), text)


def parse_pinyin_syllable(raw: str):
    s = unicodedata.normalize("NFC", raw.strip()).lower()
    if not s:
        return None
    s = s.replace("u:", "ü").replace("v", "ü")
    tone = 0
    tone_count = 0
    if s[-1] in "012345":
        d = int(s[-1])
        tone = 5 if d == 0 else d
        tone_count += 1
        s = s[:-1]
    base_parts = []
    for ch in s:
        if "a" <= ch <= "z":
            base_parts.append(ch)
        elif ch in PINYIN_TONE_MAP:
            b, t = PINYIN_TONE_MAP[ch]
            base_parts.append(b)
            if t > 0:
                if tone == 0:
                    tone = t
                tone_count += 1
        elif ch in ("\u0304", "\u0301", "\u030c", "\u0300"):
            ct = {"\u0304": 1, "\u0301": 2, "\u030c": 3, "\u0300": 4}[ch]
            if tone == 0:
                tone = ct
            tone_count += 1
        else:
            return None
    base = "".join(base_parts)
    if not base or tone_count > 1:
        return None
    return (base, tone or 5, tone_count)


def base_to_zhuyin_body(base: str) -> str:
    if not base:
        return ""
    if base in ZHUYIN_STANDALONE:
        return ZHUYIN_STANDALONE[base]
    init = ""
    rest = base
    for pfx, zh in ZHUYIN_INITIALS:
        if rest.startswith(pfx):
            init = zh
            rest = rest[len(pfx):]
            break
    if init in ("ㄐ", "ㄑ", "ㄒ"):
        if rest.startswith("u"):
            rest = "ü" + rest[1:]
        if not rest.startswith("i") and not rest.startswith("ü"):
            return ""
    elif init in ("ㄓ", "ㄔ", "ㄕ", "ㄖ", "ㄗ", "ㄘ", "ㄙ"):
        if rest.startswith("i") or rest.startswith("ü"):
            return ""
    elif init in ("ㄍ", "ㄎ", "ㄏ"):
        if rest.startswith("i") or rest.startswith("ü"):
            return ""
    elif init in ("ㄅ", "ㄆ", "ㄇ", "ㄈ", "ㄉ", "ㄊ"):
        if rest.startswith("ü") or (init == "ㄈ" and rest.startswith("i")):
            return ""
    if rest == "o" and init and init not in ("ㄅ", "ㄆ", "ㄇ", "ㄈ"):
        return ""
    fin = ZHUYIN_FINALS.get(rest, "") if rest else ""
    if not fin:
        return ""
    return init + fin


def pinyin_syllable_to_zhuyin(raw: str, allow_erhua: bool = False) -> str:
    parsed = parse_pinyin_syllable(raw)
    if not parsed:
        return ""
    base, tone, _ = parsed
    body = base_to_zhuyin_body(base)
    if body:
        mark = ZHUYIN_TONES.get(tone, "")
        return f"{mark}{body}" if tone == 5 else f"{body}{mark}"
    if allow_erhua and len(base) > 2 and base.endswith("r"):
        stem = base_to_zhuyin_body(base[:-1])
        if stem:
            mark = ZHUYIN_TONES.get(tone, "")
            return f"{mark}{stem}ㄦ" if tone == 5 else f"{stem}{mark}ㄦ"
    return ""


def _segment_contiguous_pinyin(chunk: str):
    n = len(chunk)
    if n == 0:
        return []
    if NON_MANDARIN_TOKEN_RE.search(chunk) and chunk.lower() != "m":
        return None
    if pinyin_syllable_to_zhuyin(chunk, allow_erhua=True):
        return [chunk]
    INF = 10**9
    dp_cnt = [INF] * (n + 1)
    dp_pen = [INF] * (n + 1)
    prev = [-1] * (n + 1)
    dp_cnt[0] = 0
    dp_pen[0] = 0
    for i in range(n):
        if dp_cnt[i] == INF:
            continue
        max_len = min(7, n - i)
        for length in range(1, max_len + 1):
            sl = chunk[i : i + length]
            low = sl.lower()
            if low == "r" and i + length < n:
                continue
            if low in ("m", "n") and n > 1:
                continue
            parsed = parse_pinyin_syllable(sl)
            if not parsed or not base_to_zhuyin_body(parsed[0]):
                continue
            nxt = i + length
            cand_cnt = dp_cnt[i] + 1
            first_c = parsed[0][0]
            starts_cons = ("a" <= first_c <= "z") and first_c not in "aeiou"
            pen = dp_pen[i] + (10 if i > 0 and not starts_cons else 0) + (1 if parsed[2] == 0 else 0)
            if cand_cnt < dp_cnt[nxt] or (cand_cnt == dp_cnt[nxt] and pen < dp_pen[nxt]):
                dp_cnt[nxt] = cand_cnt
                dp_pen[nxt] = pen
                prev[nxt] = i
    if dp_cnt[n] == INF:
        return None
    out = []
    cur = n
    while cur > 0:
        out.append(chunk[prev[cur] : cur])
        cur = prev[cur]
    out.reverse()
    return out


def segment_pinyin_word(raw: str):
    cleaned = unicodedata.normalize("NFC", raw.strip())
    if not cleaned:
        return None
    if (
        NON_MANDARIN_DIACRITIC_RE.search(cleaned)
        or LETTER_HYPHEN_RE.search(cleaned)
        or JYUTPING_TONE_DIGIT_RE.search(cleaned)
    ):
        return None
    parts = [p for p in re.split(r"['’]+", cleaned) if p]
    if not parts:
        return None
    res = []
    for part in parts:
        segs = _segment_contiguous_pinyin(part)
        if not segs:
            return None
        res.extend(segs)
    return res


def normalize_zhuyin_syllable(raw: str) -> str:
    s = raw.strip()
    if not s:
        return ""
    if s.endswith("˙") and not s.startswith("˙"):
        return "˙" + s[:-1]
    return s


def pinyin_to_zhuyin_syllables(text: str) -> list[str]:
    raw = (text or "").strip()
    if not raw:
        return []
    if BOPOMOFO_RE.search(raw):
        zh_part = " ".join(seg for seg in raw.split("·") if BOPOMOFO_RE.search(seg)) if "·" in raw else raw
        return [normalize_zhuyin_syllable(m) for m in BOPOMOFO_TOKEN_RE.findall(zh_part) if m]
    nfc = unicodedata.normalize("NFC", raw)
    if (
        has_hanzi_char(nfc)
        or KANA_RE.search(nfc)
        or HANGUL_RE.search(nfc)
        or NON_MANDARIN_DIACRITIC_RE.search(nfc)
        or LETTER_HYPHEN_RE.search(nfc)
        or JYUTPING_TONE_DIGIT_RE.search(nfc)
    ):
        return []
    without_notes = re.sub(r"\s*·\s*[^·]*\b(?:tone|rising|falling|dipping|neutral)\b[^·]*", "", nfc, flags=re.I)
    without_notes = re.sub(r"\([^)]*\b(?:tone|rising|falling|dipping|neutral|marks|with)\b[^)]*\)", "", without_notes, flags=re.I)
    without_notes = re.sub(r"([a-zA-ZāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜüêếềńňǹḿĀÁǍÀĒÉĚÈĪÍǏÌŌÓǑÒŪÚǓÙǕǗǙǛÜÊẾỀ0-5]):(?=\s|$|[”\"」』）)])", r"\1 ", without_notes).strip()
    if not without_notes:
        return []
    tokens = [tok.strip("'’") for tok in TOKEN_DELIM_RE.split(without_notes)]
    tokens = [tok for tok in tokens if tok]
    if not tokens:
        return []
    out = []
    marked_tone_count = 0
    for tok in tokens:
        if NUMERIC_OR_RANGE_TOKEN_RE.match(tok):
            continue
        if not VALID_PINYIN_WORD_RE.match(tok):
            return []
        segs = segment_pinyin_word(tok)
        if not segs:
            return []
        for seg in segs:
            parsed = parse_pinyin_syllable(seg)
            if not parsed:
                return []
            if parsed[2] > 0:
                marked_tone_count += 1
            zh = pinyin_syllable_to_zhuyin(seg, allow_erhua=True)
            if not zh:
                return []
            out.append(zh)
    if not out:
        return []
    if len(out) >= 3 and marked_tone_count == 0:
        return []
    return out


def align_zhuyin_to_text_ok(text: str, reading: str) -> bool:
    if not text or not reading:
        return False
    if BOPOMOFO_RE.search(text):
        return False
    raw_sylls = pinyin_to_zhuyin_syllables(reading)
    if not raw_sylls:
        return False
    hanzi_cnt = sum(1 for c in text if is_zhuyin_hanzi(c))
    if hanzi_cnt == 0:
        return False
    sylls = raw_sylls
    if hanzi_cnt > len(raw_sylls):
        expanded = []
        for syl in raw_sylls:
            if len(syl) > 1 and syl.endswith("ㄦ"):
                expanded.extend((syl[:-1], "ㄦ"))
            else:
                expanded.append(syl)
        if len(expanded) == hanzi_cnt:
            sylls = expanded
    return len(sylls) == hanzi_cnt


def numbered_pinyin_to_zhuyin(pin: str) -> str:
    toks = pin.strip().split()
    if not toks:
        return ""
    out = []
    for t in toks:
        z = pinyin_syllable_to_zhuyin(t, allow_erhua=False)
        if not z:
            return ""
        out.append(z)
    return " ".join(out)


def toned_pinyin_to_zhuyin(toned_pin: str) -> str:
    toks = toned_pin.strip().split()
    if not toks:
        return ""
    out = []
    for tok in toks:
        z = pinyin_syllable_to_zhuyin(tok, allow_erhua=False)
        if not z:
            return ""
        out.append(z)
    return " ".join(out)


# ---------------------------------------------------------------------------
# Japanese Kana + Romaji helper
# ---------------------------------------------------------------------------
