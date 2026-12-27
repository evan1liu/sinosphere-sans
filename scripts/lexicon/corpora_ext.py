"""Extended corpus loaders (Steps 8-11/12): MoeDict, native Wiktionaries (zh/ja/ko), KangXi, and Tatoeba."""
import bz2
import collections
import gzip
import json
import lzma
import re
import subprocess
import time
from types import SimpleNamespace

from .text_utils import (
    CC_T2S, CC_TW2SP, CORP_DIR, DIALECT_CHARS_TW, NON_MANDARIN_ROMAN_RE,
    NON_MANDARIN_TAG_RE, PROPAGANDA_SLUR_RE,
    clean_cjk_gloss, clean_gloss, clean_kangxi, clean_moedict_reading,
    has_cjk_char, has_hangul, has_hanzi_char, has_japanese_script,
    is_clean_text, is_hangul_syllable, is_hanzi, is_kana, is_vulgar_sense,
    parse_tatoeba_jpn_transcription,
)
from .zhuyin import numbered_pinyin_to_toned


def load_extended_corpora(s: SimpleNamespace) -> SimpleNamespace:
    t0 = s.t0
    catalog_set = s.catalog_set
    phrases_by_rc = s.phrases_by_rc
    best_sent = s.best_sent
    to_tw_trad = s.to_tw_trad
    to_hk_trad = s.to_hk_trad
    to_cn_simp = s.to_cn_simp
    has_simplified_leak = s.has_simplified_leak
    ja_to_zh_tw = s.ja_to_zh_tw
    ko_to_zh_tw = s.ko_to_zh_tw
    hk_to_zh_tw = s.hk_to_zh_tw
    zh_to_ja = s.zh_to_ja
    zh_to_ko = s.zh_to_ko
    ko_to_ja = s.ko_to_ja
    ja_to_ko = s.ja_to_ko
    cedict_trad_to_en = s.cedict_trad_to_en
    cedict_simp_to_en = s.cedict_simp_to_en
    cedict_canto_map = s.cedict_canto_map
    moe_trad_words = s.moe_trad_words
    canto_only_words = s.canto_only_words
    hangul_to_hanjas = s.hangul_to_hanjas
    clean_trans_phrase = s.clean_trans_phrase
    is_clean_modern_mandarin_sentence = s.is_clean_modern_mandarin_sentence
    add_phrase = s.add_phrase
    offer_sentence = s.offer_sentence
    sentence_quality_score = s.sentence_quality_score

    # [8/12] Taiwan MOE Revised Dictionary & Cross-Strait Dictionary (MoeDict)
    #        Harvests: authentic Taiwan zh-TW definitions, official Zhuyin/Pinyin,
    #                  attested compounds, and modern example sentences ONLY (NO classical quotes!).
    # -----------------------------------------------------------------------
    print("[8/12] Parsing MoeDict (dict-revised.json.xz & dict-csld.json)...", flush=True)
    moe_tw_def = {}      # ch -> str (strict Taiwan Traditional Chinese)
    moe_tw_reading = {}  # ch -> (pinyin, bopomofo)
    moe_phrases_cnt = 0
    moe_sents_cnt = 0

    MOE_EX_QUOTE_RE = re.compile(r"「([^」]{2,34})」")

    def ingest_moedict_list(entries: list, is_revised: bool):
        nonlocal moe_phrases_cnt, moe_sents_cnt
        for item in entries:
            title = (item.get("title") or "").strip()
            if not title or "{[" in title:
                continue
            hets = item.get("heteronyms") or []
            if not hets:
                continue

            best_pin = ""
            best_bopo = ""
            good_defs = []
            fallback_defs = []
            for h in hets:
                p = clean_moedict_reading(h.get("pinyin") or "")
                b = clean_moedict_reading(h.get("bopomofo") or "")
                if not best_pin and p and not has_hanzi_char(p):
                    best_pin = p
                if not best_bopo and b and not has_hanzi_char(b):
                    best_bopo = b
                for df in h.get("definitions") or []:
                    dtxt = clean_cjk_gloss(df.get("def") or "", 96)
                    if not dtxt or not is_clean_text(title, dtxt):
                        continue
                    hw = title if len(title) == 1 else ""
                    dtxt_tw = to_tw_trad(dtxt, headword=hw, phrase_mode=False) if has_simplified_leak(dtxt, headword=hw) else dtxt
                    if has_simplified_leak(dtxt_tw, headword=hw):
                        continue
                    is_xref = bool(re.match(r"^(參見|見)[「【]|^[「【].+[」】]的(異體字|俗字|又音)", dtxt_tw))
                    if is_xref:
                        if len(fallback_defs) < 2 and dtxt_tw not in fallback_defs:
                            fallback_defs.append(dtxt_tw)
                    else:
                        if len(good_defs) < 2 and dtxt_tw not in good_defs:
                            good_defs.append(dtxt_tw)

                    # Harvest ONLY modern example sentences (NEVER classical `quote`!)
                    if len(title) == 1 and title in catalog_set:
                        for ex_raw in df.get("example") or ():
                            for seg in MOE_EX_QUOTE_RE.findall(str(ex_raw)):
                                seg = to_tw_trad(seg.strip(), headword=title, phrase_mode=False)
                                if title not in seg:
                                    continue
                                if (
                                    6 <= len(seg) <= 28
                                    and seg[-1] in ("。", "！", "？")
                                    and is_clean_modern_mandarin_sentence(seg, "", "", is_tw=True)
                                ):
                                    # Modern MOE sentence fallback (strictly below Tatoeba & Kaikki-EN; empty English gloss so no Chinese leaks into English UI!)
                                    sc = sentence_quality_score(seg, False, "", is_quote=False, source_bonus=-90.0, allow_empty_gloss=True)
                                    if sc > 0:
                                        moe_sents_cnt += 1
                                        offer_sentence("tw", title, sc, seg, "", "")
                                        cn_seg = CC_TW2SP.convert(seg)
                                        if title in cn_seg:
                                            offer_sentence("cn", title, sc - 10.0, cn_seg, "", "")
                                elif 2 <= len(seg) <= 4 and all(is_hanzi(c) for c in seg) and not has_simplified_leak(seg, headword=title):
                                    en_g = cedict_trad_to_en.get(seg, "")
                                    if en_g:
                                        add_phrase("tw", title, 310.0, seg, "", en_g)

            chosen_defs = good_defs or fallback_defs
            if not chosen_defs:
                continue
            combined_def = clean_cjk_gloss("；".join(d.rstrip("。；") for d in chosen_defs), 108)
            hw = title if len(title) == 1 else ""
            if has_simplified_leak(combined_def, headword=hw):
                combined_def = to_tw_trad(combined_def, headword=hw, phrase_mode=False)

            if len(title) == 1 and title in catalog_set:
                if title not in moe_tw_def and not has_simplified_leak(combined_def, headword=title):
                    moe_tw_def[title] = combined_def
                if title not in moe_tw_reading and (best_pin or best_bopo):
                    moe_tw_reading[title] = (best_pin, best_bopo)
                continue

            if 2 <= len(title) <= 6 and all(is_hanzi(c) for c in title) and is_clean_text(title, combined_def):
                tw_title = to_tw_trad(title, phrase_mode=False) if has_simplified_leak(title) else title
                if has_simplified_leak(tw_title):
                    continue
                if is_revised:
                    moe_trad_words.add(tw_title)
                if not good_defs:
                    continue
                en_g = cedict_trad_to_en.get(tw_title, "")
                # Only use English gloss in `gloss` (empty if no English gloss, never dump Chinese into English gloss!)
                moe_phrases_cnt += 1
                rd_tw = f"{best_pin} · {best_bopo}" if (best_pin and best_bopo) else (best_pin or best_bopo)
                sc = (330.0 if is_revised else 310.0) + (40.0 if len(tw_title) == 2 else 20.0 if len(tw_title) == 4 else 0.0) + (40.0 if en_g else -40.0)
                for ch in set(tw_title):
                    add_phrase("tw", ch, sc, tw_title, rd_tw, en_g)
                cn_title = CC_TW2SP.convert(tw_title)
                if len(cn_title) == len(tw_title):
                    cn_en_g = en_g or cedict_simp_to_en.get(cn_title, "")
                    for ch in set(cn_title):
                        add_phrase("cn", ch, sc - 15.0, cn_title, best_pin, cn_en_g)
                hk_title = to_hk_trad(tw_title)
                jp_canto = cedict_canto_map.get(tw_title) or cedict_canto_map.get(hk_title)
                if jp_canto and not has_simplified_leak(hk_title):
                    for ch in set(hk_title):
                        add_phrase("hk", ch, sc - 20.0, hk_title, jp_canto, en_g)

    with lzma.open(CORP_DIR / "dict-revised.json.xz", "rt", encoding="utf-8") as f:
        ingest_moedict_list(json.load(f), is_revised=True)
    with open(CORP_DIR / "dict-csld.json", "r", encoding="utf-8") as f:
        ingest_moedict_list(json.load(f), is_revised=False)
    # Remove any standard MOE words accidentally marked canto_only unless they contain dialect chars
    canto_only_words = {w for w in canto_only_words if (w not in moe_trad_words) or any(c in DIALECT_CHARS_TW for c in w)}
    print(
        f"  MoeDict: single_defs={len(moe_tw_def):,}, readings={len(moe_tw_reading):,}, "
        f"moe_words={len(moe_trad_words):,}, phrases={moe_phrases_cnt:,}, ex_sents={moe_sents_cnt:,} ({time.time()-t0:.1f}s)",
        flush=True,
    )

    # -----------------------------------------------------------------------
    # [9/12] Native Wiktionaries (zh, ja, ko):
    #        1) Native single-char definitions
    #        2) Cross-language bilingual phrase dictionaries (ja->zh, ko->zh, yue->zh, zh->ja, zh->ko, ko->ja, ja->ko)!
    #        3) Rare compounds & Korean Hanja mappings
    # -----------------------------------------------------------------------
    print("[9/12] Streaming native Wiktionaries (zh, ja, ko) for defs & bilingual phrase translations...", flush=True)
    zhwikt_tw_def = {}
    zhwikt_hk_def = {}
    ja_native_def = {}
    ko_native_def = {}

    STUB_ZH_RE = re.compile(r"^.\s*[（(][^）)]*(?:部\+\d+畫|畫，共\d+畫|部件組合)|^(?:漢字|Unicode|待分類)")
    STUB_JA_RE = re.compile(r"^(?:漢字|部首|画数|Unicode|JIS)")

    zhw_phrases = 0
    with gzip.open(CORP_DIR / "zhwiktionary.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            if (
                '"lang_code": "zh"' not in line
                and '"lang_code": "mul"' not in line
                and '"lang_code": "ja"' not in line
                and '"lang_code": "ko"' not in line
                and '"lang_code": "yue"' not in line
            ):
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            lc = d.get("lang_code")
            if lc not in ("zh", "mul", "ja", "ko", "yue"):
                continue
            word = (d.get("word") or "").strip()
            senses = d.get("senses") or []
            if not word or not senses:
                continue

            # (A) ja -> zh-TW dictionary from zhwiktionary
            if lc == "ja":
                if 2 <= len(word) <= 7 and all(is_hanzi(c) or is_kana(c) for c in word) and word not in ja_to_zh_tw:
                    for s in senses:
                        if is_vulgar_sense(s, d):
                            continue
                        for g in s.get("glosses") or []:
                            tr = clean_trans_phrase(g, "zh-TW", max_len=14)
                            if tr:
                                ja_to_zh_tw[word] = tr
                                break
                        if word in ja_to_zh_tw:
                            break
                continue

            # (B) ko -> zh-TW dictionary (Hangul + Hanja) from zhwiktionary
            if lc == "ko":
                if 2 <= len(word) <= 6 and (all(is_hangul_syllable(c) for c in word) or all(is_hanzi(c) for c in word)):
                    if word not in ko_to_zh_tw:
                        for s in senses:
                            if is_vulgar_sense(s, d):
                                continue
                            for g in s.get("glosses") or []:
                                # Also harvest Hangul <-> Hanja pair from `영어 (yeong'eo)的漢字`!
                                if all(is_hanzi(c) for c in word):
                                    m_hg = re.match(r"^([\uAC00-\uD7A3]{2,6})\s*[（(]", g.strip())
                                    if m_hg and len(m_hg.group(1)) == len(word):
                                        hangul_to_hanjas[m_hg.group(1)].add(word)
                                tr = clean_trans_phrase(g, "zh-TW", max_len=14)
                                if tr:
                                    ko_to_zh_tw[word] = tr
                                    break
                            if word in ko_to_zh_tw:
                                break
                continue

            # (C) yue -> zh-TW dictionary from zhwiktionary
            if lc == "yue":
                if 2 <= len(word) <= 6 and all(is_hanzi(c) for c in word):
                    hk_w = to_hk_trad(word)
                    if hk_w not in hk_to_zh_tw:
                        for s in senses:
                            if is_vulgar_sense(s, d):
                                continue
                            for g in s.get("glosses") or []:
                                tr = clean_trans_phrase(g, "zh-TW", max_len=14)
                                if tr:
                                    hk_to_zh_tw[hk_w] = tr
                                    canto_only_words.add(hk_w)
                                    break
                            if hk_w in hk_to_zh_tw:
                                break
                continue

            # (D) zh / mul single-character native definitions
            if len(word) == 1 and word in catalog_set:
                c_defs = []
                hk_defs = []
                for s in senses:
                    if is_vulgar_sense(s, d):
                        continue
                    stags = set(s.get("tags") or []) | set(s.get("raw_tags") or [])
                    if "no-gloss" in stags:
                        continue
                    is_hk = bool(stags & {"Cantonese", "Hong-Kong", "粵語", "粤语", "香港"})
                    for g in s.get("glosses") or []:
                        cg = clean_cjk_gloss(g, 96)
                        if not cg or not has_cjk_char(cg) or STUB_ZH_RE.search(cg):
                            continue
                        if not is_clean_text(word, cg):
                            continue
                        if is_hk and len(hk_defs) < 2 and cg not in hk_defs:
                            hk_defs.append(cg)
                        elif not is_hk and len(c_defs) < 2 and cg not in c_defs:
                            c_defs.append(cg)
                if c_defs and (word not in zhwikt_tw_def or lc == "zh"):
                    cand_tw = to_tw_trad(clean_cjk_gloss("；".join(x.rstrip("。；") for x in c_defs), 104), headword=word, phrase_mode=False)
                    if cand_tw and not has_simplified_leak(cand_tw, headword=word):
                        zhwikt_tw_def[word] = cand_tw
                if hk_defs and word not in zhwikt_hk_def:
                    cand_hk = to_hk_trad(clean_cjk_gloss("；".join(x.rstrip("。；") for x in hk_defs), 104), headword=word)
                    if cand_hk and not has_simplified_leak(cand_hk, headword=word):
                        zhwikt_hk_def[word] = cand_hk
                continue

            # (E) zh multi-char: harvest translations (`zh->ja`, `zh->ko`), Cantonese (`hk->zh-TW`), & rare phrases
            if lc == "zh" and 2 <= len(word) <= 6 and all(is_hanzi(c) for c in word):
                tw_w = to_tw_trad(word, phrase_mode=False)
                # Harvest translations block (`zh -> ja`, `zh -> ko`)
                trs = d.get("translations") or []
                if trs and not has_simplified_leak(tw_w):
                    for tr_obj in trs:
                        tlc = tr_obj.get("lang_code")
                        twrd = (tr_obj.get("word") or "").strip()
                        if not twrd:
                            continue
                        if tlc == "ja" and tw_w not in zh_to_ja:
                            cj = clean_trans_phrase(twrd, "ja", max_len=14)
                            if cj:
                                zh_to_ja[tw_w] = cj
                                if cj not in ja_to_zh_tw and len(tw_w) <= 5:
                                    ja_to_zh_tw[cj] = tw_w
                        elif tlc == "ko" and tw_w not in zh_to_ko:
                            ck = clean_trans_phrase(twrd, "ko", max_len=14)
                            if ck:
                                zh_to_ko[tw_w] = ck
                                if ck not in ko_to_zh_tw and len(tw_w) <= 5:
                                    ko_to_zh_tw[ck] = tw_w

                first_g = ""
                is_hk_word = False
                is_dialect_word = False
                for s in senses:
                    if is_vulgar_sense(s, d):
                        continue
                    stags = set(s.get("tags") or []) | set(s.get("raw_tags") or [])
                    if "no-gloss" in stags:
                        continue
                    if stags & {"Cantonese", "Hong-Kong", "粵語", "粤语", "香港"}:
                        is_hk_word = True
                    elif any(NON_MANDARIN_TAG_RE.search(str(t)) for t in stags):
                        is_dialect_word = True
                    for g in s.get("glosses") or []:
                        cg = clean_cjk_gloss(g, 72)
                        if cg and has_cjk_char(cg) and not STUB_ZH_RE.search(cg) and is_clean_text(word, cg):
                            first_g = cg
                            break
                    if first_g:
                        break

                if is_hk_word and first_g:
                    hk_w = to_hk_trad(word)
                    if not has_simplified_leak(hk_w) and hk_w not in hk_to_zh_tw:
                        tr_tw = clean_trans_phrase(first_g, "zh-TW", max_len=14)
                        if tr_tw:
                            hk_to_zh_tw[hk_w] = tr_tw
                            if hk_w != tr_tw:
                                canto_only_words.add(hk_w)

                if first_g and any(c in catalog_set for c in word):
                    zhw_phrases += 1
                    cn_w = CC_T2S.convert(word)
                    en_g = cedict_trad_to_en.get(tw_w, "") or cedict_simp_to_en.get(cn_w, "")
                    sc = 280.0 + (30.0 if len(word) == 2 else 0.0) + (30.0 if en_g else -30.0)
                    if word == tw_w and not has_simplified_leak(tw_w) and not is_dialect_word and not is_hk_word:
                        for ch in set(tw_w):
                            add_phrase("tw", ch, sc, tw_w, "", en_g)
                    if word == cn_w and not is_dialect_word:
                        for ch in set(cn_w):
                            add_phrase("cn", ch, sc, cn_w, "", en_g)
                    if is_hk_word:
                        hk_w = to_hk_trad(word)
                        if not has_simplified_leak(hk_w):
                            for ch in set(hk_w):
                                add_phrase("hk", ch, sc + 40.0, hk_w, "", en_g)

    unambig_hanja = {h: next(iter(s)) for h, s in hangul_to_hanjas.items() if len(s) == 1 and len(h) >= 2}
    print(
        f"  zhwiktionary: tw_defs={len(zhwikt_tw_def):,}, hk_defs={len(zhwikt_hk_def):,}, "
        f"ja->zh={len(ja_to_zh_tw):,}, ko->zh={len(ko_to_zh_tw):,}, hk->zh={len(hk_to_zh_tw):,}, "
        f"zh->ja={len(zh_to_ja):,}, zh->ko={len(zh_to_ko):,}, unambig_hanja={len(unambig_hanja):,} ({time.time()-t0:.1f}s)",
        flush=True,
    )

    JA_LC_PRIO = {"ja": 4, "mul": 3, "zh": 2, "ko": 1}
    with gzip.open(CORP_DIR / "jawiktionary.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            if '"senses"' not in line:
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            lc = d.get("lang_code") or ""
            if lc not in JA_LC_PRIO or not word:
                continue
            # Harvest zh->ja and ko->ja multi-char phrase translations
            if 2 <= len(word) <= 6 and lc in ("zh", "ko"):
                target_map = zh_to_ja if lc == "zh" else ko_to_ja
                key_w = to_tw_trad(word, phrase_mode=False) if lc == "zh" else word
                if key_w not in target_map:
                    for s in d.get("senses") or []:
                        if is_vulgar_sense(s, d):
                            continue
                        for g in s.get("glosses") or []:
                            cj = clean_trans_phrase(g, "ja", max_len=14)
                            if cj:
                                target_map[key_w] = cj
                                break
                        if key_w in target_map:
                            break
                continue
            if len(word) != 1 or word not in catalog_set:
                continue
            if lc == "ko" and not is_hangul_syllable(word):
                continue
            prio = JA_LC_PRIO[lc]
            if d.get("pos") in ("character", "noun", "verb", "adj", "unknown"):
                prio += 0.5
            prev = ja_native_def.get(word)
            if prev and prev[0] > prio:
                continue
            glosses = []
            for s in d.get("senses") or []:
                if is_vulgar_sense(s, d):
                    continue
                if "no-gloss" in set(s.get("tags") or []):
                    continue
                for g in s.get("glosses") or []:
                    cg = clean_cjk_gloss(g, 92)
                    if cg and has_japanese_script(cg) and not STUB_JA_RE.search(cg) and is_clean_text(word, cg):
                        if cg not in glosses:
                            glosses.append(cg)
                        break
                if len(glosses) >= 2:
                    break
            if glosses:
                ja_native_def[word] = (prio, clean_cjk_gloss(" ".join(glosses), 100))

    KO_LC_PRIO = {"ko": 5, "unknown": 4, "mul": 3, "zh": 2, "ja": 1}
    with gzip.open(CORP_DIR / "kowiktionary.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            if '"senses"' not in line:
                continue
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            lc = d.get("lang_code") or ""
            if lc not in KO_LC_PRIO or not word:
                continue
            # Harvest zh->ko and ja->ko multi-char phrase translations
            if 2 <= len(word) <= 6 and lc in ("zh", "ja"):
                target_map = zh_to_ko if lc == "zh" else ja_to_ko
                key_w = to_tw_trad(word, phrase_mode=False) if lc == "zh" else word
                if key_w not in target_map:
                    for s in d.get("senses") or []:
                        if is_vulgar_sense(s, d):
                            continue
                        for g in s.get("glosses") or []:
                            ck = clean_trans_phrase(g, "ko", max_len=14)
                            if ck:
                                target_map[key_w] = ck
                                break
                        if key_w in target_map:
                            break
                continue
            if len(word) != 1 or word not in catalog_set:
                continue
            prio = KO_LC_PRIO[lc]
            prev = ko_native_def.get(word)
            if prev and prev[0] > prio:
                continue
            glosses = []
            for s in d.get("senses") or []:
                if is_vulgar_sense(s, d):
                    continue
                if "no-gloss" in set(s.get("tags") or []):
                    continue
                for g in s.get("glosses") or []:
                    cg = clean_cjk_gloss(g, 92)
                    if cg and has_hangul(cg) and is_clean_text(word, cg):
                        if cg not in glosses:
                            glosses.append(cg)
                        break
                if len(glosses) >= 2:
                    break
            if glosses:
                ko_native_def[word] = (prio, clean_cjk_gloss(" ".join(glosses), 100))

    print(
        f"  jawiktionary={len(ja_native_def):,} (zh->ja={len(zh_to_ja):,}, ko->ja={len(ko_to_ja):,}), "
        f"kowiktionary={len(ko_native_def):,} (zh->ko={len(zh_to_ko):,}, ja->ko={len(ja_to_ko):,}) ({time.time()-t0:.1f}s)",
        flush=True,
    )

    # -----------------------------------------------------------------------
    # [10/12] KangXi Dictionary (normalized strictly to Taiwan Traditional!)
    # -----------------------------------------------------------------------
    print("[10/12] Parsing KangXi Dictionary (kangxizidian.txt)...", flush=True)
    kangxi_tw_def = {}
    with open(CORP_DIR / "kangxizidian.txt", "r", encoding="utf-8") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 2:
                continue
            ch = parts[0].strip()
            if len(ch) != 1 or ch not in catalog_set or ch in kangxi_tw_def:
                continue
            cleaned = clean_kangxi(parts[-1], 92)
            if cleaned and has_cjk_char(cleaned):
                tw_kx = to_tw_trad(cleaned, headword=ch, phrase_mode=False)
                if not has_simplified_leak(tw_kx, headword=ch):
                    kangxi_tw_def[ch] = tw_kx
    print(f"  KangXi loaded: {len(kangxi_tw_def):,} chars ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [11/12] Parse Tatoeba (cmn, yue, jpn, kor + eng + 1-hop & 2-hop cross-lang links!)
    # -----------------------------------------------------------------------
    print("[11/12] Parsing Tatoeba sentences, script-filtered transcriptions & cross-lang links...", flush=True)
    tat_sents = {}
    for lang in ("cmn", "yue", "jpn", "kor"):
        cnt = 0
        with bz2.open(CORP_DIR / f"{lang}_sentences.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 3:
                    continue
                txt = parts[2].strip()
                if 4 <= len(txt) <= 36:
                    tat_sents[int(parts[0])] = (lang, txt)
                    cnt += 1
        print(f"  Tatoeba {lang}: {cnt:,} candidate sentences", flush=True)

    # CRITICAL FIX: filter cmn_transcriptions strictly by script column (parts[2])!
    # Latn -> Pinyin reading; Hant -> authentic Traditional Chinese text!
    tat_trans = {}
    tat_hant = {}
    with bz2.open(CORP_DIR / "cmn_transcriptions.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 5:
                continue
            sid = int(parts[0])
            if sid not in tat_sents:
                continue
            sc = parts[2].strip()
            tr = parts[4].strip()
            if not tr:
                continue
            if sc == "Latn" and sid not in tat_trans and not has_hanzi_char(tr):
                tat_trans[sid] = tr
            elif sc == "Hant" and sid not in tat_hant and has_hanzi_char(tr):
                tat_hant[sid] = tr

    for lang, expected_sc in (("yue", "Latn"), ("jpn", "Hrkt")):
        with bz2.open(CORP_DIR / f"{lang}_transcriptions.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
            for line in f:
                parts = line.rstrip("\n").split("\t")
                if len(parts) < 5:
                    continue
                sid = int(parts[0])
                if sid in tat_sents and sid not in tat_trans and parts[2].strip() == expected_sc:
                    tr = parts[4].strip()
                    if tr:
                        tat_trans[sid] = tr
    print(f"  Tatoeba transcriptions: reading={len(tat_trans):,}, cmn_hant={len(tat_hant):,}", flush=True)

    eng_sents = {}
    with bz2.open(CORP_DIR / "eng_sentences.tsv.bz2", "rt", encoding="utf-8", errors="ignore") as f:
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 3:
                continue
            txt = parts[2].strip()
            if 3 <= len(txt) <= 150:
                eng_sents[int(parts[0])] = txt

    # Build 1-hop direct graph + 2-hop via eng!
    tat_direct = collections.defaultdict(lambda: collections.defaultdict(list))
    eng_to_lang = collections.defaultdict(lambda: collections.defaultdict(list))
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
            b = int(line[tab + 1 :])
        except ValueError:
            continue
        ta = tat_sents.get(a)
        if ta is not None:
            la = ta[0]
            if b in eng_sents:
                if len(tat_direct[a]["eng"]) < 2:
                    tat_direct[a]["eng"].append(b)
            else:
                tb = tat_sents.get(b)
                if tb is not None and tb[0] != la:
                    if len(tat_direct[a][tb[0]]) < 3:
                        tat_direct[a][tb[0]].append(b)
        elif a in eng_sents:
            tb = tat_sents.get(b)
            if tb is not None:
                if len(eng_to_lang[a][tb[0]]) < 3:
                    eng_to_lang[a][tb[0]].append(b)
    proc.wait()
    print(f"  Tatoeba link graph built: {len(tat_direct):,} linked source sentences ({time.time()-t0:.1f}s)", flush=True)

    # Pre-cache clean TW conversion for linked cmn sentences ONCE so pick_linked_sentence is O(1)!
    cmn_tw_clean_cache = {}
    def get_clean_cmn_tw(cmn_sid: int) -> str:
        res = cmn_tw_clean_cache.get(cmn_sid)
        if res is not None:
            return res
        tb = tat_sents.get(cmn_sid)
        if not tb:
            cmn_tw_clean_cache[cmn_sid] = ""
            return ""
        raw_c = tat_hant.get(cmn_sid, tb[1])
        if not is_clean_text(raw_c) or PROPAGANDA_SLUR_RE.search(raw_c):
            cmn_tw_clean_cache[cmn_sid] = ""
            return ""
        tw_c = to_tw_trad(raw_c)
        if not is_clean_modern_mandarin_sentence(tw_c, "", "", is_tw=True):
            cmn_tw_clean_cache[cmn_sid] = ""
            return ""
        cmn_tw_clean_cache[cmn_sid] = tw_c
        return tw_c

    def pick_linked_sentence(sid: int, target_lang: str, require_clean_tw: bool = False):
        """Return (text, hop_count) for best linked sentence in target_lang (1-hop preferred over 2-hop via eng)."""
        d = tat_direct.get(sid)
        if not d:
            return None, 0
        # 1-hop direct
        best = None
        for b in d.get(target_lang) or ():
            if target_lang == "cmn" and require_clean_tw:
                cand = get_clean_cmn_tw(b)
                if not cand:
                    continue
            else:
                tb = tat_sents.get(b)
                if not tb:
                    continue
                cand = tb[1]
                if not is_clean_text(cand) or PROPAGANDA_SLUR_RE.search(cand):
                    continue
            if best is None or len(cand) < len(best):
                best = cand
        if best:
            return best, 1
        # 2-hop via shared English sentence
        for eid in d.get("eng") or ():
            for b in eng_to_lang.get(eid, {}).get(target_lang) or ():
                if target_lang == "cmn" and require_clean_tw:
                    cand = get_clean_cmn_tw(b)
                    if not cand:
                        continue
                else:
                    tb = tat_sents.get(b)
                    if not tb:
                        continue
                    cand = tb[1]
                    if not is_clean_text(cand) or PROPAGANDA_SLUR_RE.search(cand):
                        continue
                if best is None or len(cand) < len(best):
                    best = cand
        if best:
            return best, 2
        return None, 0

    for sid, (lang, txt) in tat_sents.items():
        d = tat_direct.get(sid)
        if not d or not d.get("eng"):
            continue
        eng = eng_sents.get(d["eng"][0], "")
        if not eng:
            continue
        tr = tat_trans.get(sid, "")

        # Collect linked cross-language translations & compute boost
        t_links = {}
        cmn_hop = 0
        if lang != "cmn":
            cmn_tw, cmn_hop = pick_linked_sentence(sid, "cmn", require_clean_tw=True)
            if cmn_tw:
                t_links["zh-TW"] = cmn_tw
                t_links["zh-CN"] = to_cn_simp(cmn_tw)
        if lang != "yue":
            yue_txt, _ = pick_linked_sentence(sid, "yue")
            if yue_txt:
                hk_t = to_hk_trad(yue_txt)
                if not has_simplified_leak(hk_t) and has_hanzi_char(hk_t):
                    t_links["zh-HK"] = hk_t
        if "zh-HK" not in t_links and "zh-TW" in t_links and lang != "yue":
            t_links["zh-HK"] = to_hk_trad(t_links["zh-TW"])
        if lang != "jpn":
            jp_txt, _ = pick_linked_sentence(sid, "jpn")
            if jp_txt and has_japanese_script(jp_txt):
                t_links["ja"] = jp_txt
        if lang != "kor":
            ko_txt, _ = pick_linked_sentence(sid, "kor")
            if ko_txt and has_hangul(ko_txt):
                t_links["ko"] = ko_txt

        # Strong boost for human cross-language translations!
        trans_bonus = 0.0
        if lang in ("jpn", "yue", "kor"):
            if cmn_hop == 1:
                trans_bonus += 240.0
            elif cmn_hop == 2:
                trans_bonus += 150.0
            if "ja" in t_links or "ko" in t_links:
                trans_bonus += 25.0
        elif lang == "cmn":
            if "ja" in t_links:
                trans_bonus += 90.0
            if "ko" in t_links:
                trans_bonus += 60.0
            if "zh-HK" in t_links:
                trans_bonus += 40.0

        sc = sentence_quality_score(txt, bool(tr), eng, is_quote=False, source_bonus=110.0 + trans_bonus)
        if sc <= 0:
            continue

        if lang == "cmn":
            reading = numbered_pinyin_to_toned(tr) if tr else ""
            raw_hant = tat_hant.get(sid, txt)
            tw_txt = to_tw_trad(raw_hant)
            cn_txt = to_cn_simp(tw_txt) if sid in tat_hant else CC_T2S.convert(txt)
            # For tw sentence, include ja/ko/zh-HK/zh-CN (omit zh-TW)
            tw_t = {k: v for k, v in t_links.items() if k != "zh-TW"}
            if cn_txt != tw_txt:
                tw_t.setdefault("zh-CN", cn_txt)
            if is_clean_modern_mandarin_sentence(tw_txt, "", eng, is_tw=True):
                for ch in set(tw_txt):
                    if is_hanzi(ch):
                        offer_sentence("tw", ch, sc, tw_txt, reading, eng, tw_t)
            # For cn sentence, include zh-TW/ja/ko/zh-HK (omit zh-CN)
            cn_t = {k: v for k, v in t_links.items() if k != "zh-CN"}
            if not has_simplified_leak(tw_txt) and tw_txt != cn_txt:
                cn_t["zh-TW"] = tw_txt
            if is_clean_modern_mandarin_sentence(cn_txt, "", eng, is_tw=False):
                for ch in set(cn_txt):
                    if is_hanzi(ch):
                        offer_sentence("cn", ch, sc, cn_txt, reading, eng, cn_t)
        elif lang == "yue":
            hk_txt = to_hk_trad(txt)
            if has_simplified_leak(hk_txt):
                continue
            jyut = tr.translate(str.maketrans("¹²³⁴⁵⁶", "123456")) if tr else ""
            hk_t = {k: v for k, v in t_links.items() if k != "zh-HK"}
            for ch in set(hk_txt):
                if is_hanzi(ch):
                    offer_sentence("hk", ch, sc + 20.0, hk_txt, jyut, eng, hk_t)
        elif lang == "jpn":
            hira = parse_tatoeba_jpn_transcription(tr) if tr else ""
            jp_t = {k: v for k, v in t_links.items() if k != "ja"}
            for ch in set(txt):
                if is_hanzi(ch) or is_kana(ch):
                    offer_sentence("jp", ch, sc, txt, hira, eng, jp_t)
        elif lang == "kor":
            kr_t = {k: v for k, v in t_links.items() if k != "ko"}
            for ch in set(txt):
                if is_hangul_syllable(ch) or is_hanzi(ch):
                    offer_sentence("kr", ch, sc, txt, "", eng, kr_t)
            for tok in re.findall(r"[\uAC00-\uD7A3]{2,5}", txt):
                hj = unambig_hanja.get(tok)
                if hj:
                    annotated = txt.replace(tok, f"{tok}({hj})", 1)
                    for hch in set(hj):
                        offer_sentence("kr", hch, sc - 35.0, annotated, "", eng, kr_t)

    del tat_sents, tat_trans, tat_hant, eng_sents, tat_direct, eng_to_lang

    # -----------------------------------------------------------------------

    s.canto_only_words = canto_only_words
    s.moe_tw_def = moe_tw_def
    s.moe_tw_reading = moe_tw_reading
    s.zhwikt_tw_def = zhwikt_tw_def
    s.zhwikt_hk_def = zhwikt_hk_def
    s.ja_native_def = ja_native_def
    s.ko_native_def = ko_native_def
    s.unambig_hanja = unambig_hanja
    s.kangxi_tw_def = kangxi_tw_def
    return s
