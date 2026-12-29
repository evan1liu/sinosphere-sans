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
import collections
import json
import time

from lexicon.assemble import LexiconAssembler
from lexicon.corpora_core import load_core_corpora
from lexicon.corpora_dicts import load_dict_corpora
from lexicon.corpora_ext import load_extended_corpora
from lexicon.text_utils import OUT_DIR, clean_gloss


def main():
    s = load_extended_corpora(load_dict_corpora(load_core_corpora()))
    assembler = LexiconAssembler(s)
    t0 = s.t0
    catalog = s.catalog
    catalog_order = s.catalog_order
    curated_lexicon = s.curated_lexicon

    # [12/12] Assemble per-character entries, strict 1-to-1 Zhuyin, translations `t`,
    #         exact Region-Flag Parity (R549), and write R2 shards!
    # -----------------------------------------------------------------------
    print("[12/12] Finalizing entries, strict Zhuyin alignment, translations `t`, flag parity & writing R2 shards...", flush=True)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for old in OUT_DIR.glob("*.json"):
        old.unlink()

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

        links = assembler.build_variant_links(ch)
        zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def = assembler.resolve_native_defs(ch)

        if ch in curated_lexicon:
            entry = json.loads(json.dumps(curated_lexicon[ch]))
            entry_def = dict(entry.get("def") or {})
            if "zh-TW" in entry_def:
                entry_def["zh-TW"] = s.to_tw_trad(entry_def["zh-TW"], headword=ch, phrase_mode=False)
                if "zh-HK" not in entry_def:
                    entry_def["zh-HK"] = s.to_hk_trad(entry_def["zh-TW"], headword=ch)
            entry["def"] = entry_def
            # R549 defensive parity: ensure EVERY flagged region exists on curated entries too!
            for r in flagged_regs:
                if r not in entry["regions"]:
                    entry["regions"][r] = assembler.build_region_entry(
                        ch, r, zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def
                    )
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
            s.unihan_def.get(ch)
            or s.cedict_single_def.get(ch)
            or (s.kanjidic_info[ch][1] if ch in s.kanjidic_info and s.kanjidic_info[ch][1] else "")
            or (s.canto_single_def[ch][1] if ch in s.canto_single_def else "")
            or s.kengdic_single_def.get(ch)
            or s.wiki_def.get(ch)
            or (meta["meaning"] if meta["meaning"] and not meta["meaning"].startswith("Hangul syllable") else "")
            or "",
            120,
        )

        def_obj = {}
        if en_def:
            def_obj["en"] = en_def
        if zh_tw_def and not s.has_simplified_leak(zh_tw_def, headword=ch):
            def_obj["zh-TW"] = zh_tw_def
        if zh_hk_def and not s.has_simplified_leak(zh_hk_def, headword=ch):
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
            regions_out[r] = assembler.build_region_entry(ch, r, zh_tw_def, zh_hk_def, zh_cn_def, ja_def, ko_def)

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
