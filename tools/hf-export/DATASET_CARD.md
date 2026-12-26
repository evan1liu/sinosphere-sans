---
license: cc0-1.0
language:
  - zh
  - ja
  - ko
multilinguality:
  - multilingual
task_categories:
  - image-classification
  - image-to-text
  - text-to-image
  - unconditional-image-generation
tags:
  - online-handwriting
  - handwriting-recognition
  - stroke-order
  - cjk
  - hanzi
  - kanji
  - hanja
  - hangul
  - kana
  - typography
  - vector-strokes
  - cc0
pretty_name: Sinosphere Sans (漢字圈共書) Online Handwriting & Stroke-Order Dataset
configs:
  - config_name: drawings
    default: true
    data_files:
      - split: train
        path: data/drawings-*.parquet
  - config_name: glyphs
    data_files:
      - split: train
        path: data/glyphs.parquet
---

# Sinosphere Sans (漢字圈共書) — CC0 Online East Asian Handwriting & Stroke-Order Dataset

**Sinosphere Sans** ([sinosphere-sans.com](https://sinosphere-sans.com)) is a crowdsourced, public-domain (**CC0 1.0**) online handwriting and regional stroke-order dataset collected from real human contributors across China (`cn`), Japan (`jp`), Korea (`kr`), Taiwan (`tw`), and Hong Kong (`hk`).

Unlike static single-exemplar stroke dictionaries or restricted academic lab corpora, Sinosphere Sans captures **multi-writer human stroke trajectories** in the wild (touch, mouse, and stylus/pen), alongside **order-invariant community-averaged consensus glyphs**, **regional stroke-order permutations**, and optional per-point **kinematics telemetry** (`dt`, pressure, raw bounding box, edit history).

> **Note:** Populate exact snapshot counts (`total_drawings`, `unique_glyphs_in_drawings`, `unique_writers`, regional breakdown, and `'S2'` verification count) from the exported `stats.json` before publishing a release snapshot.

---

## Comparison with Existing East Asian Handwriting & Stroke Benchmarks

| Dataset | License (Commercial ML?) | Script / Character Scope | Multi-Writer Human Trajectories | Regional Labels & Stroke-Order Variants | Online Kinematics (`dt`, pressure, device) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Sinosphere Sans** (this dataset) | **CC0 1.0 Public Domain** (Yes, unrestricted) | **109,000+ Unicode 16.0 catalog** (CJK BMP + Ext A–I, 11,172 Hangul + Jamo, Hiragana/Katakana, Bopomofo) | Yes (wild crowdsourced, anonymized `writer_hash`) | Yes (`cn`, `jp`, `kr`, `tw`, `hk`, `other`; canonical order keys + consensus breakdown) | Optional (`'K1'` rows: `dt_json`, `pressure_json`, `pointer_type`, `raw_bbox_json`, `draw_duration_ms`, edits) |
| **CASIA-OLHWDB** (1.0–1.2) | Academic non-commercial agreement (No) | ~3,755–7,356 Simplified Chinese + alphanumeric | Yes (lab stylus/tablet, ~1,020 writers) | No cross-regional CN/JP/KR/TW/HK stroke-order split | Coordinates (lab stylus sampling) |
| **TUAT Hands / Kondate** | Academic research license (No) | ~3,000–4,400 Japanese Kanji/Kana + text lines | Yes (lab tablet, ~100–200 writers) | Japanese only | Coordinates + timestamps |
| **SCUT-COUCH2009** | Academic research license (No) | ~6,763 GB18030 Simplified Chinese + words | Yes (lab stylus, ~195 writers) | Simplified Chinese only | Coordinates |
| **Make Me a Hanzi** | ARPHIC Public License / LGPL (Copyleft) | ~9,500 Hanzi | No (single font-derived median per character) | Single normative median | None |
| **KanjiVG** | CC BY-SA 3.0 (ShareAlike) | ~6,400+ Japanese Kanji/Kana | No (single authored SVG path per character) | Japanese normative order only | None |

---

## Dataset Structure & Schemas

All files are ZSTD-compressed Apache Parquet tables exported directly from a Sinosphere Sans D1 SQLite snapshot by [`tools/hf-export`](https://github.com/sinosphere-sans/sinosphere-sans) (`sinosphere-hf-export`), which losslessly decodes `'S2'` Delta2 ZigZag varint BLOBs (0.1 px precision in a normalized `1000×1000` em-box) and optional `'K1'` kinematics BLOBs.

### 1. `drawings` (`data/drawings-00000-of-NNNNN.parquet`)

Each row is one human-drawn character sample.

| Column | Arrow / Parquet Type | Nullable | Description |
| :--- | :--- | :---: | :--- |
| `drawing_id` | `Utf8` | No | Unique drawing UUID |
| `writer_hash` | `Utf8` | No | Salted SHA-256 16-hex-char anonymized writer ID (enables writer-disjoint splits and few-shot personal font adaptation with zero PII) |
| `glyph_id` | `Utf8` | No | Unicode codepoint ID (e.g. `U+611B`) |
| `char` | `Utf8` | No | UTF-8 character (e.g. `愛`) |
| `region` | `Utf8` | No | Self-selected writing region (`cn`, `jp`, `kr`, `tw`, `hk`, `other`) |
| `stroke_count` | `Int32` | No | Number of strokes in `strokes_json` |
| `matched_order` | `Utf8` | No | Dash-joined canonical stroke-order permutation matched against the glyph consensus (e.g. `0-1-2-3`) |
| `strokes_json` | `Utf8` | No | Canonical JSON array `[[[x,y], ...], ...]` in a `1000×1000` em-box (0.1 px tenths precision) |
| `created_at` | `Utf8` | No | UTC ISO-8601 submission timestamp |
| `pointer_type` | `Utf8` | Yes | Input modality from `'K1'` metadata (`touch`, `mouse`, `pen`, `unknown`; `null` on legacy rows) |
| `surface` | `Utf8` | Yes | Capture UI surface (`session`, `quick_draw`, `letter`, `unknown`; `null` on legacy rows) |
| `raw_bbox_json` | `Utf8` | Yes | Pre-normalization canvas bounding box JSON `[minX, minY, maxX, maxY]` (`null` on legacy rows) |
| `draw_duration_ms` | `Int32` | Yes | Total active drawing duration in milliseconds (`null` on legacy rows) |
| `undo_count` | `Int32` | Yes | Number of stroke undos before submission (`null` on legacy rows) |
| `clear_count` | `Int32` | Yes | Number of canvas clears before submission (`null` on legacy rows) |
| `cf_country` | `Utf8` | Yes | Coarse ISO-3166-1 alpha-2 country code from edge headers (`null` if absent) |
| `ui_lang` | `Utf8` | Yes | Interface language code (`en`, `zh-CN`, `ja`, `ko`, `zh-TW`; `null` on legacy rows) |
| `os_family` | `Utf8` | Yes | Coarse OS family (`ios`, `ipados`, `android`, `macos`, `windows`, `linux`, `chromeos`, `unknown`; `null` on legacy rows) |
| `dt_json` | `Utf8` | Yes | Compact JSON array `[{"g": gapMs, "dt": [0, ...]}]` of per-stroke pen-up gaps and inter-point timing deltas in ms (`null` on legacy rows) |
| `pressure_json` | `Utf8` | Yes | Per-stroke normalized pressure samples (0–1000 millipressure) when non-trivial (`null` on mouse/legacy rows) |

### 2. `glyphs` (`data/glyphs.parquet`)

Each row is one community-averaged consensus glyph produced by the Sinosphere Sans order-invariant Hungarian + DTW + Huber averaging engine.

| Column | Arrow / Parquet Type | Nullable | Description |
| :--- | :--- | :---: | :--- |
| `glyph_id` | `Utf8` | No | Unicode codepoint ID (e.g. `U+611B`) |
| `char` | `Utf8` | No | UTF-8 character (e.g. `愛`) |
| `drawing_count` | `Int32` | No | Total accepted community drawings contributing to this glyph |
| `stroke_count` | `Int32` | No | Dominant stroke count of the consensus shape |
| `dominant_share` | `Int32` | No | Percentage (0–100) of inlier submissions following `consensus_order` |
| `consensus_order` | `Utf8` | No | Dash-joined dominant stroke-order key (e.g. `0-1-2`) |
| `mean_strokes_json` | `Utf8` | No | Community-averaged vector strokes `[[[x,y], ...], ...]` in `1000×1000` em-box |
| `order_variants_json` | `Utf8` | No | JSON object mapping stroke-order keys to counts, weights, and per-region tallies |
| `algo_version` | `Int32` | No | Averaging engine version recorded when the glyph was last computed |
| `updated_at` | `Utf8` | No | UTC ISO-8601 timestamp of last glyph update |

### 3. `stats.json`

Machine-readable snapshot summary generated alongside every export: `total_drawings`, `total_glyphs_table_rows`, `unique_glyphs_in_drawings`, `unique_writers`, `verified_s2_decode_count`, `legacy_json_decode_count`, `kinematics_k1_decode_count`, `region_breakdown`, `stroke_count_histogram`, and `pointer_type_breakdown`.

---

## Privacy & Anonymization

- **Zero PII exported:** Raw `owner_id`, `contributor_name`, and `session_id` columns are never selected or written to Parquet.
- **Salted `writer_hash`:** Each drawing's internal `owner_id` is mapped through a salted SHA-256 hash truncated to 16 lowercase hex characters (`writer_hash`). This preserves anonymous writer grouping for **writer-disjoint train/validation/test splits** and **few-shot personal handwriting/font generation** without exposing any user identity or display name.
- **Coarse telemetry only:** Optional `'K1'` metadata records only coarse `cf_country` (2-letter code), `os_family`, `ui_lang`, and stroke kinematics—never IP addresses, raw User-Agent strings, or cookies.

---

## Quickstart (Hugging Face `datasets` & PyTorch)

```python
import json
import torch
from torch.utils.data import Dataset
from datasets import load_dataset

# Stream raw multi-writer drawings (or set streaming=False for local Parquet cache)
drawings = load_dataset("sinosphere-sans/sinosphere-sans", "drawings", split="train", streaming=True)
glyphs = load_dataset("sinosphere-sans/sinosphere-sans", "glyphs", split="train")

sample = next(iter(drawings))
strokes = json.loads(sample["strokes_json"])  # List[List[[x, y]]] in [0, 1000]^2
print(sample["char"], sample["region"], sample["writer_hash"], len(strokes), "strokes")


class SinosphereStrokeDataset(Dataset):
    """Minimal PyTorch wrapper returning (dx, dy, pen_lift) stroke-3 sequences."""

    def __init__(self, hf_split):
        self.rows = hf_split

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, idx):
        row = self.rows[idx]
        strokes = json.loads(row["strokes_json"])
        seq = []
        px, py = 0.0, 0.0
        for stroke in strokes:
            for i, (x, y) in enumerate(stroke):
                nx, ny = x / 1000.0, y / 1000.0
                pen_end = 1.0 if i == len(stroke) - 1 else 0.0
                seq.append([nx - px, ny - py, pen_end])
                px, py = nx, ny
        return {
            "char": row["char"],
            "glyph_id": row["glyph_id"],
            "region": row["region"],
            "writer_hash": row["writer_hash"],
            "sequence": torch.tensor(seq, dtype=torch.float32),
        }
```

### Recommended Writer-Disjoint Split

```python
# Partition by writer_hash (e.g. 90% train / 5% val / 5% test) so no human writer leaks across splits
def assign_split(writer_hash: str) -> str:
    bucket = int(writer_hash[:4], 16) % 100
    if bucket < 90:
        return "train"
    return "validation" if bucket < 95 else "test"
```

---

## Licensing & Contact

- **Dataset License:** [CC0 1.0 Universal (Public Domain Dedication)](https://creativecommons.org/publicdomain/zero/1.0/). Free for personal, academic, creative, font-building, and commercial ML training/redistribution with no restrictions.
- **Contact:** [OWNER NOTE: add your commercial/research contact line in your own words]
