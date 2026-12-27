#!/usr/bin/env python3
"""
Compile full-catalog Sinosphere Sans character lexicon R2 shards (`lexicon/v1/<shard>.json`)
from authoritative open linguistic corpora + hand-curated batches:
  - Curated `src/lib/server/data/charLexiconData.json` (highest priority, never downgraded)
  - Unicode Unihan (`Unihan_Readings.txt`, `Unihan_Variants.txt`)
  - CC-CEDICT (Traditional & Simplified Chinese + Pinyin + English)
  - CC-Canto + CC-CEDICT Cantonese readings (HK Cantonese + Jyutping)
  - JMdict_e + KANJIDIC2 (Japanese Kanji/Kana + readings + glosses)
  - Kengdic (Korean Hangul + Hanja + English)
  - `src/lib/server/data/everydayPhrasesData.json` (18k curated everyday phrases)
  - Kaikki.org Wiktionary (`Chinese`, `Japanese`, `Korean` JSONL: defs, compounds, example sentences)
  - Tatoeba (`cmn`, `yue`, `jpn`, `kor` + `eng` + `links` + official transcriptions)

Outputs compact 256-codepoint shards to `/tmp/sinosphere-lexicon-shards/lexicon/v1/XXXX.json`.
"""
import bz2
import collections
import gzip
import html
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from opencc import OpenCC
import pykakasi
from pypinyin import Style, pinyin as pypinyin_fn

REPO_ROOT = Path("/Users/evanliu/sinosphere-sans")
CORP_DIR = Path("/tmp/sinosphere-corpora")
OUT_DIR = Path("/tmp/sinosphere-lexicon-shards/lexicon/v1")

CC_S2TWP = OpenCC("s2twp")
CC_T2S = OpenCC("t2s")
KKS = pykakasi.kakasi()

# ---------------------------------------------------------------------------
# Quality filters & text utilities
# ---------------------------------------------------------------------------
PROFANITY_RE = re.compile(
    r"\b(fuck\w*|shit\w*|cunt\w*|bitch\w*|asshole\w*|bastard\w*|whore\w*|slut\w*|"
    r"dickhead|blowjob|handjob|masturbat\w*|ejaculat\w*|orgasm\w*|porn\w*|"
    r"motherfuck\w*|nigger\w*|faggot\w*|retard(?:ed)?|cocksuck\w*)\b",
    re.I,
)
ZH_PROFANITY_RE = re.compile(r"(操你|肏|屄|傻逼|牛逼|草泥马|幹你娘|靠北|屌你|撚樣|仆街|冚家|柒頭)")
JA_PROFANITY_RE = re.compile(r"(ちんこ|まんこ|セックス|ファック|キチガイ)")
KR_PROFANITY_RE = re.compile(r"(씨발|시발|병신|개새끼|좆|보지|자지)")


def is_clean_text(text: str, gloss: str = "") -> bool:
    if not text:
        return False
    if gloss and PROFANITY_RE.search(gloss):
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


def is_hangul_syllable(ch: str) -> bool:
    cp = ord(ch)
    return 0xAC00 <= cp <= 0xD7A3


def is_kana(ch: str) -> bool:
    cp = ord(ch)
    return (0x3041 <= cp <= 0x3096) or (0x30A1 <= cp <= 0x30FA) or cp in (0x30FC, 0x3005)


def is_sinosphere_char(ch: str) -> bool:
    cp = ord(ch)
    return (
        is_hanzi(ch)
        or is_hangul_syllable(ch)
        or is_kana(ch)
        or (0x3105 <= cp <= 0x312F)
        or (0x3131 <= cp <= 0x3163)
    )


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
        # Cut cleanly on semicolon or comma if possible
        cut = s[:max_len]
        for sep in ("; ", ", ", " "):
            idx = cut.rfind(sep)
            if idx >= max_len // 2:
                cut = cut[:idx]
                break
        s = cut.rstrip(" ;,/")
    return s


# ---------------------------------------------------------------------------
# Pinyin numbered -> tone-marked & Pinyin -> Zhuyin (Bopomofo)
# ---------------------------------------------------------------------------
TONE_VOWELS = {
    "a": "āáǎàa",
    "e": "ēéěèe",
    "i": "īíǐìi",
    "o": "ōóǒòo",
    "u": "ūúǔùu",
    "ü": "ǖǘǚǜü",
}
PINYIN_SYL_RE = re.compile(r"([a-zA-ZüÜvV:]+)([1-5])")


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
    def repl(m):
        return numbered_syllable_to_toned(m.group(1), int(m.group(2)))
    return PINYIN_SYL_RE.sub(repl, text)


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
}
ZHUYIN_TONES = {1: "", 2: "ˊ", 3: "ˇ", 4: "ˋ", 5: "˙"}


def numbered_syllable_to_zhuyin(syl_num: str) -> str:
    m = re.fullmatch(r"([a-züv:]+)([1-5])?", syl_num.lower().replace("u:", "ü").replace("v", "ü"))
    if not m:
        return ""
    base = m.group(1)
    tone = int(m.group(2)) if m.group(2) else 5
    tmark = ZHUYIN_TONES.get(tone, "")
    if base in ZHUYIN_STANDALONE:
        body = ZHUYIN_STANDALONE[base]
        return (tmark + body) if tone == 5 else (body + tmark)
    init = ""
    rest = base
    for pfx, zh in ZHUYIN_INITIALS:
        if rest.startswith(pfx):
            init = zh
            rest = rest[len(pfx):]
            break
    if init in ("ㄐ", "ㄑ", "ㄒ") and rest.startswith("u"):
        rest = "ü" + rest[1:]
    if init in ("ㄓ", "ㄔ", "ㄕ", "ㄖ", "ㄗ", "ㄘ", "ㄙ") and rest == "i":
        rest = ""
    fin = ZHUYIN_FINALS.get(rest, "") if rest else ""
    if rest and not fin:
        return ""
    body = init + fin
    if not body:
        return ""
    return (tmark + body) if tone == 5 else (body + tmark)


def numbered_pinyin_to_zhuyin(pin: str) -> str:
    toks = pin.strip().split()
    out = []
    for t in toks:
        z = numbered_syllable_to_zhuyin(t)
        if not z:
            return ""
        out.append(z)
    return " ".join(out)


def pypinyin_phrase(text: str, with_zhuyin: bool = False) -> str:
    sylls = pypinyin_fn(text, style=Style.TONE3, neutral_tone_with_five=True, errors="ignore")
    num_toks = [s[0] for s in sylls if s and s[0]]
    if not num_toks:
        return ""
    toned = " ".join(numbered_pinyin_to_toned(t) for t in num_toks)
    if with_zhuyin:
        zy = numbered_pinyin_to_zhuyin(" ".join(num_toks))
        if zy:
            return f"{toned} · {zy}"
    return toned


def pypinyin_sentence(text: str) -> str:
    parts = []
    buf = []
    for ch in text:
        if is_hanzi(ch):
            buf.append(ch)
        else:
            if buf:
                sylls = pypinyin_fn("".join(buf), style=Style.TONE, errors="ignore")
                parts.append(" ".join(s[0] for s in sylls if s and s[0]))
                buf.clear()
            if ch in "，、；：":
                parts.append(", ")
            elif ch in "。！？":
                parts.append({"。": ".", "！": "!", "？": "?"}[ch])
            elif ch == " ":
                parts.append(" ")
    if buf:
        sylls = pypinyin_fn("".join(buf), style=Style.TONE, errors="ignore")
        parts.append(" ".join(s[0] for s in sylls if s and s[0]))
    res = "".join(parts).strip()
    res = re.sub(r"\s+([,.!?])", r"\1", res)
    res = re.sub(r"\s+", " ", res)
    if res and res[0].isalpha():
        res = res[0].upper() + res[1:]
    return res


# ---------------------------------------------------------------------------
# Japanese Kana + Romaji helper
# ---------------------------------------------------------------------------
TATOEBA_FURIGANA_RE = re.compile(r"\[([^|\]]+)\|([^\]]+)\]")


def parse_tatoeba_jpn_transcription(trans: str) -> str:
    """Convert Tatoeba '[場所|ば|しょ]' notation to pure Hiragana string."""
    def repl(m):
        return m.group(2).replace("|", "")
    hira = TATOEBA_FURIGANA_RE.sub(repl, trans)
    return hira.strip()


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
# Korean Revised Romanization (deterministic with basic liaison)
# ---------------------------------------------------------------------------
KR_CHO_RR = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"]
KR_JUNG_RR = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"]
KR_JONG_RR = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"]
KR_JONG_LIAISON = {
    1: "g", 2: "kk", 4: "n", 7: "d", 8: "r", 16: "m", 17: "b",
    19: "s", 20: "ss", 22: "j", 23: "ch", 24: "k", 25: "t", 26: "p", 27: "",
}


def romanize_korean(text: str) -> str:
    # Strip parenthetical Hanja like (愛情) before romanizing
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
            # Liaison when followed by vowel-initial Hangul syllable (ㅇ)
            if t != 0 and i + 1 < n and 0xAC00 <= ord(chars[i + 1]) <= 0xD7A3:
                nxt_l = (ord(chars[i + 1]) - 0xAC00) // 588
                if nxt_l == 11 and t in KR_JONG_LIAISON:
                    t_str = KR_JONG_LIAISON[t]
            out.append(c_str + v_str + t_str)
        elif ch in ".,!? ":
            out.append(ch)
        elif ch.isascii():
            out.append(ch)
    res = "".join(out)
    res = re.sub(r"\s+", " ", res).strip()
    return res


# ---------------------------------------------------------------------------
# Main compiler
# ---------------------------------------------------------------------------
def main():
    t0 = time.time()
    print("[1/9] Loading catalog_chars.tsv & curated charLexiconData.json...", flush=True)
    catalog = {}  # char -> meta dict
    catalog_order = []
    with open(CORP_DIR / "catalog_chars.tsv", "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 10:
                continue
            ch, hex_cp, st, flags, groups, reading, meaning, origin, rank, pool = parts[:10]
            catalog[ch] = {
                "char": ch,
                "cp": int(hex_cp, 16),
                "scriptType": st,
                "flags": flags,
                "groups": set(g for g in groups.split(",") if g),
                "reading": reading,
                "meaning": meaning,
                "originNote": origin,
                "rank": int(rank),
                "pool": pool,
            }
            catalog_order.append(ch)
    catalog_set = set(catalog.keys())
    print(f"  Catalog loaded: {len(catalog_set):,} chars ({time.time()-t0:.1f}s)", flush=True)

    curated_lexicon = json.loads((REPO_ROOT / "src/lib/server/data/charLexiconData.json").read_text(encoding="utf-8"))
    everyday_phrases = json.loads((REPO_ROOT / "src/lib/server/data/everydayPhrasesData.json").read_text(encoding="utf-8"))
    print(f"  Curated entries: {len(curated_lexicon):,}", flush=True)

    # Data containers per character
    unihan_def = {}       # ch -> str
    unihan_mand = {}      # ch -> str (toned pinyin)
    unihan_canto = {}     # ch -> str (jyutping)
    unihan_jp_on = {}     # ch -> str
    unihan_jp_kun = {}    # ch -> str
    unihan_kr = {}        # ch -> str
    unihan_variants = collections.defaultdict(list)  # ch -> [(target_ch, rel)]

    # -----------------------------------------------------------------------
    # [2/9] Parse Unihan
    # -----------------------------------------------------------------------
    print("[2/9] Parsing Unihan Readings & Variants...", flush=True)
    with open(CORP_DIR / "unihan/Unihan_Readings.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            cp = int(parts[0][2:], 16)
            ch = chr(cp)
            if ch not in catalog_set:
                continue
            field, val = parts[1], parts[2].strip()
            if field == "kDefinition":
                unihan_def[ch] = clean_gloss(val, 110)
            elif field == "kMandarin":
                unihan_mand[ch] = val.split()[0]
            elif field == "kCantonese":
                unihan_canto[ch] = val.split()[0]
            elif field == "kJapaneseOn":
                unihan_jp_on[ch] = val.split()[0].lower()
            elif field == "kJapaneseKun":
                unihan_jp_kun[ch] = val.split()[0].lower()
            elif field == "kHangul":
                # Format: 한:0E or 애:0N
                hang = val.split()[0].split(":")[0]
                if hang:
                    unihan_kr[ch] = hang
            elif field == "kKorean" and ch not in unihan_kr:
                unihan_kr[ch] = val.split()[0].lower()

    VAR_REL_MAP = {
        "kSimplifiedVariant": "simplified",
        "kTraditionalVariant": "traditional",
        "kSemanticVariant": "variant",
        "kZVariant": "variant",
    }
    with open(CORP_DIR / "unihan/Unihan_Variants.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            field = parts[1]
            if field not in VAR_REL_MAP:
                continue
            cp = int(parts[0][2:], 16)
            ch = chr(cp)
            if ch not in catalog_set:
                continue
            rel = VAR_REL_MAP[field]
            for tok in parts[2].split():
                m = re.match(r"U\+([0-9A-F]{4,6})", tok)
                if not m:
                    continue
                tgt = chr(int(m.group(1), 16))
                if tgt != ch and tgt in catalog_set:
                    unihan_variants[ch].append((tgt, rel))
    print(f"  Unihan: defs={len(unihan_def):,}, mand={len(unihan_mand):,}, canto={len(unihan_canto):,}, variants={len(unihan_variants):,}", flush=True)

    # Candidate phrases per (region, char): list of (score, text, reading, gloss)
    # Keep bounded top-N during ingestion to keep RAM low and speed high!
    PHRASE_CAP = 8
    phrases_by_rc = {r: collections.defaultdict(list) for r in ("tw", "hk", "cn", "jp", "kr")}
    # Track already-seen phrase texts per (region, char)
    def add_phrase(region: str, ch: str, score: float, text: str, reading: str, gloss: str):
        if ch not in catalog_set:
            return
        lst = phrases_by_rc[region][ch]
        for idx, item in enumerate(lst):
            if item[1] == text:
                if score > item[0]:
                    lst[idx] = (score, text, reading or item[2], gloss or item[3])
                return
        if len(lst) < PHRASE_CAP:
            lst.append((score, text, reading, gloss))
        else:
            # Replace lowest score if better
            min_i = min(range(len(lst)), key=lambda i: lst[i][0])
            if score > lst[min_i][0]:
                lst[min_i] = (score, text, reading, gloss)

    # -----------------------------------------------------------------------
    # [3/9] CC-CEDICT + CC-Canto + CC-CEDICT Cantonese readings
    # -----------------------------------------------------------------------
    print("[3/9] Parsing CC-CEDICT & CC-Canto...", flush=True)
    # Load everyday phrase frequency boost sets
    ev_freq = {r: {} for r in ("tw", "hk", "cn", "jp", "kr")}
    for r, arr in everyday_phrases.items():
        if r not in ev_freq:
            continue
        for item in arr:
            if not item or len(item) < 2:
                continue
            ev_freq[r][item[0]] = (float(item[1]), item[2] if len(item) > 2 else "")

    # Cantonese readings map for CEDICT (trad -> jyutping)
    cedict_canto_map = {}
    with open(CORP_DIR / "cccedict-canto/cccedict-canto-readings-150923.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            m = re.match(r"^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+\{([^}]+)\}", line)
            if m:
                cedict_canto_map[m.group(1)] = m.group(4).strip()

    # Single-char definitions from CEDICT
    cedict_single_def = {}
    cedict_line_re = re.compile(r"^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+/(.+)/\s*$")
    cedict_count = 0
    with gzip.open(CORP_DIR / "cedict.txt.gz", "rt", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            m = cedict_line_re.match(line)
            if not m:
                continue
            trad, simp, pin_num, raw_gloss = m.groups()
            gloss_parts = [g.strip() for g in raw_gloss.split("/") if g.strip()]
            # Filter pure cross-reference glosses when picking display gloss
            good_parts = [g for g in gloss_parts if not re.match(r"^(CL:|variant of |old variant of |see |erhua variant of )", g, re.I)]
            gloss = clean_gloss("; ".join((good_parts or gloss_parts)[:2]), 90)
            if not gloss or not is_clean_text(trad + simp, gloss):
                continue
            cedict_count += 1

            t_len = len(trad)
            if t_len == 1:
                if trad not in cedict_single_def and good_parts:
                    cedict_single_def[trad] = gloss
                if simp not in cedict_single_def and good_parts:
                    cedict_single_def[simp] = gloss
                continue

            if t_len > 6:
                continue
            # Must be pure Hanzi
            if not all(is_hanzi(c) for c in trad):
                continue

            # Score: strong boost if in everydayPhrasesData, penalize surnames/proper nouns/variants/abbr
            base_score = 500.0
            if t_len == 2:
                base_score += 220.0
            elif t_len == 3:
                base_score += 120.0
            elif t_len == 4:
                base_score += 80.0
            else:
                base_score -= 60.0

            is_proper = pin_num[0].isupper() or bool(re.match(r"^(surname |abbr\.|old variant|variant of |archaic |literary |dialect )", gloss, re.I))
            if is_proper:
                base_score -= 320.0
            if not good_parts:
                base_score -= 280.0

            toned = numbered_pinyin_to_toned(pin_num)
            zhuyin = numbered_pinyin_to_zhuyin(pin_num)
            tw_reading = f"{toned} · {zhuyin}" if zhuyin else toned

            tw_boost = 600.0 + min(ev_freq["tw"][trad][0], 500.0) if trad in ev_freq["tw"] else 0.0
            cn_boost = 600.0 + min(ev_freq["cn"][simp][0], 500.0) if simp in ev_freq["cn"] else 0.0

            for ch in set(trad):
                add_phrase("tw", ch, base_score + tw_boost, trad, tw_reading, gloss)
            for ch in set(simp):
                add_phrase("cn", ch, base_score + cn_boost, simp, toned, gloss)

            # Also add to HK if we have verified Cantonese Jyutping from cccedict-canto
            jp_canto = cedict_canto_map.get(trad)
            if jp_canto:
                hk_boost = 600.0 + min(ev_freq["hk"][trad][0], 500.0) if trad in ev_freq["hk"] else 0.0
                # Slightly lower than native CC-Canto words unless in everyday HK phrases
                hk_score = base_score - 40.0 + hk_boost
                for ch in set(trad):
                    add_phrase("hk", ch, hk_score, trad, jp_canto, gloss)

    # CC-Canto native Cantonese entries (higher priority for HK!)
    canto_single_def = {}
    cccanto_re = re.compile(r"^(\S+)\s+(\S+)\s+\[([^\]]*)\]\s+\{([^}]+)\}\s+/(.+)/\s*$")
    cccanto_count = 0
    with open(CORP_DIR / "cccanto/cccanto-webdist.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            m = cccanto_re.match(line)
            if not m:
                continue
            trad, simp, _pin, jyut, raw_gloss = m.groups()
            gloss_parts = [g.strip() for g in raw_gloss.split("/") if g.strip() and not g.startswith("#")]
            gloss = clean_gloss("; ".join(gloss_parts[:2]), 90)
            if not gloss or not is_clean_text(trad, gloss):
                continue
            cccanto_count += 1
            if len(trad) == 1:
                if trad not in canto_single_def:
                    canto_single_def[trad] = (jyut.strip(), gloss)
                continue
            if len(trad) > 6 or not all(is_hanzi(c) for c in trad):
                continue
            score = 680.0 + (200.0 if len(trad) == 2 else 100.0 if len(trad) == 3 else 40.0)
            if trad in ev_freq["hk"]:
                score += 600.0 + min(ev_freq["hk"][trad][0], 500.0)
            if re.match(r"^(surname |abbr\.|variant of )", gloss, re.I):
                score -= 300.0
            for ch in set(trad):
                add_phrase("hk", ch, score, trad, jyut.strip(), gloss)
    print(f"  CEDICT={cedict_count:,}, CC-Canto={cccanto_count:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [4/9] KANJIDIC2 & JMdict_e (Japanese)
    # -----------------------------------------------------------------------
    print("[4/9] Parsing KANJIDIC2 & JMdict_e...", flush=True)
    kanjidic_info = {}  # ch -> (readings_str, meaning_str)
    with gzip.open(CORP_DIR / "kanjidic2.xml.gz", "rb") as f:
        for event, elem in ET.iterparse(f, events=("end",)):
            if elem.tag == "character":
                lit = elem.findtext("literal")
                if lit and lit in catalog_set:
                    ons, kuns, meanings = [], [], []
                    rm = elem.find("reading_meaning")
                    if rm is not None:
                        for rmg in rm.findall("rmgroup"):
                            for r in rmg.findall("reading"):
                                rt = r.attrib.get("r_type")
                                if rt == "ja_on" and r.text and len(ons) < 2:
                                    ons.append(r.text)
                                elif rt == "ja_kun" and r.text and len(kuns) < 2:
                                    kuns.append(r.text)
                            for m in rmg.findall("meaning"):
                                if "m_lang" not in m.attrib and m.text and len(meanings) < 4:
                                    meanings.append(m.text.strip())
                    r_parts = kuns + ons
                    kanjidic_info[lit] = ("・".join(r_parts[:3]), "; ".join(meanings[:3]))
                elem.clear()

    jmdict_count = 0
    with gzip.open(CORP_DIR / "JMdict_e.gz", "rb") as f:
        for event, elem in ET.iterparse(f, events=("end",)):
            if elem.tag == "entry":
                kebs = []
                rebs = []
                pri_score = 0.0
                for ke in elem.findall("k_ele"):
                    k = ke.findtext("keb")
                    if k:
                        kebs.append(k)
                    for kp in ke.findall("ke_pri"):
                        pt = kp.text or ""
                        if pt in ("news1", "ichi1", "spec1", "gai1"):
                            pri_score = max(pri_score, 450.0)
                        elif pt in ("news2", "ichi2", "spec2", "gai2"):
                            pri_score = max(pri_score, 260.0)
                        elif pt.startswith("nf"):
                            try:
                                nf = int(pt[2:])
                                pri_score = max(pri_score, max(50.0, 480.0 - nf * 8.0))
                            except ValueError:
                                pass
                for re_el in elem.findall("r_ele"):
                    r = re_el.findtext("reb")
                    if r:
                        rebs.append(r)
                    for rp in re_el.findall("re_pri"):
                        pt = rp.text or ""
                        if pt in ("news1", "ichi1", "spec1", "gai1"):
                            pri_score = max(pri_score, 420.0)
                glosses = []
                is_archaic = False
                for sense in elem.findall("sense"):
                    for misc in sense.findall("misc"):
                        if misc.text in ("arch", "obs", "vulg", "X", "sl"):
                            is_archaic = True
                    for g in sense.findall("gloss"):
                        if g.text and len(glosses) < 2:
                            glosses.append(g.text.strip())
                    if glosses:
                        break
                if rebs and glosses:
                    gloss = clean_gloss("; ".join(glosses), 90)
                    word = kebs[0] if kebs else rebs[0]
                    kana = rebs[0]
                    if 2 <= len(word) <= 7 and is_clean_text(word, gloss):
                        jmdict_count += 1
                        score = 450.0 + pri_score
                        if len(word) <= 4:
                            score += 120.0
                        if is_archaic:
                            score -= 220.0
                        if word in ev_freq["jp"]:
                            score += 600.0 + min(ev_freq["jp"][word][0], 500.0)
                        # Defer pykakasi romaji until final selection! Store raw kana for now.
                        for ch in set(word):
                            if is_hanzi(ch) or is_kana(ch):
                                add_phrase("jp", ch, score, word, kana, gloss)
                elem.clear()
    print(f"  KANJIDIC2={len(kanjidic_info):,}, JMdict={jmdict_count:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [5/9] Kengdic (Korean Hangul + Hanja)
    # -----------------------------------------------------------------------
    print("[5/9] Parsing Kengdic...", flush=True)
    kengdic_count = 0
    kengdic_single_def = {}
    # Also track unambiguous 2+-syllable Sino-Korean Hangul -> Hanja map for sentence matching
    hangul_to_hanjas = collections.defaultdict(set)
    with open(CORP_DIR / "kengdic.tsv", "r", encoding="utf-8", errors="ignore") as f:
        header = f.readline()
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 4:
                continue
            surface = parts[1].strip()
            hanja = parts[2].strip()
            gloss = clean_gloss(parts[3], 90)
            if not surface or not gloss or " " in surface or not is_clean_text(surface + hanja, gloss):
                continue
            if not all(is_hangul_syllable(c) for c in surface):
                continue
            kengdic_count += 1
            if len(surface) == 1:
                if surface not in kengdic_single_def:
                    kengdic_single_def[surface] = gloss
                continue
            if len(surface) > 5:
                continue
            score = 460.0 + (180.0 if len(surface) == 2 else 100.0 if len(surface) == 3 else 40.0)
            if surface in ev_freq["kr"]:
                score += 600.0 + min(ev_freq["kr"][surface][0], 500.0)
            # Clean display text for Hangul phrases
            for ch in set(surface):
                add_phrase("kr", ch, score, surface, "", gloss)
            # Index Hanja if pure Hanja matching syllable length
            if hanja and len(hanja) == len(surface) and all(is_hanzi(c) for c in hanja):
                hangul_to_hanjas[surface].add(hanja)
                disp = f"{surface} ({hanja})"
                for ch in set(hanja):
                    add_phrase("kr", ch, score + 40.0, disp, "", gloss)
    unambig_hanja = {h: next(iter(s)) for h, s in hangul_to_hanjas.items() if len(s) == 1 and len(h) >= 2}
    print(f"  Kengdic={kengdic_count:,}, unambig Sino-Korean={len(unambig_hanja):,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [6/9] Seed everydayPhrasesData.json (boosts coverage for everyday vocab)
    # -----------------------------------------------------------------------
    print("[6/9] Adding everydayPhrasesData.json phrases...", flush=True)
    for r in ("tw", "hk", "cn", "jp", "kr"):
        for item in everyday_phrases.get(r, []):
            if not item:
                continue
            text = str(item[0]).strip()
            freq = float(item[1]) if len(item) > 1 else 100.0
            gloss = clean_gloss(str(item[2]) if len(item) > 2 else "", 90)
            if len(text) < 2 or not is_clean_text(text, gloss):
                continue
            score = 800.0 + min(freq, 500.0) + (200.0 if gloss else -250.0)
            for ch in set(text):
                if ch in catalog_set:
                    add_phrase(r, ch, score, text, "", gloss)

    # -----------------------------------------------------------------------
    # [7/9] Stream Kaikki Wiktionary (Chinese, Japanese, Korean)
    #       Harvests: (a) definitions for rare/Ext-B/dialectal chars,
    #                 (b) extra compounds/phrases (esp. rare Hanzi & Hangul),
    #                 (c) authentic example sentences with reading + translation!
    # -----------------------------------------------------------------------
    print("[7/9] Streaming Kaikki Wiktionary (ZH, JA, KO)...", flush=True)
    wiki_def = {}  # ch -> str
    wiki_reg_def = {r: {} for r in ("tw", "hk", "cn", "jp", "kr")}
    # Best sentence per (region, char): (score, text, reading, gloss)
    best_sent = {r: {} for r in ("tw", "hk", "cn", "jp", "kr")}

    def offer_sentence(region: str, ch: str, score: float, text: str, reading: str, gloss: str):
        if ch not in catalog_set:
            return
        cur = best_sent[region].get(ch)
        if cur is None or score > cur[0]:
            best_sent[region][ch] = (score, text, reading, gloss)

    def sentence_quality_score(text: str, has_reading: bool, gloss: str, is_quote: bool = False, source_bonus: float = 0.0) -> float:
        L = len(text)
        if L < 3 or L > 42:
            return -1e9
        if not gloss or len(gloss) < 3 or len(gloss) > 160:
            return -1e9
        if not is_clean_text(text, gloss):
            return -1e9
        score = 500.0 + source_bonus
        if 6 <= L <= 22:
            score += 200.0
        elif 4 <= L <= 30:
            score += 80.0
        else:
            score -= 80.0
        if has_reading:
            score += 180.0
        if is_quote:
            score -= 140.0
        if any(p in text for p in ("。", "！", "？", ".", "!", "?")):
            score += 60.0
        # Slight penalty for Tatoeba Tom/Mary stock names when a cleaner sentence exists
        if "Tom" in gloss or "Mary" in gloss or "トム" in text or "メアリー" in text or "湯姆" in text or "汤姆" in text or "톰" in text:
            score -= 90.0
        return score

    # --- Kaikki Chinese ---
    zh_exs = 0
    zh_words = 0
    with gzip.open(CORP_DIR / "kaikki-zh.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            if not word:
                continue
            senses = d.get("senses") or []
            if not senses:
                continue

            # Extract sounds (Pinyin & Jyutping)
            w_pin = ""
            w_jyut = ""
            for snd in d.get("sounds") or []:
                tags = set(snd.get("tags") or [])
                zp = (snd.get("zh_pron") or "").strip()
                if not zp:
                    continue
                if not w_pin and "Pinyin" in tags and "Mandarin" in tags:
                    w_pin = zp.split("(")[0].split(",")[0].strip()
                if not w_jyut and "Jyutping" in tags and "Cantonese" in tags:
                    w_jyut = zp.split(",")[0].strip()

            # First usable gloss
            first_gloss = ""
            is_canto_entry = False
            for s in senses:
                stags = set(s.get("tags") or [])
                if "Cantonese" in stags or "Hong-Kong" in stags:
                    is_canto_entry = True
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg and not re.match(r"^(Alternative form of|Obsolete form of|Short for )", cg, re.I):
                        first_gloss = cg
                        break
                if first_gloss:
                    break

            # Single-char definitions & derived words
            if len(word) == 1 and word in catalog_set:
                if first_gloss and word not in wiki_def:
                    wiki_def[word] = first_gloss
                if is_canto_entry and first_gloss and word not in wiki_reg_def["hk"]:
                    wiki_reg_def["hk"][word] = first_gloss
                # Also catch "used in XX (pinyin)" definitions (like 𰻞 -> 𰻞𰻞麵)!
                if first_gloss:
                    for m_used in re.finditer(r"([\u3400-\u9FFF\uF900-\uFAFF\U00020000-\U00033479]{2,6})", first_gloss):
                        cand = m_used.group(1)
                        if word in cand and is_clean_text(cand, first_gloss):
                            add_phrase("tw", word, 320.0, cand, "", first_gloss)
                            add_phrase("cn", word, 320.0, cand, "", first_gloss)
                            if w_jyut or is_canto_entry:
                                add_phrase("hk", word, 320.0, cand, w_jyut, first_gloss)

            # Multi-char Wiktionary Chinese phrase (huge coverage boost for rare & Ext-B chars!)
            if 2 <= len(word) <= 6 and first_gloss and all(is_hanzi(c) for c in word) and is_clean_text(word, first_gloss):
                zh_words += 1
                is_trad_form = (CC_S2TWP.convert(word) == word)
                is_simp_form = (CC_T2S.convert(word) == word)
                # Score slightly below CEDICT everyday words, high enough to win for rare/Cantonese/unseen chars
                sc = 410.0 + (80.0 if len(word) == 2 else 40.0 if len(word) == 3 else 0.0)
                if w_jyut or is_canto_entry:
                    for ch in set(word):
                        add_phrase("hk", ch, sc + (220.0 if is_canto_entry else 0.0), word, w_jyut, first_gloss)
                if is_trad_form:
                    for ch in set(word):
                        add_phrase("tw", ch, sc, word, w_pin, first_gloss)
                if is_simp_form:
                    for ch in set(word):
                        add_phrase("cn", ch, sc, word, w_pin, first_gloss)

            # Example sentences from senses
            for s in senses:
                for ex in s.get("examples") or []:
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 3 or len(txt) > 42:
                        continue
                    etags = set(ex.get("tags") or [])
                    is_quote = (ex.get("type") == "quotation")
                    is_jyut = ("Jyutping" in etags) or ("Cantonese" in etags)
                    is_trad = "Traditional-Chinese" in etags
                    is_simp = "Simplified-Chinese" in etags
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=is_quote, source_bonus=120.0)
                    if sc <= 0:
                        continue
                    zh_exs += 1
                    if is_jyut:
                        # Prefer traditional for HK
                        if not is_simp:
                            for ch in set(txt):
                                if is_hanzi(ch):
                                    offer_sentence("hk", ch, sc + 40.0, txt, rom, eng)
                    else:
                        if is_trad or not is_simp:
                            for ch in set(txt):
                                if is_hanzi(ch):
                                    offer_sentence("tw", ch, sc, txt, rom, eng)
                        if is_simp or not is_trad:
                            for ch in set(txt):
                                if is_hanzi(ch):
                                    offer_sentence("cn", ch, sc, txt, rom, eng)
    print(f"  Kaikki ZH: defs={len(wiki_def):,}, phrases={zh_words:,}, examples={zh_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    # --- Kaikki Japanese ---
    ja_exs = 0
    ja_words = 0
    with gzip.open(CORP_DIR / "kaikki-ja.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            senses = d.get("senses") or []
            if not word or not senses:
                continue
            first_gloss = ""
            for s in senses:
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg:
                        first_gloss = cg
                        break
                if first_gloss:
                    break
            if len(word) == 1 and word in catalog_set and first_gloss:
                if word not in wiki_reg_def["jp"]:
                    wiki_reg_def["jp"][word] = first_gloss
                if word not in wiki_def:
                    wiki_def[word] = first_gloss
            if 2 <= len(word) <= 7 and first_gloss and all(is_hanzi(c) or is_kana(c) for c in word) and is_clean_text(word, first_gloss):
                ja_words += 1
                kana = ""
                for fobj in d.get("forms") or []:
                    if "kana" in (fobj.get("tags") or []) and fobj.get("form"):
                        kana = fobj["form"]
                        break
                for ch in set(word):
                    add_phrase("jp", ch, 380.0, word, kana, first_gloss)
            for s in senses:
                for ex in s.get("examples") or []:
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    ruby = ex.get("ruby") or []
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 3 or len(txt) > 42:
                        continue
                    is_quote = (ex.get("type") == "quotation")
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=is_quote, source_bonus=110.0)
                    if sc <= 0:
                        continue
                    ja_exs += 1
                    # Store raw rom if present (we'll format kana + romaji cleanly at finalization)
                    for ch in set(txt):
                        if is_hanzi(ch) or is_kana(ch):
                            offer_sentence("jp", ch, sc, txt, rom, eng)
    print(f"  Kaikki JA: phrases={ja_words:,}, examples={ja_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    # --- Kaikki Korean ---
    ko_exs = 0
    ko_words = 0
    with gzip.open(CORP_DIR / "kaikki-ko.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            senses = d.get("senses") or []
            if not word or not senses:
                continue
            first_gloss = ""
            for s in senses:
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg:
                        first_gloss = cg
                        break
                if first_gloss:
                    break
            hanja_form = ""
            for fobj in d.get("forms") or []:
                ftags = set(fobj.get("tags") or [])
                if "hanja" in ftags and fobj.get("form"):
                    hf = fobj["form"].strip()
                    if all(is_hanzi(c) for c in hf):
                        hanja_form = hf
                        break
            if len(word) == 1 and word in catalog_set and first_gloss:
                if word not in wiki_reg_def["kr"]:
                    wiki_reg_def["kr"][word] = first_gloss
                if word not in wiki_def:
                    wiki_def[word] = first_gloss
            if 2 <= len(word) <= 6 and first_gloss and all(is_hangul_syllable(c) for c in word) and is_clean_text(word, first_gloss):
                ko_words += 1
                for ch in set(word):
                    add_phrase("kr", ch, 420.0, word, "", first_gloss)
                if hanja_form and len(hanja_form) == len(word):
                    disp = f"{word} ({hanja_form})"
                    for ch in set(hanja_form):
                        add_phrase("kr", ch, 450.0, disp, "", first_gloss)
            for s in senses:
                for ex in s.get("examples") or []:
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 3 or len(txt) > 42:
                        continue
                    is_quote = (ex.get("type") == "quotation")
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=is_quote, source_bonus=110.0)
                    if sc <= 0:
                        continue
                    ko_exs += 1
                    for ch in set(txt):
                        if is_hangul_syllable(ch) or is_hanzi(ch):
                            offer_sentence("kr", ch, sc, txt, rom, eng)
    print(f"  Kaikki KO: phrases={ko_words:,}, examples={ko_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [8/9] Parse Tatoeba (cmn, yue, jpn, kor + eng + links + transcriptions)
    # -----------------------------------------------------------------------
    print("[8/9] Parsing Tatoeba sentences, transcriptions & English links...", flush=True)
    tat_sents = {}  # sid (int) -> (lang, text)
    for lang in ("cmn", "yue", "jpn", "kor"):
        cnt = 0
        with bz2.open(CORP_DIR / f"{lang}_sentences.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 3:
                    continue
                txt = parts[2].strip()
                if 3 <= len(txt) <= 38:
                    tat_sents[int(parts[0])] = (lang, txt)
                    cnt += 1
        print(f"  Tatoeba {lang}: {cnt:,} candidate sentences", flush=True)

    tat_trans = {}  # sid -> str
    for lang in ("cmn", "yue", "jpn"):
        with bz2.open(CORP_DIR / f"{lang}_transcriptions.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 5:
                    continue
                sid = int(parts[0])
                if sid in tat_sents and sid not in tat_trans:
                    tr = parts[4].strip()
                    if tr:
                        tat_trans[sid] = tr

    eng_sents = {}
    with bz2.open(CORP_DIR / "eng_sentences.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            txt = parts[2].strip()
            if 3 <= len(txt) <= 150:
                eng_sents[int(parts[0])] = txt

    # Stream links.tar.bz2 via native `tar -xOjf` (C speed — ~8s instead of 90s in pure Python!)
    tat_eng = {}  # sid -> eng_text
    proc = subprocess.Popen(
        ["tar", "-xOjf", str(CORP_DIR / "links.tar.bz2")],
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="ignore",
        bufsize=1024 * 1024,
    )
    assert proc.stdout is not None
    for line in proc.stdout:
        tab = line.find("\t")
        if tab <= 0:
            continue
        try:
            a = int(line[:tab])
        except ValueError:
            continue
        if a in tat_sents and a not in tat_eng:
            try:
                b = int(line[tab + 1 :])
            except ValueError:
                continue
            e = eng_sents.get(b)
            if e:
                tat_eng[a] = e
    proc.wait()
    print(f"  Tatoeba linked with English: {len(tat_eng):,} sentences ({time.time()-t0:.1f}s)", flush=True)
    del eng_sents  # free RAM

    # Index Tatoeba sentences into best_sent
    for sid, eng in tat_eng.items():
        lang, txt = tat_sents[sid]
        tr = tat_trans.get(sid, "")
        sc = sentence_quality_score(txt, bool(tr), eng, is_quote=False, source_bonus=90.0)
        if sc <= 0:
            continue
        if lang == "cmn":
            # Convert cleanly to both Taiwan Traditional (tw) and Mainland Simplified (cn)
            reading = numbered_pinyin_to_toned(tr) if tr else ""
            tw_txt = CC_S2TWP.convert(txt)
            cn_txt = CC_T2S.convert(txt)
            for ch in set(tw_txt):
                if is_hanzi(ch):
                    offer_sentence("tw", ch, sc, tw_txt, reading, eng)
            for ch in set(cn_txt):
                if is_hanzi(ch):
                    offer_sentence("cn", ch, sc, cn_txt, reading, eng)
        elif lang == "yue":
            # Convert superscript tone digits if present (e.g. heoi⁵ -> heoi5)
            jyut = tr.translate(str.maketrans("¹²³⁴⁵⁶", "123456")) if tr else ""
            for ch in set(txt):
                if is_hanzi(ch):
                    offer_sentence("hk", ch, sc + 20.0, txt, jyut, eng)
        elif lang == "jpn":
            hira = parse_tatoeba_jpn_transcription(tr) if tr else ""
            for ch in set(txt):
                if is_hanzi(ch) or is_kana(ch):
                    offer_sentence("jp", ch, sc, txt, hira, eng)
        elif lang == "kor":
            for ch in set(txt):
                if is_hangul_syllable(ch) or is_hanzi(ch):
                    offer_sentence("kr", ch, sc, txt, "", eng)
            # Also match unambiguous 2+-syllable Sino-Korean words inside Korean sentences for Korean Hanja!
            for tok in re.findall(r"[\uAC00-\uD7A3]{2,5}", txt):
                hj = unambig_hanja.get(tok)
                if hj:
                    annotated = txt.replace(tok, f"{tok}({hj})", 1)
                    for hch in set(hj):
                        offer_sentence("kr", hch, sc - 35.0, annotated, "", eng)

    del tat_sents, tat_trans, tat_eng

    # -----------------------------------------------------------------------
    # [9/9] Assemble per-character entries, compute final pronunciations, write R2 shards!
    # -----------------------------------------------------------------------
    print("[9/9] Finalizing entries, pronunciations, and writing R2 shards...", flush=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    # Clean old shards if re-running
    for old in OUT_DIR.glob("*.json"):
        old.unlink()

    # Build quick single-char Cantonese jyutping lookup for HK everyday phrases missing jyutping
    def fallback_hk_jyutping(text: str) -> str:
        if text in cedict_canto_map:
            return cedict_canto_map[text]
        parts = []
        for c in text:
            jp = unihan_canto.get(c)
            if not jp:
                return ""
            parts.append(jp)
        return " ".join(parts)

    def finalize_phrase(region: str, text: str, reading: str, gloss: str) -> dict:
        r_out = reading.strip()
        if region == "tw":
            if not r_out:
                r_out = pypinyin_phrase(text, with_zhuyin=True)
            elif "·" not in r_out:
                # Try adding Zhuyin via pypinyin if reading is plain pinyin
                zy = pypinyin_phrase(text, with_zhuyin=True)
                if "·" in zy:
                    r_out = zy
        elif region == "cn":
            if not r_out:
                r_out = pypinyin_phrase(text, with_zhuyin=False)
        elif region == "hk":
            if not r_out:
                r_out = fallback_hk_jyutping(text)
        elif region == "jp":
            r_out = jp_reading_with_romaji(text, kana=r_out if r_out and all(is_kana(c) or c in "・ー" for c in r_out) else "")
        elif region == "kr":
            if not r_out:
                r_out = romanize_korean(text)
        return {"text": text, "reading": r_out, "gloss": gloss}

    def finalize_sentence(region: str, text: str, reading: str, gloss: str) -> dict:
        r_out = reading.strip()
        if region in ("tw", "cn"):
            if not r_out:
                r_out = pypinyin_sentence(text)
            elif re.search(r"[a-z][1-5]", r_out, re.I):
                r_out = numbered_pinyin_to_toned(r_out)
        elif region == "hk":
            if not r_out:
                r_out = fallback_hk_jyutping("".join(c for c in text if is_hanzi(c)))
            else:
                r_out = r_out.translate(str.maketrans("¹²³⁴⁵⁶", "123456"))
        elif region == "jp":
            # If reading is pure hiragana (from Tatoeba), format "hiragana (romaji)"
            # If reading is already romaji (from Kaikki), prepend hiragana via pykakasi
            if r_out and any(0x3040 <= ord(c) <= 0x30FF for c in r_out):
                r_out = jp_reading_with_romaji(text, kana=r_out)
            elif r_out:
                hira = "".join(item["hira"] for item in KKS.convert(text)).strip()
                r_out = f"{hira} ({r_out})" if hira else r_out
            else:
                r_out = jp_reading_with_romaji(text)
        elif region == "kr":
            if not r_out:
                r_out = romanize_korean(text)
        return {"text": text, "reading": r_out, "gloss": gloss}

    def allowed_regions_for(ch: str, meta: dict) -> list[str]:
        st = meta["scriptType"]
        if st in ("hangul_syllable", "hangul_jamo", "old_hangul"):
            return ["kr"]
        if st in ("hiragana", "katakana", "hentaigana"):
            return ["jp"]
        if st == "bopomofo":
            return ["tw"]
        if st in ("seal", "tangut", "jurchen", "khitan", "nushu"):
            return []
        if st == "punctuation":
            return ["tw", "hk", "cn", "jp", "kr"]

        # Hanzi / Kanji / Hanja
        regs = []
        flags = meta["flags"]
        groups = meta["groups"]
        is_simp_only = (st == "hanzi_simp")
        is_trad_only = (st == "hanzi_trad")
        is_jp_only = (st == "kanji_jp")
        is_ext = (meta["pool"] != "bmp")

        if not is_simp_only and not is_jp_only:
            if "tw" in groups or "🇹🇼" in flags or ch in phrases_by_rc["tw"] or ch in best_sent["tw"]:
                regs.append("tw")
            if "hk" in groups or "🇭🇰" in flags or ch in phrases_by_rc["hk"] or ch in best_sent["hk"] or ch in canto_single_def:
                regs.append("hk")
        if not is_trad_only and not is_jp_only:
            if "cn" in groups or "🇨🇳" in flags or ch in phrases_by_rc["cn"] or ch in best_sent["cn"]:
                regs.append("cn")
        # For traditional chars that are ALSO used in simplified unchanged (rare), allow cn if directly in cn phrases
        elif is_trad_only and CC_T2S.convert(ch) == ch and (ch in phrases_by_rc["cn"] or ch in best_sent["cn"]):
            regs.append("cn")

        if not is_simp_only:
            if (
                is_jp_only
                or "jp" in groups
                or "🇯🇵" in flags
                or ch in kanjidic_info
                or ch in phrases_by_rc["jp"]
                or ch in best_sent["jp"]
            ):
                regs.append("jp")
        # Some simplified chars are also Japanese Shinjitai (e.g. 国, 学, 会, 広)
        elif ch in kanjidic_info or ch in phrases_by_rc["jp"]:
            regs.append("jp")

        if not is_simp_only and not is_jp_only:
            if (
                "kr" in groups
                or "🇰🇷" in flags
                or ch in unihan_kr
                or ch in phrases_by_rc["kr"]
                or ch in best_sent["kr"]
            ):
                regs.append("kr")
        elif is_ext:
            # Ext CJK: only regions with actual attestation
            pass

        # Deduplicate in canonical order
        order = ["tw", "hk", "cn", "jp", "kr"]
        return [r for r in order if r in regs]

    shards = collections.defaultdict(dict)  # shard_hex -> { ch: entry }
    stats_by_st = collections.defaultdict(lambda: {"total": 0, "written": 0, "def": 0, "phrase": 0, "sentence": 0, "links": 0})
    band_thresholds = [500, 1000, 3000, 5000, 10000, 20000, 40952]
    band_stats = {b: {"total": 0, "phrase": 0, "sentence": 0, "any": 0} for b in band_thresholds}

    for ch in catalog_order:
        meta = catalog[ch]
        st = meta["scriptType"]
        rank = meta["rank"]
        srec = stats_by_st[st]
        srec["total"] += 1

        # Build clickable variant links (deduped, max 3)
        links = []
        seen_links = set()
        for tgt, rel in unihan_variants.get(ch, []):
            if tgt not in seen_links:
                seen_links.add(tgt)
                links.append({"char": tgt, "relation": rel})
                if len(links) >= 3:
                    break

        if ch in curated_lexicon:
            entry = dict(curated_lexicon[ch])
            if links:
                entry["links"] = links
            has_def = True
            has_phrase = any(len(v.get("phrases") or []) > 0 for v in entry["regions"].values())
            has_sent = any(bool(v.get("sentence")) for v in entry["regions"].values())
            shard_key = f"{meta['cp'] >> 8:04x}"
            shards[shard_key][ch] = entry
            srec["written"] += 1
            if has_def:
                srec["def"] += 1
            if has_phrase:
                srec["phrase"] += 1
            if has_sent:
                srec["sentence"] += 1
            if links:
                srec["links"] += 1
            for b in band_thresholds:
                if rank < b:
                    band_stats[b]["total"] += 1
                    band_stats[b]["phrase"] += int(has_phrase)
                    band_stats[b]["sentence"] += int(has_sent)
                    band_stats[b]["any"] += int(has_phrase or has_sent)
            continue

        # Non-curated entry: synthesize from authoritative corpora!
        en_def = (
            unihan_def.get(ch)
            or cedict_single_def.get(ch)
            or (kanjidic_info[ch][1] if ch in kanjidic_info and kanjidic_info[ch][1] else "")
            or (canto_single_def[ch][1] if ch in canto_single_def else "")
            or kengdic_single_def.get(ch)
            or wiki_def.get(ch)
            or (meta["meaning"] if meta["meaning"] and not meta["meaning"].startswith("Hangul syllable") else "")
            or ""
        )
        en_def = clean_gloss(en_def, 120)

        regs_allowed = allowed_regions_for(ch, meta)
        regions_out = {}
        for r in regs_allowed:
            raw_ps = sorted(phrases_by_rc[r].get(ch, []), key=lambda x: x[0], reverse=True)
            # Pick up to 3 distinct phrases (even 1 if that's all we found!)
            chosen_ps = []
            seen_txt = set()
            for sc, txt, rd, gl in raw_ps:
                if txt in seen_txt:
                    continue
                seen_txt.add(txt)
                chosen_ps.append(finalize_phrase(r, txt, rd, gl))
                if len(chosen_ps) >= 3:
                    break

            raw_s = best_sent[r].get(ch)
            sent_out = finalize_sentence(r, raw_s[1], raw_s[2], raw_s[3]) if raw_s else None

            # Regional meaning (concise, region-authentic)
            reg_meaning = ""
            if r == "tw":
                p = unihan_mand.get(ch, "")
                m_txt = wiki_reg_def["tw"].get(ch) or en_def
                if p and m_txt:
                    reg_meaning = f"({p}) {m_txt}"
                else:
                    reg_meaning = p or m_txt
            elif r == "cn":
                p = unihan_mand.get(ch, "")
                m_txt = wiki_reg_def["cn"].get(ch) or en_def
                if p and m_txt:
                    reg_meaning = f"({p}) {m_txt}"
                else:
                    reg_meaning = p or m_txt
            elif r == "hk":
                c_rd = canto_single_def[ch][0] if ch in canto_single_def else unihan_canto.get(ch, "")
                c_gl = (canto_single_def[ch][1] if ch in canto_single_def else "") or wiki_reg_def["hk"].get(ch) or en_def
                if c_rd and c_gl:
                    reg_meaning = f"({c_rd}) {c_gl}"
                else:
                    reg_meaning = c_rd or c_gl
            elif r == "jp":
                kd_rd, kd_gl = kanjidic_info.get(ch, ("", ""))
                if not kd_rd:
                    kd_rd = "・".join(x for x in (unihan_jp_kun.get(ch, ""), unihan_jp_on.get(ch, "")) if x)
                j_gl = kd_gl or wiki_reg_def["jp"].get(ch) or en_def
                if kd_rd and j_gl:
                    reg_meaning = f"({kd_rd}) {j_gl}"
                else:
                    reg_meaning = kd_rd or j_gl
            elif r == "kr":
                k_rd = unihan_kr.get(ch, "")
                k_gl = kengdic_single_def.get(ch) or wiki_reg_def["kr"].get(ch) or en_def
                if k_rd and k_gl:
                    reg_meaning = f"({k_rd}) {k_gl}"
                else:
                    reg_meaning = k_rd or k_gl

            # Only emit a region if it actually has phrases, a sentence, or a real regional meaning!
            if chosen_ps or sent_out or (reg_meaning and (r in ("tw", "hk", "cn", "jp", "kr") and (en_def or chosen_ps or sent_out))):
                # For Ext CJK or non-attested regions, skip bare reading-only regions if another region has real usage
                reg_obj = {"meaning": reg_meaning, "phrases": chosen_ps}
                if sent_out:
                    reg_obj["sentence"] = sent_out
                regions_out[r] = reg_obj

        # Prune bare reading-only regions if we already have >=1 region with phrases/sentences (keeps tabs super crisp!)
        has_any_usage = any(len(v["phrases"]) > 0 or ("sentence" in v) for v in regions_out.values())
        if has_any_usage:
            # Keep regions that have phrases, sentence, OR are explicitly in catalog flags (max clean tabs)
            regions_out = {
                r: v for r, v in regions_out.items()
                if len(v["phrases"]) > 0 or ("sentence" in v) or (r in meta["groups"] and meta["pool"] == "bmp")
            }

        has_phrase = any(len(v["phrases"]) > 0 for v in regions_out.values())
        has_sent = any("sentence" in v for v in regions_out.values())
        has_def = bool(en_def)

        for b in band_thresholds:
            if rank < b:
                band_stats[b]["total"] += 1
                band_stats[b]["phrase"] += int(has_phrase)
                band_stats[b]["sentence"] += int(has_sent)
                band_stats[b]["any"] += int(has_phrase or has_sent)

        # Only store in R2 shard if we actually add richer data than runtime bare fallback!
        if has_def or has_phrase or has_sent or links:
            entry = {
                "def": {"en": en_def} if en_def else {},
                "regions": regions_out,
            }
            if links:
                entry["links"] = links
            shard_key = f"{meta['cp'] >> 8:04x}"
            shards[shard_key][ch] = entry
            srec["written"] += 1
            if has_def:
                srec["def"] += 1
            if has_phrase:
                srec["phrase"] += 1
            if has_sent:
                srec["sentence"] += 1
            if links:
                srec["links"] += 1

    # Write shards
    total_bytes = 0
    total_entries = 0
    for sk, obj in sorted(shards.items()):
        data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (OUT_DIR / f"{sk}.json").write_bytes(data)
        total_bytes += len(data)
        total_entries += len(obj)

    print(f"\n=== BUILD COMPLETE in {time.time()-t0:.1f}s ===", flush=True)
    print(f"Shards written: {len(shards):,} files | Entries: {total_entries:,} | Total size: {total_bytes/1024/1024:.2f} MB", flush=True)

    print("\n=== COVERAGE BY FREQUENCY BAND (BMP CATALOG) ===")
    for b in band_thresholds:
        st_b = band_stats[b]
        n = max(1, st_b["total"])
        print(f"  Top {b:5d}: phrases={st_b['phrase']:5d} ({100*st_b['phrase']/n:5.1f}%) | sentences={st_b['sentence']:5d} ({100*st_b['sentence']/n:5.1f}%) | any_usage={st_b['any']:5d} ({100*st_b['any']/n:5.1f}%)")

    print("\n=== COVERAGE BY SCRIPT TYPE (FULL 134,697 CATALOG) ===")
    for st, r in sorted(stats_by_st.items(), key=lambda x: -x[1]["total"]):
        n = max(1, r["total"])
        print(
            f"  {st:18s} total={n:6d} | written={r['written']:6d} | def={r['def']:6d} ({100*r['def']/n:5.1f}%) "
            f"| phrases={r['phrase']:6d} ({100*r['phrase']/n:5.1f}%) | sentences={r['sentence']:5d} ({100*r['sentence']/n:5.1f}%) | links={r['links']:5d}"
        )

    print("\n=== SPOT CHECKS ===")
    for ch in ["愛", "貪", "貓", "狗", "桌", "椅", "橋", "국", "값", "ぁ", "ゐ", "ˊ", "。", "𨋢", "𰻞", "㐀"]:
        if ch not in catalog:
            continue
        sk = f"{catalog[ch]['cp'] >> 8:04x}"
        e = shards.get(sk, {}).get(ch)
        if not e:
            print(f"  {ch}: NO SHARD ENTRY")
            continue
        reg_str = " ".join(f"{r}(p={len(v.get('phrases',[]))},s={int('sentence' in v)})" for r, v in e.get("regions", {}).items())
        first_r = next(iter(e.get("regions", {}).values()), None)
        p0 = first_r["phrases"][0] if first_r and first_r.get("phrases") else None
        s0 = first_r.get("sentence") if first_r else None
        print(f"  {ch}: def='{e.get('def',{}).get('en','')[:45]}' | {reg_str} | links={len(e.get('links',[]))}")
        if p0:
            print(f"      phrase0: {p0['text']} [{p0['reading']}] — {p0['gloss'][:50]}")
        if s0:
            print(f"      sent0:   {s0['text']} [{s0['reading'][:55]}] — {s0['gloss'][:55]}")


if __name__ == "__main__":
    main()
