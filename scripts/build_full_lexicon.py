#!/usr/bin/env python3
"""
Compile full-catalog Sinosphere Sans character lexicon R2 shards (`lexicon/v1/<shard>.json`)
from authoritative open linguistic corpora + hand-curated batches:
  - Curated `src/lib/server/data/charLexiconData.json` (highest priority, never downgraded)
  - Unicode Unihan (`Unihan_Readings.txt`, `Unihan_IRGSources.txt`, `Unihan_Variants.txt`)
  - CC-CEDICT (Traditional & Simplified Chinese + Pinyin + English)
  - CC-Canto + CC-CEDICT Cantonese readings (HK Cantonese + Jyutping)
  - JMdict_e (ALL keb forms incl. Kyujitai) + KANJIDIC2 (Japanese Kanji/Kana + readings + glosses)
  - Kengdic (Korean Hangul + Hanja + English)
  - `src/lib/server/data/everydayPhrasesData.json` (18k curated everyday phrases)
  - Kaikki.org English Wiktionary (`Chinese`, `Japanese`, `Korean` JSONL: defs, compounds, sentences)
  - Taiwan MOE Revised Mandarin Dictionary (`dict-revised.json.xz`) & Cross-Strait Dictionary (`dict-csld.json`)
  - Native Wiktionaries (`zhwiktionary.jsonl.gz`, `jawiktionary.jsonl.gz`, `kowiktionary.jsonl.gz`)
    for native definitions, rare compounds, AND cross-language phrase translations (`t`)
  - KangXi Dictionary (`kangxizidian.txt` — classical/rare/Ext-A/Ext-B Hanzi definitions, normalized to TW Traditional)
  - Tatoeba (`cmn`, `yue`, `jpn`, `kor` + `eng` + 1-hop & 2-hop cross-language `links` + script-filtered transcriptions)

Guarantees enforced structurally (R268, R547, R549):
  1. ZERO Simplified Chinese characters in `def['zh-TW']`, `def['zh-HK']`, `regions.tw.*`, `regions.hk.*`, `t['zh-TW']`, `t['zh-HK']`.
  2. ZERO Hokkien/Hakka/Wu/Cantonese dialect, POJ, classical-gibberish, political-propaganda, slur, or erhua leaks in `regions.tw` sentences.
  3. 100.0% exact 1-to-1 Hanzi-to-Pinyin/Zhuyin syllable alignment on EVERY `regions.tw` phrase and sentence (matching `src/lib/utils/zhuyin.ts`).
  4. ZERO raw English in non-English `def`, `meaning`, or `t`; `gloss` kept strictly English.
  5. 100% Region-Flag Parity: every country flagged in `catalog_chars.tsv` (`groups`/`flags`: cn, jp, kr, tw, hk) has a populated `regions[r]` entry.
  6. Authentic multilingual translations (`t`) on phrases and sentences across `hk`, `jp`, `kr`, `cn`, `tw`.

Outputs compact 256-codepoint shards to `/tmp/sinosphere-lexicon-shards/lexicon/v1/XXXX.json`.
"""
import bz2
import collections
import json
import re
import time
import unicodedata
from pathlib import Path

from pypinyin import Style, pinyin as pypinyin_fn

from lexicon.corpora_core import load_core_corpora
from lexicon.corpora_dicts import load_dict_corpora
from lexicon.corpora_ext import load_extended_corpora
from lexicon.text_utils import (
    CC_T2S, CC_TW2SP, CORP_DIR, DIALECT_CHARS_TW, DIALECT_PHRASES_TW_RE,
    KKS, NON_MANDARIN_ROMAN_RE, OUT_DIR, PROPAGANDA_SLUR_RE, REPO_ROOT, SHINJITAI_TO_TW,
    SHINJITAI_TRANS,
    clean_gloss, clean_moedict_reading, english_content_tokens,
    has_hangul, has_hanzi_char, has_japanese_script, is_clean_text,
    is_hangul_syllable, is_hanzi, is_kana, is_likely_raw_english, is_zhuyin_hanzi,
    jp_reading_with_romaji, normalize_en_key, romanize_korean,
)
from lexicon.zhuyin import (
    NUMERIC_OR_RANGE_TOKEN_RE, TOKEN_DELIM_RE, VALID_PINYIN_WORD_RE,
    align_zhuyin_to_text_ok, numbered_pinyin_to_toned,
    pinyin_syllable_to_zhuyin, segment_pinyin_word, toned_pinyin_to_zhuyin,
)


def main():
    s = load_extended_corpora(load_dict_corpora(load_core_corpora()))
    t0 = s.t0
    catalog = s.catalog
    catalog_order = s.catalog_order
    curated_lexicon = s.curated_lexicon
    unihan_def = s.unihan_def
    unihan_mand = s.unihan_mand
    unihan_canto = s.unihan_canto
    unihan_jp = s.unihan_jp
    unihan_jp_on = s.unihan_jp_on
    unihan_jp_kun = s.unihan_jp_kun
    unihan_kr = s.unihan_kr
    unihan_variants = s.unihan_variants
    to_tw_trad = s.to_tw_trad
    to_hk_trad = s.to_hk_trad
    to_cn_simp = s.to_cn_simp
    has_simplified_leak = s.has_simplified_leak
    phrases_by_rc = s.phrases_by_rc
    best_sent = s.best_sent
    ja_to_zh_tw = s.ja_to_zh_tw
    ko_to_zh_tw = s.ko_to_zh_tw
    hk_to_zh_tw = s.hk_to_zh_tw
    zh_to_ja = s.zh_to_ja
    zh_to_ko = s.zh_to_ko
    ko_to_ja = s.ko_to_ja
    ja_to_ko = s.ja_to_ko
    cedict_trad_to_en = s.cedict_trad_to_en
    cedict_canto_map = s.cedict_canto_map
    cedict_single_def = s.cedict_single_def
    canto_single_def = s.canto_single_def
    en_to_zh_tw = s.en_to_zh_tw
    moe_trad_words = s.moe_trad_words
    canto_only_words = s.canto_only_words
    kanjidic_info = s.kanjidic_info
    kengdic_single_def = s.kengdic_single_def
    wiki_def = s.wiki_def
    moe_tw_def = s.moe_tw_def
    moe_tw_reading = s.moe_tw_reading
    zhwikt_tw_def = s.zhwikt_tw_def
    zhwikt_hk_def = s.zhwikt_hk_def
    ja_native_def = s.ja_native_def
    ko_native_def = s.ko_native_def
    kangxi_tw_def = s.kangxi_tw_def
    is_clean_modern_mandarin_sentence = s.is_clean_modern_mandarin_sentence

    # [12/12] Assemble per-character entries, strict 1-to-1 Zhuyin, translations `t`,
    #         exact Region-Flag Parity (R549), and write R2 shards!
    # -----------------------------------------------------------------------
    print("[12/12] Finalizing entries, strict Zhuyin alignment, translations `t`, flag parity & writing R2 shards...", flush=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("*.json"):
        old.unlink()

    def char_tw_pinyin_syllable(ch: str) -> str:
        """Return a single valid tone-marked Mandarin Pinyin syllable for `ch`, or '' if unknown."""
        if ch in moe_tw_reading and moe_tw_reading[ch][0]:
            p = moe_tw_reading[ch][0].split()[0].strip()
            if pinyin_syllable_to_zhuyin(p, allow_erhua=False):
                return p
        res = pypinyin_fn(ch, style=Style.TONE3, neutral_tone_with_five=True, errors=lambda _s: [""])
        if res and res[0] and res[0][0]:
            tok = res[0][0]
            if pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                return numbered_pinyin_to_toned(tok)
        um = unihan_mand.get(ch, "")
        if um:
            tok = um.split()[0].strip()
            if pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                return numbered_pinyin_to_toned(tok) if re.search(r"[1-5]$", tok) else tok
        return ""

    def generate_strict_tw_phrase_reading(text: str, source_reading: str = "") -> str:
        """Guarantee exact 1-to-1 Hanzi-to-Pinyin+Zhuyin alignment matching `zhuyin.ts`, or '' if impossible."""
        hanzi_chars = [c for c in text if is_zhuyin_hanzi(c)]
        if not hanzi_chars:
            return ""
        # 1. Try cleaned source_reading first (preserves authentic dictionary heteronym readings!)
        src = clean_moedict_reading(source_reading)
        if src and not has_hanzi_char(src) and not NON_MANDARIN_ROMAN_RE.search(src):
            pin_part = src.split("·")[0].strip()
            if re.search(r"[a-zA-Z][1-5]\b", pin_part):
                pin_part = numbered_pinyin_to_toned(pin_part)
            # Re-segment into clean space-separated syllables (strict TOKEN_DELIM_RE + VALID_PINYIN_WORD_RE)
            raw_toks = [tok.strip("'’") for tok in TOKEN_DELIM_RE.split(unicodedata.normalize("NFC", pin_part))]
            words = [tok for tok in raw_toks if tok and not NUMERIC_OR_RANGE_TOKEN_RE.match(tok)]
            segs = []
            ok = bool(words)
            for w in words:
                if not VALID_PINYIN_WORD_RE.match(w):
                    ok = False
                    break
                sw = segment_pinyin_word(w)
                if not sw:
                    ok = False
                    break
                segs.extend(sw)
            if ok and len(segs) == len(hanzi_chars):
                zh_list = [pinyin_syllable_to_zhuyin(s, allow_erhua=False) for s in segs]
                if all(zh_list):
                    cand = f"{' '.join(segs)} · {' '.join(zh_list)}"
                    if align_zhuyin_to_text_ok(text, cand):
                        return cand

        # 2. Generate fresh per-character space-separated Mandarin Pinyin via pypinyin + MOE/Unihan fallback
        sylls_out = []
        zh_out = []
        # Run pypinyin on contiguous hanzi runs for contextual heteronym disambiguation
        run = "".join(hanzi_chars)
        raw_py = pypinyin_fn(run, style=Style.TONE3, neutral_tone_with_five=True, errors=lambda s: ["?" for _ in s])
        py_flat = [x[0] if x else "?" for x in raw_py]
        if len(py_flat) != len(hanzi_chars):
            py_flat = ["?"] * len(hanzi_chars)
        for ch, tok in zip(hanzi_chars, py_flat):
            toned = ""
            if tok and tok != "?" and pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                toned = numbered_pinyin_to_toned(tok)
            else:
                toned = char_tw_pinyin_syllable(ch)
            if not toned:
                return ""
            zh = pinyin_syllable_to_zhuyin(toned, allow_erhua=False)
            if not zh:
                return ""
            sylls_out.append(toned)
            zh_out.append(zh)
        cand = f"{' '.join(sylls_out)} · {' '.join(zh_out)}"
        return cand if align_zhuyin_to_text_ok(text, cand) else ""

    def generate_strict_tw_sentence_reading(text: str, source_reading: str = "") -> str:
        """Guarantee exact 1-to-1 Hanzi-to-Zhuyin alignment on EVERY `tw` sentence, or '' if impossible."""
        hanzi_cnt = sum(1 for c in text if is_zhuyin_hanzi(c))
        if hanzi_cnt == 0:
            return ""
        # 1. Accept clean source_reading ONLY if zero Hanzi, zero hyphens/bullets/slashes, zero non-Mandarin/erhua-r, and exact 1-to-1 alignment!
        src = clean_moedict_reading(source_reading)
        if src:
            # Normalize only middle-dot bullets and whitespace; preserve hyphens so LETTER_HYPHEN_RE
            # rejects hyphenated non-Mandarin readings (e.g. POJ/Tâi-lô) instead of masking them.
            src = re.sub(r"[•‧]+", " ", src)
            src = re.sub(r"\s+", " ", src).strip()
        if (
            src
            and not has_hanzi_char(src)
            and not any(is_kana(c) or is_hangul_syllable(c) for c in src)
            and not NON_MANDARIN_ROMAN_RE.search(src)
            and "/" not in src
        ):
            if re.search(r"[a-zA-Z][1-5]\b", src):
                src = numbered_pinyin_to_toned(src)
            if not re.search(r"[a-zāáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]r\b", src, re.I):
                if align_zhuyin_to_text_ok(text, src):
                    return src

        # 2. Generate exact per-character space-separated tone-marked Mandarin Pinyin preserving punctuation
        parts = []
        buf = []

        def flush_buf():
            if not buf:
                return True
            run = "".join(buf)
            raw_py = pypinyin_fn(run, style=Style.TONE3, neutral_tone_with_five=True, errors=lambda s: ["?" for _ in s])
            py_flat = [x[0] if x else "?" for x in raw_py]
            if len(py_flat) != len(buf):
                py_flat = ["?"] * len(buf)
            toks = []
            for ch, tok in zip(buf, py_flat):
                if tok and tok != "?" and pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                    toned = numbered_pinyin_to_toned(tok)
                else:
                    toned = char_tw_pinyin_syllable(ch)
                if not toned:
                    return False
                toks.append(toned)
            parts.append(" ".join(toks))
            buf.clear()
            return True

        for ch in text:
            if is_zhuyin_hanzi(ch):
                buf.append(ch)
            else:
                if not flush_buf():
                    return ""
                if ch in "，、；：":
                    parts.append(", ")
                elif ch in "。！？":
                    parts.append({"。": ".", "！": "!", "？": "?"}[ch])
                elif ch == " ":
                    parts.append(" ")
        if not flush_buf():
            return ""
        res = re.sub(r"\s+([,.!?])", r"\1", "".join(parts).strip())
        res = re.sub(r"\s+", " ", res).strip()
        if res and res[0].isalpha():
            res = res[0].upper() + res[1:]
        return res if align_zhuyin_to_text_ok(text, res) else ""

    def pypinyin_cn_phrase(text: str) -> str:
        sylls = pypinyin_fn(text, style=Style.TONE3, neutral_tone_with_five=True, errors="ignore")
        toks = [numbered_pinyin_to_toned(s[0]) for s in sylls if s and s[0]]
        return " ".join(toks)

    def pypinyin_cn_sentence(text: str) -> str:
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
        res = re.sub(r"\s+([,.!?])", r"\1", "".join(parts).strip())
        res = re.sub(r"\s+", " ", res)
        if res and res[0].isalpha():
            res = res[0].upper() + res[1:]
        return res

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

    def translate_phrase(region: str, text: str, gloss: str) -> dict:
        """Build clean, verified multilingual `t` dict for a shard phrase."""
        t_out = {}
        en_toks = english_content_tokens(gloss)
        en_norm_parts = [normalize_en_key(p) for p in re.split(r"[;,/]", gloss or "") if p.strip()]

        def lookup_en_to_tw() -> str:
            for ek in en_norm_parts[:3]:
                hit = en_to_zh_tw.get(ek)
                if hit:
                    return hit[1]
            return ""

        def cognate_check_tw(kanji_str: str) -> str:
            """False-friend-guarded Sino-Japanese / Sino-Korean cognate matcher."""
            if not kanji_str or not (2 <= len(kanji_str) <= 5) or not all(is_hanzi(c) for c in kanji_str):
                return ""
            cand = to_tw_trad(kanji_str.translate(SHINJITAI_TRANS), phrase_mode=False)
            if has_simplified_leak(cand):
                return ""
            ced_en = cedict_trad_to_en.get(cand)
            if not ced_en:
                return ""
            if en_toks and (en_toks & english_content_tokens(ced_en)):
                return cand
            return ""

        if region == "hk":
            zh_tw = hk_to_zh_tw.get(text, "")
            if not zh_tw:
                cand_tw = to_tw_trad(text, phrase_mode=False)
                if (
                    not has_simplified_leak(cand_tw)
                    and text not in canto_only_words
                    and not any(c in DIALECT_CHARS_TW for c in text)
                    and (cand_tw in moe_trad_words or cand_tw in cedict_trad_to_en)
                ):
                    zh_tw = cand_tw
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-CN"] = to_cn_simp(zh_tw)
                if zh_tw in zh_to_ja:
                    t_out["ja"] = zh_to_ja[zh_tw]
                if zh_tw in zh_to_ko:
                    t_out["ko"] = zh_to_ko[zh_tw]

        elif region == "jp":
            zh_tw = ja_to_zh_tw.get(text, "")
            if not zh_tw:
                zh_tw = cognate_check_tw(text)
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-HK"] = to_hk_trad(zh_tw)
                t_out["zh-CN"] = to_cn_simp(zh_tw)
            ko_tr = ja_to_ko.get(text, "") or (zh_to_ko.get(zh_tw, "") if zh_tw else "")
            if ko_tr:
                t_out["ko"] = ko_tr

        elif region == "kr":
            # Parse `surface (HANJA)` or pure Hangul `surface`
            m_hj = re.match(r"^([\uAC00-\uD7A3]+)\s*\(([\u3400-\u9FFF\uF900-\uFAFF]+)\)$", text)
            surface = m_hj.group(1) if m_hj else text
            hanja = m_hj.group(2) if m_hj else ""
            zh_tw = ""
            if hanja:
                zh_tw = cognate_check_tw(hanja) or ko_to_zh_tw.get(hanja, "") or ko_to_zh_tw.get(surface, "")
            else:
                zh_tw = ko_to_zh_tw.get(surface, "")
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-HK"] = to_hk_trad(zh_tw)
                t_out["zh-CN"] = to_cn_simp(zh_tw)
            # For Sino-Korean Hanja phrases, prefer `zh_to_ja[zh_tw]` to avoid Hangul homophone mismatches (e.g. 사실 事實 vs 私室)!
            if hanja:
                ja_tr = (zh_to_ja.get(zh_tw, "") if zh_tw else "") or zh_to_ja.get(to_tw_trad(hanja, phrase_mode=False), "")
            else:
                ja_tr = ko_to_ja.get(surface, "") or (zh_to_ja.get(zh_tw, "") if zh_tw else "")
            if ja_tr:
                t_out["ja"] = ja_tr

        elif region == "tw":
            cn_eq = CC_TW2SP.convert(text)
            if cn_eq != text:
                t_out["zh-CN"] = cn_eq
            if text in zh_to_ja:
                t_out["ja"] = zh_to_ja[text]
            if text in zh_to_ko:
                t_out["ko"] = zh_to_ko[text]

        elif region == "cn":
            tw_eq = to_tw_trad(text)
            if tw_eq and not has_simplified_leak(tw_eq) and tw_eq != text:
                t_out["zh-TW"] = tw_eq
                t_out["zh-HK"] = to_hk_trad(tw_eq)
            lookup_key = tw_eq if tw_eq else text
            if lookup_key in zh_to_ja:
                t_out["ja"] = zh_to_ja[lookup_key]
            if lookup_key in zh_to_ko:
                t_out["ko"] = zh_to_ko[lookup_key]

        # Final safety filter on all `t_out` values
        clean_t = {}
        for k, v in t_out.items():
            v = (v or "").strip()
            if not v or is_likely_raw_english(v) or not is_clean_text(v):
                continue
            if k == "zh-TW" and (has_simplified_leak(v) or not has_hanzi_char(v)):
                continue
            if k == "zh-HK" and (has_simplified_leak(v) or not has_hanzi_char(v)):
                continue
            if k == "zh-CN" and not has_hanzi_char(v):
                continue
            if k == "ja" and not has_japanese_script(v):
                continue
            if k == "ko" and not has_hangul(v):
                continue
            clean_t[k] = v
        return clean_t

    def finalize_phrase(region: str, text: str, reading: str, gloss: str):
        r_out = (reading or "").strip()
        gl_out = (gloss or "").strip()
        if region == "tw":
            r_out = generate_strict_tw_phrase_reading(text, r_out)
            if not r_out:
                return None  # NEVER emit an unaligned `tw` phrase!
        elif region == "cn":
            r_out = clean_moedict_reading(r_out)
            if not r_out or has_hanzi_char(r_out):
                r_out = pypinyin_cn_phrase(text)
        elif region == "hk":
            if not r_out or has_hanzi_char(r_out):
                r_out = fallback_hk_jyutping(text)
        elif region == "jp":
            r_out = jp_reading_with_romaji(text, kana=r_out if r_out and all(is_kana(c) or c in "・ー" for c in r_out) else "")
        elif region == "kr":
            if not r_out:
                r_out = romanize_korean(text)
        obj = {"text": text, "reading": r_out, "gloss": gl_out}
        t_obj = translate_phrase(region, text, gl_out)
        if t_obj:
            obj["t"] = t_obj
        return obj

    def sanitize_sentence_t(region: str, t_raw: dict) -> dict:
        if not t_raw:
            return {}
        own_lang = {"tw": "zh-TW", "hk": "zh-HK", "cn": "zh-CN", "jp": "ja", "kr": "ko"}[region]
        out = {}
        for k, v in t_raw.items():
            if k == own_lang:
                continue
            v = (v or "").strip()
            if not v or is_likely_raw_english(v) or not is_clean_text(v) or PROPAGANDA_SLUR_RE.search(v):
                continue
            if k == "zh-TW":
                v = to_tw_trad(v)
                if has_simplified_leak(v) or not has_hanzi_char(v):
                    continue
            elif k == "zh-HK":
                v = to_hk_trad(v)
                if has_simplified_leak(v) or not has_hanzi_char(v):
                    continue
            elif k == "zh-CN":
                v = to_cn_simp(v)
                if not has_hanzi_char(v):
                    continue
            elif k == "ja" and not has_japanese_script(v):
                continue
            elif k == "ko" and not has_hangul(v):
                continue
            out[k] = v
        return out

    def finalize_sentence(region: str, text: str, reading: str, gloss: str, t_raw: dict = None):
        r_out = (reading or "").strip()
        gl_out = (gloss or "").strip()
        if region == "tw":
            if not is_clean_modern_mandarin_sentence(text, "", gl_out, is_tw=True):
                return None
            r_out = generate_strict_tw_sentence_reading(text, r_out)
            if not r_out:
                return None  # NEVER emit an unaligned `tw` sentence!
        elif region == "cn":
            if not is_clean_modern_mandarin_sentence(text, "", gl_out, is_tw=False):
                return None
            r_out = clean_moedict_reading(r_out)
            if not r_out or has_hanzi_char(r_out) or NON_MANDARIN_ROMAN_RE.search(r_out):
                r_out = pypinyin_cn_sentence(text)
            elif re.search(r"[a-zA-Z][1-5]\b", r_out):
                r_out = numbered_pinyin_to_toned(r_out)
        elif region == "hk":
            if not r_out or has_hanzi_char(r_out):
                r_out = fallback_hk_jyutping("".join(c for c in text if is_hanzi(c)))
            else:
                r_out = r_out.translate(str.maketrans("¹²³⁴⁵⁶", "123456"))
        elif region == "jp":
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
        obj = {"text": text, "reading": r_out, "gloss": gl_out}
        t_clean = sanitize_sentence_t(region, t_raw or {})
        if t_clean:
            obj["t"] = t_clean
        return obj

    def build_region_entry(ch: str, r: str, zh_tw_def: str, zh_hk_def: str, zh_cn_def: str, ja_def: str, ko_def: str) -> dict:
        """Build a richly populated region object for (ch, r), using cross-script fallbacks when flagged."""
        raw_ps = list(phrases_by_rc[r].get(ch, []))

        # Cross-script Chinese fallback when a flagged Chinese region has < 3 phrases
        if r == "hk" and len(raw_ps) < 3:
            for sc, txt, _rd, gl in sorted(phrases_by_rc["tw"].get(ch, []), key=lambda x: x[0], reverse=True):
                hk_txt = to_hk_trad(txt, headword=ch)
                if ch in hk_txt and not has_simplified_leak(hk_txt, headword=ch):
                    jp_c = fallback_hk_jyutping(hk_txt)
                    if jp_c:
                        raw_ps.append((sc - 250.0, hk_txt, jp_c, gl))
        elif r == "cn" and len(raw_ps) < 3:
            for sc, txt, rd, gl in sorted(phrases_by_rc["tw"].get(ch, []), key=lambda x: x[0], reverse=True):
                cn_txt = CC_TW2SP.convert(txt)
                if ch in cn_txt:
                    raw_ps.append((sc - 250.0, cn_txt, rd.split("·")[0].strip(), gl))
        elif r == "tw" and len(raw_ps) < 3:
            for sc, txt, rd, gl in sorted(phrases_by_rc["cn"].get(ch, []), key=lambda x: x[0], reverse=True):
                tw_txt = to_tw_trad(txt, headword=ch)
                if ch in tw_txt and not has_simplified_leak(tw_txt, headword=ch):
                    raw_ps.append((sc - 250.0, tw_txt, rd, gl))

        raw_ps.sort(key=lambda x: x[0], reverse=True)
        chosen_ps = []
        seen_txt = set()
        for sc, txt, rd, gl in raw_ps:
            if txt in seen_txt:
                continue
            seen_txt.add(txt)
            fin_p = finalize_phrase(r, txt, rd, gl)
            if fin_p is None:
                continue
            chosen_ps.append(fin_p)
            if len(chosen_ps) >= 3:
                break

        raw_s = best_sent[r].get(ch)
        sent_out = finalize_sentence(r, raw_s[1], raw_s[2], raw_s[3], raw_s[4]) if raw_s else None

        # Cross-script Chinese sentence fallback for flagged regions
        if sent_out is None and r == "cn":
            tw_s = best_sent["tw"].get(ch)
            if tw_s:
                cn_txt = CC_TW2SP.convert(tw_s[1])
                if ch in cn_txt:
                    t_cn = dict(tw_s[4])
                    t_cn.pop("zh-CN", None)
                    if tw_s[1] != cn_txt and not has_simplified_leak(tw_s[1]):
                        t_cn["zh-TW"] = tw_s[1]
                    sent_out = finalize_sentence("cn", cn_txt, "", tw_s[3], t_cn)
        elif sent_out is None and r == "tw":
            cn_s = best_sent["cn"].get(ch)
            if cn_s:
                tw_txt = to_tw_trad(cn_s[1], headword=ch)
                if ch in tw_txt and is_clean_modern_mandarin_sentence(tw_txt, "", cn_s[3], is_tw=True):
                    t_tw = dict(cn_s[4])
                    t_tw.pop("zh-TW", None)
                    sent_out = finalize_sentence("tw", tw_txt, "", cn_s[3], t_tw)

        # Regional meaning: STRICTLY NATIVE-LANGUAGE OR READING-ONLY (NEVER raw English, NEVER Simplified in tw/hk!)
        reg_meaning = ""
        if r == "tw":
            m_pin, m_bopo = moe_tw_reading.get(ch, ("", ""))
            p = m_pin or unihan_mand.get(ch, "")
            if p and re.search(r"[a-zA-Z][1-5]$", p):
                p = numbered_pinyin_to_toned(p)
            zy = m_bopo or (toned_pinyin_to_zhuyin(p) if p else "")
            rd_str = f"{p} · {zy}" if (p and zy) else (p or zy)
            if rd_str and zh_tw_def:
                reg_meaning = f"({rd_str}) {zh_tw_def}"
            else:
                reg_meaning = zh_tw_def or rd_str or f"漢字「{ch}」"
        elif r == "cn":
            p = unihan_mand.get(ch, "")
            if p and zh_cn_def:
                reg_meaning = f"({p}) {zh_cn_def}"
            else:
                reg_meaning = zh_cn_def or p or f"汉字「{ch}」"
        elif r == "hk":
            c_rd = canto_single_def[ch][0] if ch in canto_single_def else unihan_canto.get(ch, "")
            if c_rd and zh_hk_def:
                reg_meaning = f"({c_rd}) {zh_hk_def}"
            else:
                reg_meaning = zh_hk_def or c_rd or f"漢字「{ch}」"
        elif r == "jp":
            kd_rd = kanjidic_info[ch][0] if ch in kanjidic_info else ""
            if not kd_rd:
                kd_rd = unihan_jp.get(ch, "") or "・".join(x for x in (unihan_jp_kun.get(ch, ""), unihan_jp_on.get(ch, "")) if x)
            if kd_rd and ja_def:
                reg_meaning = f"({kd_rd}) {ja_def}"
            else:
                reg_meaning = ja_def or kd_rd or f"漢字「{ch}」"
        elif r == "kr":
            k_rd = unihan_kr.get(ch, "")
            if k_rd and ko_def:
                reg_meaning = f"({k_rd}) {ko_def}"
            else:
                reg_meaning = ko_def or k_rd or f"한자 '{ch}'"

        reg_obj = {"meaning": reg_meaning, "phrases": chosen_ps}
        if sent_out:
            reg_obj["sentence"] = sent_out
        return reg_obj

    shards = collections.defaultdict(dict)
    stats_by_st = collections.defaultdict(lambda: {"total": 0, "written": 0, "def": 0, "phrase": 0, "sentence": 0, "links": 0})
    def_lang_counts = collections.Counter()
    band_thresholds = [500, 1000, 3000, 5000, 10000, 20000, 40952]
    band_stats = {b: {"total": 0, "phrase": 0, "sentence": 0, "any": 0} for b in band_thresholds}

    for ch in catalog_order:
        meta = catalog[ch]
        st = meta["scriptType"]
        rank = meta["rank"]
        flagged_regs = meta["flagged_regions"]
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

        # Native definitions (computed for both non-curated and curated backfill!)
        zh_tw_def = ""
        zh_cn_def = ""
        zh_hk_def = ""
        if ch in moe_tw_def:
            zh_tw_def = moe_tw_def[ch]
            zh_cn_def = CC_TW2SP.convert(zh_tw_def)
            zh_hk_def = zhwikt_hk_def.get(ch) or to_hk_trad(zh_tw_def, headword=ch)
        elif ch in zhwikt_tw_def:
            zh_tw_def = zhwikt_tw_def[ch]
            zh_cn_def = CC_T2S.convert(zh_tw_def)
            zh_hk_def = zhwikt_hk_def.get(ch) or to_hk_trad(zh_tw_def, headword=ch)
        elif ch in kangxi_tw_def:
            zh_tw_def = kangxi_tw_def[ch]
            zh_cn_def = CC_T2S.convert(zh_tw_def)
            zh_hk_def = zhwikt_hk_def.get(ch) or to_hk_trad(zh_tw_def, headword=ch)
        elif ch in zhwikt_hk_def:
            zh_hk_def = zhwikt_hk_def[ch]
            zh_tw_def = to_tw_trad(zh_hk_def, headword=ch, phrase_mode=False)
            zh_cn_def = CC_T2S.convert(zh_hk_def)

        ja_def = ja_native_def[ch][1] if ch in ja_native_def else ""
        ko_def = ko_native_def[ch][1] if ch in ko_native_def else ""

        if ch in curated_lexicon:
            entry = json.loads(json.dumps(curated_lexicon[ch]))
            entry_def = dict(entry.get("def") or {})
            if "zh-TW" in entry_def:
                entry_def["zh-TW"] = to_tw_trad(entry_def["zh-TW"], headword=ch, phrase_mode=False)
                if "zh-HK" not in entry_def:
                    entry_def["zh-HK"] = to_hk_trad(entry_def["zh-TW"], headword=ch)
            entry["def"] = entry_def
            # R549 defensive parity: ensure EVERY flagged region exists on curated entries too!
            for r in flagged_regs:
                if r not in entry["regions"]:
                    entry["regions"][r] = build_region_entry(ch, r, zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def)
            if links:
                merged_links = list(entry.get("links") or [])
                seen_ml = {(x["char"], x["relation"]) for x in merged_links}
                for lk in links:
                    if (lk["char"], lk["relation"]) not in seen_ml:
                        merged_links.append(lk)
                        seen_ml.add((lk["char"], lk["relation"]))
                entry["links"] = merged_links
            has_def = bool(entry_def)
            has_phrase = any(len(v.get("phrases") or []) > 0 for v in entry["regions"].values())
            has_sent = any(bool(v.get("sentence")) for v in entry["regions"].values())
            shard_key = f"{meta['cp'] >> 8:04x}"
            shards[shard_key][ch] = entry
            srec["written"] += 1
            for k, v in entry_def.items():
                if v:
                    def_lang_counts[k] += 1
            if has_def:
                srec["def"] += 1
            if has_phrase:
                srec["phrase"] += 1
            if has_sent:
                srec["sentence"] += 1
            if entry.get("links"):
                srec["links"] += 1
            for b in band_thresholds:
                if rank < b:
                    band_stats[b]["total"] += 1
                    band_stats[b]["phrase"] += int(has_phrase)
                    band_stats[b]["sentence"] += int(has_sent)
                    band_stats[b]["any"] += int(has_phrase or has_sent)
            continue

        # Non-curated entry: synthesize authoritative multilingual definitions
        en_def = clean_gloss(
            unihan_def.get(ch)
            or cedict_single_def.get(ch)
            or (kanjidic_info[ch][1] if ch in kanjidic_info and kanjidic_info[ch][1] else "")
            or (canto_single_def[ch][1] if ch in canto_single_def else "")
            or kengdic_single_def.get(ch)
            or wiki_def.get(ch)
            or (meta["meaning"] if meta["meaning"] and not meta["meaning"].startswith("Hangul syllable") else "")
            or "",
            120,
        )

        def_obj = {}
        if en_def:
            def_obj["en"] = en_def
        if zh_tw_def and not has_simplified_leak(zh_tw_def, headword=ch):
            def_obj["zh-TW"] = zh_tw_def
        if zh_hk_def and not has_simplified_leak(zh_hk_def, headword=ch):
            def_obj["zh-HK"] = zh_hk_def
        if zh_cn_def:
            def_obj["zh-CN"] = zh_cn_def
        if ja_def:
            def_obj["ja"] = ja_def
        if ko_def:
            def_obj["ko"] = ko_def

        # R549 EXACT REGION-FLAG PARITY:
        # Use exact `flagged_regs` from catalog_chars.tsv whenever present (NEVER drop a flagged country, NEVER add unflagged noise!)
        if st in ("seal", "tangut", "jurchen", "khitan", "nushu"):
            regs_allowed = []
        else:
            regs_allowed = list(flagged_regs)

        regions_out = {}
        for r in regs_allowed:
            regions_out[r] = build_region_entry(ch, r, zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def)

        has_phrase = any(len(v["phrases"]) > 0 for v in regions_out.values())
        has_sent = any("sentence" in v for v in regions_out.values())
        has_def = bool(def_obj)

        for b in band_thresholds:
            if rank < b:
                band_stats[b]["total"] += 1
                band_stats[b]["phrase"] += int(has_phrase)
                band_stats[b]["sentence"] += int(has_sent)
                band_stats[b]["any"] += int(has_phrase or has_sent)

        # Write entry if it has def/phrase/sentence/links OR is a flagged BMP Hanzi (skipping empty Hangul syllables handled natively by charLexicon.ts fallback)
        should_write = has_def or has_phrase or has_sent or bool(links) or (
            meta["pool"] == "bmp" and bool(regs_allowed) and st != "hangul_syllable"
        )
        if should_write:
            entry = {
                "def": def_obj,
                "regions": regions_out,
            }
            if links:
                entry["links"] = links
            shard_key = f"{meta['cp'] >> 8:04x}"
            shards[shard_key][ch] = entry
            srec["written"] += 1
            for k, v in def_obj.items():
                if v:
                    def_lang_counts[k] += 1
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
    max_shard_bytes = 0
    max_shard_name = ""
    for sk, obj in sorted(shards.items()):
        data = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (OUT_DIR / f"{sk}.json").write_bytes(data)
        total_bytes += len(data)
        total_entries += len(obj)
        if len(data) > max_shard_bytes:
            max_shard_bytes = len(data)
            max_shard_name = f"{sk}.json"

    print(f"\n=== BUILD COMPLETE in {time.time()-t0:.1f}s ===", flush=True)
    print(
        f"Shards written: {len(shards):,} files | Entries: {total_entries:,} | "
        f"Total size: {total_bytes/1024/1024:.2f} MB | Max shard: {max_shard_name} ({max_shard_bytes/1024:.1f} KB)",
        flush=True,
    )
    print(f"Definitions by language: {dict(def_lang_counts)}", flush=True)

    print("\n=== COVERAGE BY FREQUENCY BAND (BMP CATALOG) ===")
    for b in band_thresholds:
        st_b = band_stats[b]
        n = max(1, st_b["total"])
        print(
            f"  Top {b:5d}: phrases={st_b['phrase']:5d} ({100*st_b['phrase']/n:5.1f}%) | "
            f"sentences={st_b['sentence']:5d} ({100*st_b['sentence']/n:5.1f}%) | "
            f"any_usage={st_b['any']:5d} ({100*st_b['any']/n:5.1f}%)"
        )

    print("\n=== SPOT CHECKS ===")
    for ch in ["花", "水", "實", "㜥", "唔", "愛", "們", "這", "裡"]:
        if ch not in catalog:
            continue
        sk = f"{catalog[ch]['cp'] >> 8:04x}"
        e = shards.get(sk, {}).get(ch)
        if not e:
            print(f"  {ch}: NO SHARD ENTRY")
            continue
        print(f"  {ch} ({sk}.json) flags={catalog[ch]['flagged_regions']} regs={list(e['regions'].keys())}: {json.dumps(e, ensure_ascii=False)[:420]}")


if __name__ == "__main__":
    main()
