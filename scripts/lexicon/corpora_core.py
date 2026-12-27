"""Core corpus loaders (Steps 1-2/12): Catalog, Unihan Readings/IRG/Variants, and normalization/scoring helpers."""
import collections
import functools
import json
import re
import time
from types import SimpleNamespace

from .text_utils import (
    BEIJING_ERHUA_RE, CC_S2HK, CC_S2TW, CC_S2TWP, CC_T2HK, CC_T2S, CC_TW2SP,
    CLASSICAL_SENT_RE, CORP_DIR, DIALECT_CHARS_TW, DIALECT_PHRASES_TW_RE,
    NON_MANDARIN_ROMAN_RE, PROPAGANDA_SLUR_RE, REPO_ROOT, SHINJITAI_TO_TW,
    clean_gloss, has_hanzi_char, has_japanese_script, is_clean_text,
    is_hangul_syllable, is_hanzi, is_kana, normalize_en_key,
)


def load_core_corpora() -> SimpleNamespace:
    t0 = time.time()
    print("[1/12] Loading catalog_chars.tsv & curated charLexiconData.json...", flush=True)
    REG_SET = {"tw", "hk", "cn", "jp", "kr"}
    FLAG_TO_REG = [("🇹🇼", "tw"), ("🇭🇰", "hk"), ("🇨🇳", "cn"), ("🇯🇵", "jp"), ("🇰🇷", "kr")]

    catalog = {}
    catalog_order = []
    simp_catalog_chars = set()
    with open(CORP_DIR / "catalog_chars.tsv", "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 10:
                continue
            ch, hex_cp, st, flags, groups_str, reading, meaning, origin, rank, pool = parts[:10]
            raw_groups = [g for g in groups_str.split(",") if g]
            flagged = {g for g in raw_groups if g in REG_SET}
            if "tw_hk" in raw_groups:
                flagged.add("tw")
                flagged.add("hk")
            for emoji, reg in FLAG_TO_REG:
                if emoji in flags:
                    flagged.add(reg)
            catalog[ch] = {
                "char": ch,
                "cp": int(hex_cp, 16),
                "scriptType": st,
                "flags": flags,
                "groups": set(raw_groups),
                "flagged_regions": [r for r in ("tw", "hk", "cn", "jp", "kr") if r in flagged],
                "reading": reading,
                "meaning": meaning,
                "originNote": origin,
                "rank": int(rank),
                "pool": pool,
            }
            catalog_order.append(ch)
            if st == "hanzi_simp":
                simp_catalog_chars.add(ch)
    catalog_set = set(catalog.keys())
    print(f"  Catalog loaded: {len(catalog_set):,} chars ({time.time()-t0:.1f}s)", flush=True)

    curated_lexicon = json.loads((REPO_ROOT / "src/lib/server/data/charLexiconData.json").read_text(encoding="utf-8"))
    everyday_phrases = json.loads((REPO_ROOT / "src/lib/server/data/everydayPhrasesData.json").read_text(encoding="utf-8"))
    print(f"  Curated entries: {len(curated_lexicon):,}", flush=True)

    # Unihan containers
    unihan_def = {}
    unihan_mand = {}
    unihan_canto = {}
    unihan_jp = {}
    unihan_jp_on = {}
    unihan_jp_kun = {}
    unihan_kr = {}
    unihan_variants = collections.defaultdict(list)
    unihan_trad_var = {}
    irg_tw, irg_hk, irg_cn, irg_jp, irg_kr = set(), set(), set(), set(), set()

    # -----------------------------------------------------------------------
    # [2/12] Parse Unihan Readings, IRG Sources & Variants + Build SIMP_ONLY_CHARS
    # -----------------------------------------------------------------------
    print("[2/12] Parsing Unihan Readings, IRG Sources & Variants...", flush=True)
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
            elif field == "kHanyuPinyin" and ch not in unihan_mand:
                m_hp = re.search(r":([^\s,]+)", val)
                if m_hp:
                    unihan_mand[ch] = m_hp.group(1).strip()
            elif field == "kCantonese":
                unihan_canto[ch] = val.split()[0]
            elif field == "kJapanese":
                unihan_jp[ch] = "・".join(val.split()[:3])
            elif field == "kJapaneseOn":
                unihan_jp_on[ch] = val.split()[0].lower()
            elif field == "kJapaneseKun":
                unihan_jp_kun[ch] = val.split()[0].lower()
            elif field == "kHangul":
                hang = val.split()[0].split(":")[0]
                if hang:
                    unihan_kr[ch] = hang
            elif field == "kKorean" and ch not in unihan_kr:
                unihan_kr[ch] = val.split()[0].lower()

    with open(CORP_DIR / "unihan/Unihan_IRGSources.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            field = parts[1]
            if not field.startswith("kIRG_"):
                continue
            cp = int(parts[0][2:], 16)
            ch = chr(cp)
            if ch not in catalog_set:
                continue
            if field == "kIRG_TSource":
                irg_tw.add(ch)
            elif field in ("kIRG_HSource", "kIRG_MSource"):
                irg_hk.add(ch)
            elif field == "kIRG_GSource":
                irg_cn.add(ch)
            elif field == "kIRG_JSource":
                irg_jp.add(ch)
            elif field in ("kIRG_KSource", "kIRG_KPSource"):
                irg_kr.add(ch)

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
            cp = int(parts[0][2:], 16)
            ch = chr(cp)
            tgts = [chr(int(m.group(1), 16)) for m in re.finditer(r"U\+([0-9A-F]{4,6})", parts[2])]
            if field == "kTraditionalVariant" and tgts:
                unihan_trad_var[ch] = tgts
            if field not in VAR_REL_MAP or ch not in catalog_set:
                continue
            rel = VAR_REL_MAP[field]
            for tgt in tgts:
                if tgt != ch and tgt in catalog_set:
                    unihan_variants[ch].append((tgt, rel))

    # Build strict Simplified-only character set for R547 enforcement
    SIMP_ONLY_CHARS = {c for c in simp_catalog_chars if CC_S2TW.convert(c) != c}
    for ch, tgts in unihan_trad_var.items():
        if ch not in tgts and CC_S2TW.convert(ch) != ch:
            SIMP_ONLY_CHARS.add(ch)
    # Also add strictly Japanese-only Shinjitai chars whose catalog type is kanji_jp or hanzi_simp
    for sh_c, tw_c in SHINJITAI_TO_TW.items():
        if sh_c != tw_c and catalog.get(sh_c, {}).get("scriptType") in ("kanji_jp", "hanzi_simp"):
            SIMP_ONLY_CHARS.add(sh_c)

    @functools.lru_cache(maxsize=262144)
    def _tw_trad_cached(text: str, headword: str, phrase_mode: bool) -> str:
        s = CC_S2TWP.convert(text) if phrase_mode else CC_S2TW.convert(text)
        if any(c != headword and c in SIMP_ONLY_CHARS for c in s):
            out = []
            for c in s:
                if c != headword and c in SIMP_ONLY_CHARS:
                    rep = CC_S2TW.convert(c)
                    if rep == c or rep in SIMP_ONLY_CHARS:
                        rep = SHINJITAI_TO_TW.get(c, c)
                    if (rep == c or rep in SIMP_ONLY_CHARS) and c in unihan_trad_var:
                        for cand in unihan_trad_var[c]:
                            if cand not in SIMP_ONLY_CHARS:
                                rep = cand
                                break
                    out.append(rep)
                else:
                    out.append(c)
            s = "".join(out)
        return s

    def to_tw_trad(text: str, headword: str = "", phrase_mode: bool = True) -> str:
        """Normalize text strictly to Taiwan Traditional Chinese with ZERO Simplified leaks (R547)."""
        if not text:
            return ""
        return _tw_trad_cached(text, headword, phrase_mode)

    @functools.lru_cache(maxsize=262144)
    def _hk_trad_cached(text: str, headword: str) -> str:
        s = CC_S2HK.convert(text) if any(c in SIMP_ONLY_CHARS for c in text) else CC_T2HK.convert(text)
        # Never introduce SIMP_ONLY overlap chars in HK (e.g. T2HK turning 悅->悦, or 揾->搵, 吓->下)
        if any(c != headword and (c in SIMP_ONLY_CHARS or c in ("揾", "吓")) for c in s):
            out = []
            for c in s:
                if c != headword and c == "揾":
                    out.append("搵")
                elif c != headword and c == "吓":
                    out.append("下")
                elif c != headword and c in SIMP_ONLY_CHARS:
                    rep = _tw_trad_cached(c, "", False)
                    if rep in SIMP_ONLY_CHARS:
                        rep = c
                    out.append(rep)
                else:
                    out.append(c)
            s = "".join(out)
        return s

    def to_hk_trad(text: str, headword: str = "") -> str:
        """Normalize text strictly to Hong Kong Traditional Chinese with ZERO Simplified leaks."""
        if not text:
            return ""
        return _hk_trad_cached(text, headword)

    @functools.lru_cache(maxsize=262144)
    def to_cn_simp(text: str) -> str:
        if not text:
            return ""
        s = CC_TW2SP.convert(text)
        if "幺" in s:
            s = s.replace("什幺", "什么").replace("怎幺", "怎么").replace("那幺", "那么").replace("这幺", "这么").replace("多幺", "多么")
        return s

    def has_simplified_leak(text: str, headword: str = "") -> bool:
        return any(c != headword and c in SIMP_ONLY_CHARS for c in (text or ""))

    print(
        f"  Unihan: defs={len(unihan_def):,}, mand={len(unihan_mand):,}, canto={len(unihan_canto):,}, "
        f"jp={len(unihan_jp):,}, SIMP_ONLY_CHARS={len(SIMP_ONLY_CHARS):,}",
        flush=True,
    )

    # Candidate phrases & sentences
    PHRASE_CAP = 10
    phrases_by_rc = {r: collections.defaultdict(list) for r in ("tw", "hk", "cn", "jp", "kr")}
    # best_sent[region][ch] = (score, text, reading, gloss, t_dict)
    best_sent = {r: {} for r in ("tw", "hk", "cn", "jp", "kr")}

    # Bilingual phrase translation lookup maps (populated as corpora stream)
    ja_to_zh_tw = {}     # ja word -> concise zh-TW
    ko_to_zh_tw = {}     # ko Hangul/Hanja word -> concise zh-TW
    hk_to_zh_tw = {}     # HK Cantonese word -> concise zh-TW
    zh_to_ja = {}        # Trad zh word -> concise ja
    zh_to_ko = {}        # Trad zh word -> concise ko
    ko_to_ja = {}        # ko word -> concise ja
    ja_to_ko = {}        # ja word -> concise ko
    cedict_trad_to_en = {}
    cedict_simp_to_en = {}
    en_to_zh_tw = {}     # norm_en -> (score, trad_zh)
    moe_trad_words = set()
    canto_only_words = set()

    def clean_trans_phrase(raw: str, target_lang: str, max_len: int = 16) -> str:
        """Strictly sanitize a dictionary gloss into a short, clean translation in target_lang."""
        if not raw:
            return ""
        s = raw.replace("\n", " ").replace("\r", " ").strip()
        if WIKT_META_GLOSS_RE.search(s):
            # Special salvage for ko Hanja gloss: `중문 (jungmun)的漢字：以現代標準漢語...` or `일본 (ilbon)的漢字：日本。`
            m_han = re.search(r"的[漢汉]字[：:]\s*([^。；\n]+)", s)
            if m_han and target_lang.startswith("zh"):
                s = m_han.group(1).strip()
                if WIKT_META_GLOSS_RE.search(s):
                    return ""
            else:
                return ""
        # Strip leading/trailing parenthetical tags like `(口語)` / `（書面）` / `(여성이)`
        s = re.sub(r"^\s*[（(][^）)]{1,18}[）)]\s*", "", s)
        s = re.sub(r"\s*[（(][^）)]*[）)]\s*", "", s)
        # Strip leading `^` from zhwiktionary ko translations
        s = s.lstrip("^·・• ")
        # Take first concise clause
        for sep in ("。", "；", ";", "，", ",", "、", "：", ":"):
            if sep in s:
                parts = [p.strip() for p in s.split(sep) if p.strip()]
                if parts:
                    if len(parts[0]) <= 5 and len(parts) >= 2 and len(parts[0]) + len(parts[1]) + 1 <= max_len:
                        joiner = "、" if target_lang.startswith("zh") else ("・" if target_lang == "ja" else ", ")
                        s = f"{parts[0]}{joiner}{parts[1]}"
                    else:
                        s = parts[0]
                    break
        s = s.strip(" 。；，、.;,:「」『』\"'")
        if not s or len(s) < 1 or len(s) > max_len:
            return ""
        if re.search(r"[A-Za-z]{2,}|[\[\]{}<>]", s):
            return ""
        if not is_clean_text(s):
            return ""
        if target_lang == "zh-TW":
            if not has_hanzi_char(s) or has_hangul(s) or any(is_kana(c) for c in s):
                return ""
            s = to_tw_trad(s)
            if has_simplified_leak(s):
                return ""
        elif target_lang == "zh-HK":
            if not has_hanzi_char(s) or has_hangul(s) or any(is_kana(c) for c in s):
                return ""
            s = to_hk_trad(s)
            if has_simplified_leak(s):
                return ""
        elif target_lang == "zh-CN":
            if not has_hanzi_char(s) or has_hangul(s) or any(is_kana(c) for c in s):
                return ""
            s = CC_TW2SP.convert(s)
        elif target_lang == "ja":
            if not has_japanese_script(s) or has_hangul(s):
                return ""
        elif target_lang == "ko":
            if not has_hangul(s):
                return ""
        return s

    def is_clean_modern_mandarin_sentence(text: str, reading: str = "", gloss: str = "", is_tw: bool = True) -> bool:
        if not text:
            return False
        L = len(text)
        if L < 4 or L > 34:
            return False
        if not is_clean_text(text, gloss):
            return False
        if any(is_kana(c) or is_hangul_syllable(c) for c in text):
            return False
        if PROPAGANDA_SLUR_RE.search(text) or "一起死" in text or "自殺" in text or "自杀" in text:
            return False
        if CLASSICAL_SENT_RE.search(text) or "──" in text:
            return False
        if gloss and CLASSICAL_SENT_RE.search(gloss):
            return False
        if reading and (NON_MANDARIN_ROMAN_RE.search(reading) or has_hanzi_char(reading)):
            return False
        if is_tw:
            if re.search(r"[A-Za-z0-9]", text):
                return False
            if any(c in DIALECT_CHARS_TW for c in text):
                return False
            if DIALECT_PHRASES_TW_RE.search(text):
                return False
            if BEIJING_ERHUA_RE.search(text):
                return False
            if has_simplified_leak(text):
                return False
        return True

    def add_phrase(region: str, ch: str, score: float, text: str, reading: str, gloss: str):
        if ch not in catalog_set:
            return
        if not text or not is_clean_text(text, gloss):
            return
        if region == "tw":
            if any(c != ch and c in DIALECT_CHARS_TW for c in text):
                return
            if has_simplified_leak(text, headword=ch):
                return
            if re.search(r"[A-Za-z0-9{}<>]", text):
                return
        elif region == "hk":
            if has_simplified_leak(text, headword=ch):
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
            min_i = min(range(len(lst)), key=lambda i: lst[i][0])
            if score > lst[min_i][0]:
                lst[min_i] = (score, text, reading, gloss)

    def offer_sentence(region: str, ch: str, score: float, text: str, reading: str, gloss: str, t_dict: dict = None):
        if ch not in catalog_set:
            return
        if not text or not is_clean_text(text, gloss):
            return
        if region == "tw":
            if not is_clean_modern_mandarin_sentence(text, reading, gloss, is_tw=True):
                return
        elif region == "cn":
            if not is_clean_modern_mandarin_sentence(text, reading, gloss, is_tw=False):
                return
        elif region == "hk":
            if has_simplified_leak(text, headword=ch) or PROPAGANDA_SLUR_RE.search(text):
                return
        cur = best_sent[region].get(ch)
        if cur is None or score > cur[0]:
            best_sent[region][ch] = (score, text, reading, gloss, dict(t_dict) if t_dict else {})

    def sentence_quality_score(text: str, has_reading: bool, gloss: str, is_quote: bool = False, source_bonus: float = 0.0, allow_empty_gloss: bool = False) -> float:
        L = len(text)
        if L < 4 or L > 38:
            return -1e9
        if not allow_empty_gloss and (not gloss or len(gloss) < 2 or len(gloss) > 160):
            return -1e9
        if not is_clean_text(text, gloss):
            return -1e9
        if is_quote:
            return -1e9
        score = 500.0 + source_bonus
        if 6 <= L <= 22:
            score += 200.0
        elif 4 <= L <= 28:
            score += 80.0
        else:
            score -= 80.0
        if has_reading:
            score += 140.0
        if any(p in text for p in ("。", "！", "？", ".", "!", "?")):
            score += 60.0
        if gloss and ("Tom" in gloss or "Mary" in gloss):
            score -= 90.0
        if any(nm in text for nm in ("トム", "メアリー", "湯姆", "汤姆", "瑪麗", "玛丽", "톰", "메리")):
            score -= 90.0
        return score


    return SimpleNamespace(
        t0=t0,
        catalog=catalog,
        catalog_order=catalog_order,
        catalog_set=catalog_set,
        simp_catalog_chars=simp_catalog_chars,
        curated_lexicon=curated_lexicon,
        everyday_phrases=everyday_phrases,
        unihan_def=unihan_def,
        unihan_mand=unihan_mand,
        unihan_canto=unihan_canto,
        unihan_jp=unihan_jp,
        unihan_jp_on=unihan_jp_on,
        unihan_jp_kun=unihan_jp_kun,
        unihan_kr=unihan_kr,
        unihan_variants=unihan_variants,
        unihan_trad_var=unihan_trad_var,
        irg_tw=irg_tw,
        irg_hk=irg_hk,
        irg_cn=irg_cn,
        irg_jp=irg_jp,
        irg_kr=irg_kr,
        SIMP_ONLY_CHARS=SIMP_ONLY_CHARS,
        to_tw_trad=to_tw_trad,
        to_hk_trad=to_hk_trad,
        to_cn_simp=to_cn_simp,
        has_simplified_leak=has_simplified_leak,
        PHRASE_CAP=PHRASE_CAP,
        phrases_by_rc=phrases_by_rc,
        best_sent=best_sent,
        ja_to_zh_tw=ja_to_zh_tw,
        ko_to_zh_tw=ko_to_zh_tw,
        hk_to_zh_tw=hk_to_zh_tw,
        zh_to_ja=zh_to_ja,
        zh_to_ko=zh_to_ko,
        ko_to_ja=ko_to_ja,
        ja_to_ko=ja_to_ko,
        cedict_trad_to_en=cedict_trad_to_en,
        cedict_simp_to_en=cedict_simp_to_en,
        en_to_zh_tw=en_to_zh_tw,
        moe_trad_words=moe_trad_words,
        canto_only_words=canto_only_words,
        clean_trans_phrase=clean_trans_phrase,
        is_clean_modern_mandarin_sentence=is_clean_modern_mandarin_sentence,
        add_phrase=add_phrase,
        offer_sentence=offer_sentence,
        sentence_quality_score=sentence_quality_score,
    )
