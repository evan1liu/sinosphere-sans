"""Dictionary & Kaikki-EN corpus loaders (Steps 3-7/12): CC-CEDICT/CC-Canto, KANJIDIC2/JMdict, Kengdic, Everyday, Kaikki-EN."""
import collections
import gzip
import json
import re
import time
import xml.etree.ElementTree as ET
from types import SimpleNamespace

from .text_utils import (
    CORP_DIR, NON_MANDARIN_TAG_RE, WIKT_META_GLOSS_RE,
    clean_gloss, english_content_tokens, has_hangul, has_hanzi_char,
    has_japanese_script, is_clean_text, is_hangul_syllable, is_hanzi,
    is_kana, is_vulgar_sense, normalize_en_key,
)
from .zhuyin import numbered_pinyin_to_toned, numbered_pinyin_to_zhuyin


def load_dict_corpora(s: SimpleNamespace) -> SimpleNamespace:
    t0 = s.t0
    catalog_set = s.catalog_set
    everyday_phrases = s.everyday_phrases
    to_tw_trad = s.to_tw_trad
    to_hk_trad = s.to_hk_trad
    has_simplified_leak = s.has_simplified_leak
    cedict_trad_to_en = s.cedict_trad_to_en
    cedict_simp_to_en = s.cedict_simp_to_en
    en_to_zh_tw = s.en_to_zh_tw
    canto_only_words = s.canto_only_words
    is_clean_modern_mandarin_sentence = s.is_clean_modern_mandarin_sentence
    add_phrase = s.add_phrase
    offer_sentence = s.offer_sentence
    sentence_quality_score = s.sentence_quality_score

    # -----------------------------------------------------------------------
    # [3/12] CC-CEDICT + CC-Canto + CC-CEDICT Cantonese readings
    # -----------------------------------------------------------------------
    print("[3/12] Parsing CC-CEDICT & CC-Canto...", flush=True)
    ev_freq = {r: {} for r in ("tw", "hk", "cn", "jp", "kr")}
    for r, arr in everyday_phrases.items():
        if r not in ev_freq:
            continue
        for item in arr:
            if not item or len(item) < 2:
                continue
            ev_freq[r][item[0]] = (float(item[1]), item[2] if len(item) > 2 else "")

    cedict_canto_map = {}
    with open(CORP_DIR / "cccedict-canto/cccedict-canto-readings-150923.txt", "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            m = re.match(r"^(\S+)\s+(\S+)\s+\[([^\]]+)\]\s+\{([^}]+)\}", line)
            if m:
                cedict_canto_map[m.group(1)] = m.group(4).strip()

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
            good_parts = [g for g in gloss_parts if not re.match(r"^(CL:|variant of |old variant of |see |erhua variant of )", g, re.I)]
            gloss = clean_gloss("; ".join((good_parts or gloss_parts)[:2]), 90)
            if not gloss:
                continue
            cedict_count += 1

            t_len = len(trad)
            if t_len == 1:
                if trad not in cedict_single_def and good_parts:
                    cedict_single_def[trad] = gloss
                if simp not in cedict_single_def and good_parts:
                    cedict_single_def[simp] = gloss
                continue

            if t_len > 6 or not is_clean_text(trad + simp, gloss):
                continue
            if not all(is_hanzi(c) for c in trad):
                continue

            tw_trad = to_tw_trad(trad)
            if tw_trad not in cedict_trad_to_en:
                cedict_trad_to_en[tw_trad] = gloss
            if simp not in cedict_simp_to_en:
                cedict_simp_to_en[simp] = gloss

            base_score = 500.0 + (220.0 if t_len == 2 else 120.0 if t_len == 3 else 80.0 if t_len == 4 else -60.0)
            is_proper = pin_num[0].isupper() or bool(re.match(r"^(surname |abbr\.|old variant|variant of |archaic |literary |dialect )", gloss, re.I))
            if is_proper:
                base_score -= 320.0
            if not good_parts:
                base_score -= 280.0

            # Populate strict English -> zh-TW reverse lookup for clean non-proper compounds
            if not is_proper and good_parts and 2 <= len(tw_trad) <= 4 and not has_simplified_leak(tw_trad):
                rev_sc = (ev_freq["tw"][tw_trad][0] if tw_trad in ev_freq["tw"] else 0.0) + (100.0 if len(tw_trad) == 2 else 40.0)
                for gp in good_parts[:3]:
                    if "(dialect)" in gp.lower() or "variant of" in gp.lower() or "(coll.)" in gp.lower() and len(gp) > 35:
                        continue
                    ek = normalize_en_key(gp)
                    if ek and 2 <= len(ek) <= 28 and len(ek.split()) <= 4:
                        prev_rev = en_to_zh_tw.get(ek)
                        if prev_rev is None or rev_sc > prev_rev[0]:
                            en_to_zh_tw[ek] = (rev_sc, tw_trad)

            toned = numbered_pinyin_to_toned(pin_num)
            zhuyin = numbered_pinyin_to_zhuyin(pin_num)
            tw_reading = f"{toned} · {zhuyin}" if zhuyin else toned

            tw_boost = 600.0 + min(ev_freq["tw"][tw_trad][0], 500.0) if tw_trad in ev_freq["tw"] else 0.0
            cn_boost = 600.0 + min(ev_freq["cn"][simp][0], 500.0) if simp in ev_freq["cn"] else 0.0

            if not has_simplified_leak(tw_trad):
                for ch in set(tw_trad):
                    add_phrase("tw", ch, base_score + tw_boost, tw_trad, tw_reading, gloss)
            for ch in set(simp):
                add_phrase("cn", ch, base_score + cn_boost, simp, toned, gloss)

            hk_trad = to_hk_trad(trad)
            jp_canto = cedict_canto_map.get(trad) or cedict_canto_map.get(hk_trad)
            if jp_canto and not has_simplified_leak(hk_trad):
                hk_boost = 600.0 + min(ev_freq["hk"][hk_trad][0], 500.0) if hk_trad in ev_freq["hk"] else 0.0
                for ch in set(hk_trad):
                    add_phrase("hk", ch, base_score - 40.0 + hk_boost, hk_trad, jp_canto, gloss)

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
            if not gloss:
                continue
            cccanto_count += 1
            hk_trad = to_hk_trad(trad)
            if len(hk_trad) == 1:
                if hk_trad not in canto_single_def:
                    canto_single_def[hk_trad] = (jyut.strip(), gloss)
                continue
            if len(hk_trad) > 6 or not all(is_hanzi(c) for c in hk_trad) or not is_clean_text(hk_trad, gloss):
                continue
            if has_simplified_leak(hk_trad):
                continue
            canto_only_words.add(hk_trad)
            score = 680.0 + (200.0 if len(hk_trad) == 2 else 100.0 if len(hk_trad) == 3 else 40.0)
            if hk_trad in ev_freq["hk"]:
                score += 600.0 + min(ev_freq["hk"][hk_trad][0], 500.0)
            if re.match(r"^(surname |abbr\.|variant of )", gloss, re.I):
                score -= 300.0
            for ch in set(hk_trad):
                add_phrase("hk", ch, score, hk_trad, jyut.strip(), gloss)
    print(f"  CEDICT={cedict_count:,}, CC-Canto={cccanto_count:,}, en_to_zh_tw={len(en_to_zh_tw):,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [4/12] KANJIDIC2 & JMdict_e (Japanese — index ALL kebs incl. Kyujitai!)
    # -----------------------------------------------------------------------
    print("[4/12] Parsing KANJIDIC2 & JMdict_e (all keb forms)...", flush=True)
    kanjidic_info = {}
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
                kebs, rebs = [], []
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
                                pri_score = max(pri_score, max(50.0, 480.0 - int(pt[2:]) * 8.0))
                            except ValueError:
                                pass
                for re_el in elem.findall("r_ele"):
                    r = re_el.findtext("reb")
                    if r:
                        rebs.append(r)
                    for rp in re_el.findall("re_pri"):
                        if (rp.text or "") in ("news1", "ichi1", "spec1", "gai1"):
                            pri_score = max(pri_score, 420.0)
                glosses = []
                is_archaic = False
                is_vulg = False
                for sense in elem.findall("sense"):
                    for misc in sense.findall("misc"):
                        if misc.text in ("vulg", "X", "derog"):
                            is_vulg = True
                        elif misc.text in ("arch", "obs", "sl"):
                            is_archaic = True
                    for g in sense.findall("gloss"):
                        if g.text and len(glosses) < 2:
                            glosses.append(g.text.strip())
                    if glosses:
                        break
                if rebs and glosses and not is_vulg:
                    gloss = clean_gloss("; ".join(glosses), 90)
                    kana = rebs[0]
                    forms_to_index = kebs[:4] if kebs else [rebs[0]]
                    for f_idx, word in enumerate(forms_to_index):
                        if 2 <= len(word) <= 7 and is_clean_text(word, gloss):
                            if f_idx == 0:
                                jmdict_count += 1
                            alt_penalty = 0.0 if f_idx == 0 else 45.0
                            score = 450.0 + pri_score + (120.0 if len(word) <= 4 else 0.0) - (220.0 if is_archaic else 0.0) - alt_penalty
                            if word in ev_freq["jp"]:
                                score += 600.0 + min(ev_freq["jp"][word][0], 500.0)
                            for ch in set(word):
                                if is_hanzi(ch) or is_kana(ch):
                                    add_phrase("jp", ch, score, word, kana, gloss)
                elem.clear()
    print(f"  KANJIDIC2={len(kanjidic_info):,}, JMdict={jmdict_count:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [5/12] Kengdic (Korean Hangul + Hanja)
    # -----------------------------------------------------------------------
    print("[5/12] Parsing Kengdic...", flush=True)
    kengdic_count = 0
    kengdic_single_def = {}
    hangul_to_hanjas = collections.defaultdict(set)
    with open(CORP_DIR / "kengdic.tsv", "r", encoding="utf-8", errors="ignore") as f:
        f.readline()
        for line in f:
            parts = line.rstrip("\n").split("\t")
            if len(parts) < 4:
                continue
            surface = parts[1].strip()
            hanja = parts[2].strip()
            gloss = clean_gloss(parts[3], 90)
            if not surface or " " in surface or not is_clean_text(surface + hanja, gloss):
                continue
            if not all(is_hangul_syllable(c) for c in surface):
                continue
            if hanja and len(hanja) == len(surface) and all(is_hanzi(c) for c in hanja):
                hangul_to_hanjas[surface].add(hanja)
            if not gloss:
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
            for ch in set(surface):
                add_phrase("kr", ch, score, surface, "", gloss)
            if hanja and len(hanja) == len(surface) and all(is_hanzi(c) for c in hanja):
                disp = f"{surface} ({hanja})"
                for ch in set(hanja):
                    add_phrase("kr", ch, score + 40.0, disp, "", gloss)
    print(f"  Kengdic={kengdic_count:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------
    # [6/12] Seed everydayPhrasesData.json
    # -----------------------------------------------------------------------
    print("[6/12] Adding everydayPhrasesData.json phrases...", flush=True)
    for r in ("tw", "hk", "cn", "jp", "kr"):
        for item in everyday_phrases.get(r, []):
            if not item:
                continue
            text = str(item[0]).strip()
            freq = float(item[1]) if len(item) > 1 else 100.0
            gloss = clean_gloss(str(item[2]) if len(item) > 2 else "", 90)
            if len(text) < 2 or not is_clean_text(text, gloss):
                continue
            if r == "tw":
                text = to_tw_trad(text)
            elif r == "hk":
                text = to_hk_trad(text)
            score = 800.0 + min(freq, 500.0) + (200.0 if gloss else -250.0)
            for ch in set(text):
                if ch in catalog_set:
                    add_phrase(r, ch, score, text, "", gloss)

    # -----------------------------------------------------------------------
    # [7/12] Stream English Kaikki Wiktionary (ZH, JA, KO)
    # -----------------------------------------------------------------------
    print("[7/12] Streaming English Kaikki Wiktionary (ZH, JA, KO)...", flush=True)
    wiki_def = {}

    zh_exs, zh_words = 0, 0
    with gzip.open(CORP_DIR / "kaikki-zh.jsonl.gz", "rt", encoding="utf-8") as f:
        for line in f:
            try:
                d = json.loads(line)
            except Exception:
                continue
            word = (d.get("word") or "").strip()
            senses = d.get("senses") or []
            if not word or not senses:
                continue

            w_pin, w_jyut = "", ""
            for snd in d.get("sounds") or []:
                tags = set(snd.get("tags") or [])
                zp = (snd.get("zh_pron") or "").strip()
                if not zp:
                    continue
                if not w_pin and "Pinyin" in tags and "Mandarin" in tags:
                    w_pin = zp.split("(")[0].split(",")[0].strip()
                if not w_jyut and "Jyutping" in tags and "Cantonese" in tags:
                    w_jyut = zp.split(",")[0].strip()

            first_gloss = ""
            first_clean_gloss = ""
            is_canto_entry = False
            is_dialect_entry = False
            for s in senses:
                stags = set(s.get("tags") or []) | set(s.get("raw_tags") or [])
                if stags & {"Cantonese", "Hong-Kong"}:
                    is_canto_entry = True
                if any(NON_MANDARIN_TAG_RE.search(str(t)) for t in stags):
                    is_dialect_entry = True
                vulgar_s = is_vulgar_sense(s, d)
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg and not re.match(r"^(Alternative form of|Obsolete form of|Short for )", cg, re.I):
                        if not first_gloss:
                            first_gloss = cg
                        if not vulgar_s and not first_clean_gloss and is_clean_text(word, cg):
                            first_clean_gloss = cg
                            break
                if first_clean_gloss:
                    break

            if len(word) == 1 and word in catalog_set:
                chosen_g = first_clean_gloss or first_gloss
                if chosen_g and word not in wiki_def:
                    wiki_def[word] = chosen_g
                if first_clean_gloss:
                    for m_used in re.finditer(r"([\u3400-\u9FFF\uF900-\uFAFF\U00020000-\U00033479]{2,6})", first_clean_gloss):
                        cand = m_used.group(1)
                        if word in cand and is_clean_text(cand, first_clean_gloss):
                            tw_cand = to_tw_trad(cand, headword=word)
                            if word in tw_cand and not has_simplified_leak(tw_cand, headword=word) and not is_dialect_entry:
                                add_phrase("tw", word, 320.0, tw_cand, "", first_clean_gloss)
                            cn_cand = CC_T2S.convert(cand)
                            if word in cn_cand:
                                add_phrase("cn", word, 320.0, cn_cand, "", first_clean_gloss)
                            if w_jyut or is_canto_entry:
                                hk_cand = to_hk_trad(cand, headword=word)
                                if word in hk_cand and not has_simplified_leak(hk_cand, headword=word):
                                    add_phrase("hk", word, 320.0, hk_cand, w_jyut, first_clean_gloss)

            if 2 <= len(word) <= 6 and first_clean_gloss and all(is_hanzi(c) for c in word) and is_clean_text(word, first_clean_gloss):
                zh_words += 1
                is_trad_form = not has_simplified_leak(word)
                is_simp_form = (CC_T2S.convert(word) == word)
                sc = 410.0 + (80.0 if len(word) == 2 else 40.0 if len(word) == 3 else 0.0)
                if w_jyut or is_canto_entry:
                    hk_w = to_hk_trad(word)
                    if not has_simplified_leak(hk_w):
                        if is_canto_entry:
                            canto_only_words.add(hk_w)
                        for ch in set(hk_w):
                            add_phrase("hk", ch, sc + (220.0 if is_canto_entry else 0.0), hk_w, w_jyut, first_clean_gloss)
                if is_trad_form and not is_dialect_entry:
                    for ch in set(word):
                        add_phrase("tw", ch, sc, word, w_pin, first_clean_gloss)
                if is_simp_form:
                    for ch in set(word):
                        add_phrase("cn", ch, sc, word, w_pin, first_clean_gloss)

            for s in senses:
                if is_vulgar_sense(s, d):
                    continue
                for ex in s.get("examples") or []:
                    if ex.get("type") == "quotation":
                        continue
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 4 or len(txt) > 34:
                        continue
                    all_tags = (
                        set(ex.get("tags") or [])
                        | set(ex.get("raw_tags") or [])
                        | set(s.get("tags") or [])
                        | set(s.get("raw_tags") or [])
                        | set(d.get("tags") or [])
                    )
                    is_jyut = ("Jyutping" in all_tags) or ("Cantonese" in all_tags) or ("Hong-Kong" in all_tags)
                    is_trad = "Traditional-Chinese" in all_tags
                    is_simp = "Simplified-Chinese" in all_tags
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=False, source_bonus=80.0)
                    if sc <= 0:
                        continue
                    zh_exs += 1
                    if is_jyut:
                        if not is_simp:
                            hk_txt = to_hk_trad(txt)
                            if not has_simplified_leak(hk_txt):
                                for ch in set(hk_txt):
                                    if is_hanzi(ch):
                                        offer_sentence("hk", ch, sc + 40.0, hk_txt, rom, eng)
                    elif not any(NON_MANDARIN_TAG_RE.search(str(t)) for t in all_tags) and not NON_MANDARIN_ROMAN_RE.search(rom):
                        # Require explicit modern Mandarin/Standard-Chinese/Pinyin signal when romanization is present
                        is_mand = bool(all_tags & {"Pinyin", "Standard-Chinese", "Mandarin", "MSC"})
                        if not rom or is_mand:
                            if is_trad or not is_simp:
                                tw_txt = to_tw_trad(txt)
                                if is_clean_modern_mandarin_sentence(tw_txt, rom, eng, is_tw=True):
                                    for ch in set(tw_txt):
                                        if is_hanzi(ch):
                                            offer_sentence("tw", ch, sc, tw_txt, rom, eng)
                            if is_simp or not is_trad:
                                cn_txt = CC_T2S.convert(txt)
                                if is_clean_modern_mandarin_sentence(cn_txt, rom, eng, is_tw=False):
                                    for ch in set(cn_txt):
                                        if is_hanzi(ch):
                                            offer_sentence("cn", ch, sc, cn_txt, rom, eng)
    print(f"  Kaikki-EN ZH: defs={len(wiki_def):,}, phrases={zh_words:,}, examples={zh_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    ja_exs, ja_words = 0, 0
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
                if is_vulgar_sense(s, d):
                    continue
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg and is_clean_text(word, cg) and not re.match(r"^(Alternative|Kyūjitai|Shinjitai|Rōmaji|Obsolete)", cg, re.I):
                        first_gloss = cg
                        break
                if first_gloss:
                    break
            if len(word) == 1 and word in catalog_set and first_gloss and word not in wiki_def:
                wiki_def[word] = first_gloss
            if 2 <= len(word) <= 7 and first_gloss and all(is_hanzi(c) or is_kana(c) for c in word):
                ja_words += 1
                kana = ""
                alt_kanji_forms = []
                for fobj in d.get("forms") or []:
                    ftags = set(fobj.get("tags") or [])
                    fm = (fobj.get("form") or "").strip()
                    if not fm:
                        continue
                    if not kana and "kana" in ftags:
                        kana = fm
                    if ("kyūjitai" in ftags or "alternative" in ftags) and 2 <= len(fm) <= 7 and all(is_hanzi(c) or is_kana(c) for c in fm):
                        alt_kanji_forms.append(fm)
                for ch in set(word):
                    add_phrase("jp", ch, 380.0, word, kana, first_gloss)
                for af in alt_kanji_forms[:2]:
                    for ch in set(af):
                        add_phrase("jp", ch, 330.0, af, kana, first_gloss)
            for s in senses:
                if is_vulgar_sense(s, d):
                    continue
                for ex in s.get("examples") or []:
                    if ex.get("type") == "quotation":
                        continue
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 4 or len(txt) > 38:
                        continue
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=False, source_bonus=80.0)
                    if sc <= 0:
                        continue
                    ja_exs += 1
                    for ch in set(txt):
                        if is_hanzi(ch) or is_kana(ch):
                            offer_sentence("jp", ch, sc, txt, rom, eng)
    print(f"  Kaikki-EN JA: phrases={ja_words:,}, examples={ja_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    ko_exs, ko_words = 0, 0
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
                if is_vulgar_sense(s, d):
                    continue
                for g in s.get("glosses") or []:
                    cg = clean_gloss(g, 96)
                    if cg and is_clean_text(word, cg):
                        first_gloss = cg
                        break
                if first_gloss:
                    break
            hanja_form = ""
            for fobj in d.get("forms") or []:
                if "hanja" in set(fobj.get("tags") or []) and fobj.get("form"):
                    hf = fobj["form"].strip()
                    if all(is_hanzi(c) for c in hf):
                        hanja_form = hf
                        break
            if len(word) == 1 and word in catalog_set and first_gloss and word not in wiki_def:
                wiki_def[word] = first_gloss
            if 2 <= len(word) <= 6 and first_gloss and all(is_hangul_syllable(c) for c in word):
                ko_words += 1
                for ch in set(word):
                    add_phrase("kr", ch, 420.0, word, "", first_gloss)
                if hanja_form and len(hanja_form) == len(word):
                    hangul_to_hanjas[word].add(hanja_form)
                    disp = f"{word} ({hanja_form})"
                    for ch in set(hanja_form):
                        add_phrase("kr", ch, 450.0, disp, "", first_gloss)
            for s in senses:
                if is_vulgar_sense(s, d):
                    continue
                for ex in s.get("examples") or []:
                    if ex.get("type") == "quotation":
                        continue
                    txt = (ex.get("text") or "").strip()
                    rom = (ex.get("roman") or "").strip()
                    eng = clean_gloss(ex.get("english") or ex.get("translation") or "", 150)
                    if not txt or not eng or len(txt) < 6 or len(txt) > 38:
                        continue
                    # Reject bare noun-phrase entries like `피실험자 (被實驗者)` masquerading as sentences
                    if " " not in txt or re.fullmatch(r"[\uAC00-\uD7A3]+\s*[（(][\u3400-\u9FFF\uF900-\uFAFF]+[）)]", txt):
                        continue
                    sc = sentence_quality_score(txt, bool(rom), eng, is_quote=False, source_bonus=80.0)
                    if sc <= 0:
                        continue
                    ko_exs += 1
                    for ch in set(txt):
                        if is_hangul_syllable(ch) or is_hanzi(ch):
                            offer_sentence("kr", ch, sc, txt, rom, eng)
    print(f"  Kaikki-EN KO: phrases={ko_words:,}, examples={ko_exs:,} ({time.time()-t0:.1f}s)", flush=True)

    # -----------------------------------------------------------------------

    s.ev_freq = ev_freq
    s.cedict_canto_map = cedict_canto_map
    s.cedict_single_def = cedict_single_def
    s.canto_single_def = canto_single_def
    s.kanjidic_info = kanjidic_info
    s.kengdic_single_def = kengdic_single_def
    s.hangul_to_hanjas = hangul_to_hanjas
    s.wiki_def = wiki_def
    return s
