"""Lexicon entry assembly helpers (Step 12/12): readings, translations, sentences & region builders."""
import re
import unicodedata

from pypinyin import Style, pinyin as pypinyin_fn

from .text_utils import (
    CC_T2S,
    CC_TW2SP,
    DIALECT_CHARS_TW,
    KKS,
    NON_MANDARIN_ROMAN_RE,
    PROPAGANDA_SLUR_RE,
    SHINJITAI_TRANS,
    clean_moedict_reading,
    english_content_tokens,
    has_hangul,
    has_hanzi_char,
    has_japanese_script,
    is_clean_text,
    is_hangul_syllable,
    is_hanzi,
    is_kana,
    is_likely_raw_english,
    is_zhuyin_hanzi,
    jp_reading_with_romaji,
    normalize_en_key,
    romanize_korean,
)
from .zhuyin import (
    NUMERIC_OR_RANGE_TOKEN_RE,
    TOKEN_DELIM_RE,
    VALID_PINYIN_WORD_RE,
    align_zhuyin_to_text_ok,
    numbered_pinyin_to_toned,
    pinyin_syllable_to_zhuyin,
    segment_pinyin_word,
    toned_pinyin_to_zhuyin,
)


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


class LexiconAssembler:
    """Assembles per-character lexicon entries, strict Zhuyin readings, translations & region blocks."""

    def __init__(self, state):
        self.unihan_mand = state.unihan_mand
        self.unihan_canto = state.unihan_canto
        self.unihan_jp = state.unihan_jp
        self.unihan_jp_on = state.unihan_jp_on
        self.unihan_jp_kun = state.unihan_jp_kun
        self.unihan_kr = state.unihan_kr
        self.unihan_variants = state.unihan_variants
        self.to_tw_trad = state.to_tw_trad
        self.to_hk_trad = state.to_hk_trad
        self.to_cn_simp = state.to_cn_simp
        self.has_simplified_leak = state.has_simplified_leak
        self.phrases_by_rc = state.phrases_by_rc
        self.best_sent = state.best_sent
        self.ja_to_zh_tw = state.ja_to_zh_tw
        self.ko_to_zh_tw = state.ko_to_zh_tw
        self.hk_to_zh_tw = state.hk_to_zh_tw
        self.zh_to_ja = state.zh_to_ja
        self.zh_to_ko = state.zh_to_ko
        self.ko_to_ja = state.ko_to_ja
        self.ja_to_ko = state.ja_to_ko
        self.cedict_trad_to_en = state.cedict_trad_to_en
        self.cedict_canto_map = state.cedict_canto_map
        self.canto_single_def = state.canto_single_def
        self.en_to_zh_tw = state.en_to_zh_tw
        self.moe_trad_words = state.moe_trad_words
        self.canto_only_words = state.canto_only_words
        self.kanjidic_info = state.kanjidic_info
        self.moe_tw_def = state.moe_tw_def
        self.moe_tw_reading = state.moe_tw_reading
        self.zhwikt_tw_def = state.zhwikt_tw_def
        self.zhwikt_hk_def = state.zhwikt_hk_def
        self.ja_native_def = state.ja_native_def
        self.ko_native_def = state.ko_native_def
        self.kangxi_tw_def = state.kangxi_tw_def
        self.is_clean_modern_mandarin_sentence = state.is_clean_modern_mandarin_sentence

    def char_tw_pinyin_syllable(self, ch: str) -> str:
        """Return a single valid tone-marked Mandarin Pinyin syllable for `ch`, or '' if unknown."""
        if ch in self.moe_tw_reading and self.moe_tw_reading[ch][0]:
            p = self.moe_tw_reading[ch][0].split()[0].strip()
            if pinyin_syllable_to_zhuyin(p, allow_erhua=False):
                return p
        res = pypinyin_fn(ch, style=Style.TONE3, neutral_tone_with_five=True, errors=lambda _s: [""])
        if res and res[0] and res[0][0]:
            tok = res[0][0]
            if pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                return numbered_pinyin_to_toned(tok)
        um = self.unihan_mand.get(ch, "")
        if um:
            tok = um.split()[0].strip()
            if pinyin_syllable_to_zhuyin(tok, allow_erhua=False):
                return numbered_pinyin_to_toned(tok) if re.search(r"[1-5]$", tok) else tok
        return ""

    def generate_strict_tw_phrase_reading(self, text: str, source_reading: str = "") -> str:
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
                toned = self.char_tw_pinyin_syllable(ch)
            if not toned:
                return ""
            zh = pinyin_syllable_to_zhuyin(toned, allow_erhua=False)
            if not zh:
                return ""
            sylls_out.append(toned)
            zh_out.append(zh)
        cand = f"{' '.join(sylls_out)} · {' '.join(zh_out)}"
        return cand if align_zhuyin_to_text_ok(text, cand) else ""

    def generate_strict_tw_sentence_reading(self, text: str, source_reading: str = "") -> str:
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
                    toned = self.char_tw_pinyin_syllable(ch)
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

    def fallback_hk_jyutping(self, text: str) -> str:
        if text in self.cedict_canto_map:
            return self.cedict_canto_map[text]
        parts = []
        for c in text:
            jp = self.unihan_canto.get(c)
            if not jp:
                return ""
            parts.append(jp)
        return " ".join(parts)

    def translate_phrase(self, region: str, text: str, gloss: str) -> dict:
        """Build clean, verified multilingual `t` dict for a shard phrase."""
        t_out = {}
        en_toks = english_content_tokens(gloss)
        en_norm_parts = [normalize_en_key(p) for p in re.split(r"[;,/]", gloss or "") if p.strip()]

        def lookup_en_to_tw() -> str:
            for ek in en_norm_parts[:3]:
                hit = self.en_to_zh_tw.get(ek)
                if hit:
                    return hit[1]
            return ""

        def cognate_check_tw(kanji_str: str) -> str:
            """False-friend-guarded Sino-Japanese / Sino-Korean cognate matcher."""
            if not kanji_str or not (2 <= len(kanji_str) <= 5) or not all(is_hanzi(c) for c in kanji_str):
                return ""
            cand = self.to_tw_trad(kanji_str.translate(SHINJITAI_TRANS), phrase_mode=False)
            if self.has_simplified_leak(cand):
                return ""
            ced_en = self.cedict_trad_to_en.get(cand)
            if not ced_en:
                return ""
            if en_toks and (en_toks & english_content_tokens(ced_en)):
                return cand
            return ""

        if region == "hk":
            zh_tw = self.hk_to_zh_tw.get(text, "")
            if not zh_tw:
                cand_tw = self.to_tw_trad(text, phrase_mode=False)
                if (
                    not self.has_simplified_leak(cand_tw)
                    and text not in self.canto_only_words
                    and not any(c in DIALECT_CHARS_TW for c in text)
                    and (cand_tw in self.moe_trad_words or cand_tw in self.cedict_trad_to_en)
                ):
                    zh_tw = cand_tw
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not self.has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-CN"] = self.to_cn_simp(zh_tw)
                if zh_tw in self.zh_to_ja:
                    t_out["ja"] = self.zh_to_ja[zh_tw]
                if zh_tw in self.zh_to_ko:
                    t_out["ko"] = self.zh_to_ko[zh_tw]

        elif region == "jp":
            zh_tw = self.ja_to_zh_tw.get(text, "")
            if not zh_tw:
                zh_tw = cognate_check_tw(text)
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not self.has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-HK"] = self.to_hk_trad(zh_tw)
                t_out["zh-CN"] = self.to_cn_simp(zh_tw)
            ko_tr = self.ja_to_ko.get(text, "") or (self.zh_to_ko.get(zh_tw, "") if zh_tw else "")
            if ko_tr:
                t_out["ko"] = ko_tr

        elif region == "kr":
            # Parse `surface (HANJA)` or pure Hangul `surface`
            m_hj = re.match(r"^([\uAC00-\uD7A3]+)\s*\(([\u3400-\u9FFF\uF900-\uFAFF]+)\)$", text)
            surface = m_hj.group(1) if m_hj else text
            hanja = m_hj.group(2) if m_hj else ""
            zh_tw = ""
            if hanja:
                zh_tw = cognate_check_tw(hanja) or self.ko_to_zh_tw.get(hanja, "") or self.ko_to_zh_tw.get(surface, "")
            else:
                zh_tw = self.ko_to_zh_tw.get(surface, "")
            if not zh_tw:
                zh_tw = lookup_en_to_tw()
            if zh_tw and not self.has_simplified_leak(zh_tw):
                t_out["zh-TW"] = zh_tw
                t_out["zh-HK"] = self.to_hk_trad(zh_tw)
                t_out["zh-CN"] = self.to_cn_simp(zh_tw)
            # For Sino-Korean Hanja phrases, prefer `zh_to_ja[zh_tw]` to avoid Hangul homophone mismatches (e.g. 사실 事實 vs 私室)!
            if hanja:
                ja_tr = (self.zh_to_ja.get(zh_tw, "") if zh_tw else "") or self.zh_to_ja.get(
                    self.to_tw_trad(hanja, phrase_mode=False), ""
                )
            else:
                ja_tr = self.ko_to_ja.get(surface, "") or (self.zh_to_ja.get(zh_tw, "") if zh_tw else "")
            if ja_tr:
                t_out["ja"] = ja_tr

        elif region == "tw":
            cn_eq = CC_TW2SP.convert(text)
            if cn_eq != text:
                t_out["zh-CN"] = cn_eq
            if text in self.zh_to_ja:
                t_out["ja"] = self.zh_to_ja[text]
            if text in self.zh_to_ko:
                t_out["ko"] = self.zh_to_ko[text]

        elif region == "cn":
            tw_eq = self.to_tw_trad(text)
            if tw_eq and not self.has_simplified_leak(tw_eq) and tw_eq != text:
                t_out["zh-TW"] = tw_eq
                t_out["zh-HK"] = self.to_hk_trad(tw_eq)
            lookup_key = tw_eq if tw_eq else text
            if lookup_key in self.zh_to_ja:
                t_out["ja"] = self.zh_to_ja[lookup_key]
            if lookup_key in self.zh_to_ko:
                t_out["ko"] = self.zh_to_ko[lookup_key]

        # Final safety filter on all `t_out` values
        clean_t = {}
        for k, v in t_out.items():
            v = (v or "").strip()
            if not v or is_likely_raw_english(v) or not is_clean_text(v):
                continue
            if k == "zh-TW" and (self.has_simplified_leak(v) or not has_hanzi_char(v)):
                continue
            if k == "zh-HK" and (self.has_simplified_leak(v) or not has_hanzi_char(v)):
                continue
            if k == "zh-CN" and not has_hanzi_char(v):
                continue
            if k == "ja" and not has_japanese_script(v):
                continue
            if k == "ko" and not has_hangul(v):
                continue
            clean_t[k] = v
        return clean_t

    def finalize_phrase(self, region: str, text: str, reading: str, gloss: str):
        r_out = (reading or "").strip()
        gl_out = (gloss or "").strip()
        if region == "tw":
            r_out = self.generate_strict_tw_phrase_reading(text, r_out)
            if not r_out:
                return None  # NEVER emit an unaligned `tw` phrase!
        elif region == "cn":
            r_out = clean_moedict_reading(r_out)
            if not r_out or has_hanzi_char(r_out):
                r_out = pypinyin_cn_phrase(text)
        elif region == "hk":
            if not r_out or has_hanzi_char(r_out):
                r_out = self.fallback_hk_jyutping(text)
        elif region == "jp":
            r_out = jp_reading_with_romaji(
                text, kana=r_out if r_out and all(is_kana(c) or c in "・ー" for c in r_out) else ""
            )
        elif region == "kr":
            if not r_out:
                r_out = romanize_korean(text)
        obj = {"text": text, "reading": r_out, "gloss": gl_out}
        t_obj = self.translate_phrase(region, text, gl_out)
        if t_obj:
            obj["t"] = t_obj
        return obj

    def sanitize_sentence_t(self, region: str, t_raw: dict) -> dict:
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
                v = self.to_tw_trad(v)
                if self.has_simplified_leak(v) or not has_hanzi_char(v):
                    continue
            elif k == "zh-HK":
                v = self.to_hk_trad(v)
                if self.has_simplified_leak(v) or not has_hanzi_char(v):
                    continue
            elif k == "zh-CN":
                v = self.to_cn_simp(v)
                if not has_hanzi_char(v):
                    continue
            elif k == "ja" and not has_japanese_script(v):
                continue
            elif k == "ko" and not has_hangul(v):
                continue
            out[k] = v
        return out

    def finalize_sentence(self, region: str, text: str, reading: str, gloss: str, t_raw: dict = None):
        r_out = (reading or "").strip()
        gl_out = (gloss or "").strip()
        if region == "tw":
            if not self.is_clean_modern_mandarin_sentence(text, "", gl_out, is_tw=True):
                return None
            r_out = self.generate_strict_tw_sentence_reading(text, r_out)
            if not r_out:
                return None  # NEVER emit an unaligned `tw` sentence!
        elif region == "cn":
            if not self.is_clean_modern_mandarin_sentence(text, "", gl_out, is_tw=False):
                return None
            r_out = clean_moedict_reading(r_out)
            if not r_out or has_hanzi_char(r_out) or NON_MANDARIN_ROMAN_RE.search(r_out):
                r_out = pypinyin_cn_sentence(text)
            elif re.search(r"[a-zA-Z][1-5]\b", r_out):
                r_out = numbered_pinyin_to_toned(r_out)
        elif region == "hk":
            if not r_out or has_hanzi_char(r_out):
                r_out = self.fallback_hk_jyutping("".join(c for c in text if is_hanzi(c)))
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
        t_clean = self.sanitize_sentence_t(region, t_raw or {})
        if t_clean:
            obj["t"] = t_clean
        return obj

    def build_region_entry(
        self,
        ch: str,
        r: str,
        zh_tw_def: str,
        zh_hk_def: str,
        zh_cn_def: str,
        ja_def: str,
        ko_def: str,
    ) -> dict:
        """Build a richly populated region object for (ch, r), using cross-script fallbacks when flagged."""
        raw_ps = list(self.phrases_by_rc[r].get(ch, []))

        # Cross-script Chinese fallback when a flagged Chinese region has < 3 phrases
        if r == "hk" and len(raw_ps) < 3:
            for sc, txt, _rd, gl in sorted(self.phrases_by_rc["tw"].get(ch, []), key=lambda x: x[0], reverse=True):
                hk_txt = self.to_hk_trad(txt, headword=ch)
                if ch in hk_txt and not self.has_simplified_leak(hk_txt, headword=ch):
                    jp_c = self.fallback_hk_jyutping(hk_txt)
                    if jp_c:
                        raw_ps.append((sc - 250.0, hk_txt, jp_c, gl))
        elif r == "cn" and len(raw_ps) < 3:
            for sc, txt, rd, gl in sorted(self.phrases_by_rc["tw"].get(ch, []), key=lambda x: x[0], reverse=True):
                cn_txt = CC_TW2SP.convert(txt)
                if ch in cn_txt:
                    raw_ps.append((sc - 250.0, cn_txt, rd.split("·")[0].strip(), gl))
        elif r == "tw" and len(raw_ps) < 3:
            for sc, txt, rd, gl in sorted(self.phrases_by_rc["cn"].get(ch, []), key=lambda x: x[0], reverse=True):
                tw_txt = self.to_tw_trad(txt, headword=ch)
                if ch in tw_txt and not self.has_simplified_leak(tw_txt, headword=ch):
                    raw_ps.append((sc - 250.0, tw_txt, rd, gl))

        raw_ps.sort(key=lambda x: x[0], reverse=True)
        chosen_ps = []
        seen_txt = set()
        for sc, txt, rd, gl in raw_ps:
            if txt in seen_txt:
                continue
            seen_txt.add(txt)
            fin_p = self.finalize_phrase(r, txt, rd, gl)
            if fin_p is None:
                continue
            chosen_ps.append(fin_p)
            if len(chosen_ps) >= 3:
                break

        raw_s = self.best_sent[r].get(ch)
        sent_out = self.finalize_sentence(r, raw_s[1], raw_s[2], raw_s[3], raw_s[4]) if raw_s else None

        # Cross-script Chinese sentence fallback for flagged regions
        if sent_out is None and r == "cn":
            tw_s = self.best_sent["tw"].get(ch)
            if tw_s:
                cn_txt = CC_TW2SP.convert(tw_s[1])
                if ch in cn_txt:
                    t_cn = dict(tw_s[4])
                    t_cn.pop("zh-CN", None)
                    if tw_s[1] != cn_txt and not self.has_simplified_leak(tw_s[1]):
                        t_cn["zh-TW"] = tw_s[1]
                    sent_out = self.finalize_sentence("cn", cn_txt, "", tw_s[3], t_cn)
        elif sent_out is None and r == "tw":
            cn_s = self.best_sent["cn"].get(ch)
            if cn_s:
                tw_txt = self.to_tw_trad(cn_s[1], headword=ch)
                if ch in tw_txt and self.is_clean_modern_mandarin_sentence(tw_txt, "", cn_s[3], is_tw=True):
                    t_tw = dict(cn_s[4])
                    t_tw.pop("zh-TW", None)
                    sent_out = self.finalize_sentence("tw", tw_txt, "", cn_s[3], t_tw)

        # Regional meaning: STRICTLY NATIVE-LANGUAGE OR READING-ONLY (NEVER raw English, NEVER Simplified in tw/hk!)
        reg_meaning = ""
        if r == "tw":
            m_pin, m_bopo = self.moe_tw_reading.get(ch, ("", ""))
            p = m_pin or self.unihan_mand.get(ch, "")
            if p and re.search(r"[a-zA-Z][1-5]$", p):
                p = numbered_pinyin_to_toned(p)
            zy = m_bopo or (toned_pinyin_to_zhuyin(p) if p else "")
            rd_str = f"{p} · {zy}" if (p and zy) else (p or zy)
            if rd_str and zh_tw_def:
                reg_meaning = f"({rd_str}) {zh_tw_def}"
            else:
                reg_meaning = zh_tw_def or rd_str or f"漢字「{ch}」"
        elif r == "cn":
            p = self.unihan_mand.get(ch, "")
            if p and zh_cn_def:
                reg_meaning = f"({p}) {zh_cn_def}"
            else:
                reg_meaning = zh_cn_def or p or f"汉字「{ch}」"
        elif r == "hk":
            c_rd = self.canto_single_def[ch][0] if ch in self.canto_single_def else self.unihan_canto.get(ch, "")
            if c_rd and zh_hk_def:
                reg_meaning = f"({c_rd}) {zh_hk_def}"
            else:
                reg_meaning = zh_hk_def or c_rd or f"漢字「{ch}」"
        elif r == "jp":
            kd_rd = self.kanjidic_info[ch][0] if ch in self.kanjidic_info else ""
            if not kd_rd:
                kd_rd = self.unihan_jp.get(ch, "") or "・".join(
                    x for x in (self.unihan_jp_kun.get(ch, ""), self.unihan_jp_on.get(ch, "")) if x
                )
            if kd_rd and ja_def:
                reg_meaning = f"({kd_rd}) {ja_def}"
            else:
                reg_meaning = ja_def or kd_rd or f"漢字「{ch}」"
        elif r == "kr":
            k_rd = self.unihan_kr.get(ch, "")
            if k_rd and ko_def:
                reg_meaning = f"({k_rd}) {ko_def}"
            else:
                reg_meaning = ko_def or k_rd or f"한자 '{ch}'"

        reg_obj = {"meaning": reg_meaning, "phrases": chosen_ps}
        if sent_out:
            reg_obj["sentence"] = sent_out
        return reg_obj

    def build_variant_links(self, ch: str) -> list:
        """Build clickable variant links (deduped, max 3)."""
        links = []
        seen_links = set()
        for tgt, rel in self.unihan_variants.get(ch, []):
            if tgt not in seen_links:
                seen_links.add(tgt)
                links.append({"char": tgt, "relation": rel})
                if len(links) >= 3:
                    break
        return links

    def resolve_native_defs(self, ch: str) -> tuple:
        """Compute native definitions (zh_tw, zh_hk, zh_cn, ja, ko) for both curated backfill & synthesized entries."""
        zh_tw_def = ""
        zh_cn_def = ""
        zh_hk_def = ""
        if ch in self.moe_tw_def:
            zh_tw_def = self.moe_tw_def[ch]
            zh_cn_def = CC_TW2SP.convert(zh_tw_def)
            zh_hk_def = self.zhwikt_hk_def.get(ch) or self.to_hk_trad(zh_tw_def, headword=ch)
        elif ch in self.zhwikt_tw_def:
            zh_tw_def = self.zhwikt_tw_def[ch]
            zh_cn_def = CC_T2S.convert(zh_tw_def)
            zh_hk_def = self.zhwikt_hk_def.get(ch) or self.to_hk_trad(zh_tw_def, headword=ch)
        elif ch in self.kangxi_tw_def:
            zh_tw_def = self.kangxi_tw_def[ch]
            zh_cn_def = CC_T2S.convert(zh_tw_def)
            zh_hk_def = self.zhwikt_hk_def.get(ch) or self.to_hk_trad(zh_tw_def, headword=ch)
        elif ch in self.zhwikt_hk_def:
            zh_hk_def = self.zhwikt_hk_def[ch]
            zh_tw_def = self.to_tw_trad(zh_hk_def, headword=ch, phrase_mode=False)
            zh_cn_def = CC_T2S.convert(zh_hk_def)

        ja_def = self.ja_native_def[ch][1] if ch in self.ja_native_def else ""
        ko_def = self.ko_native_def[ch][1] if ch in self.ko_native_def else ""
        return zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def
