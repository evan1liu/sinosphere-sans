#!/usr/bin/env python3
"""Data-driven OpenType Reference Em-Box Extractor for Sinosphere Sans ([R268]).

Extracts normalized 0..1000 stroke-centerline em-box bounds [xMin, yMin, xMax, yMax]
uniformly across core BMP Sinosphere codepoints via macOS CoreText system fonts
(zero hardcoded character lists). Calibrates each font's median full-em glyph ink
bbox onto fitBox's canonical ink box [108, 108, 892, 892] (centerlines [130..870]),
takes the multi-font median of (cx, cy, w, h) across fullwidth glyphs, insets back
to centerline coords, and stores glyphs deviating from the full-frame default.
"""
from __future__ import annotations

import ctypes, gzip, json, statistics, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CURATED_JSON = ROOT / "src/lib/server/data/catalogCuratedData.json"
OUT_JSON = ROOT / "src/lib/domain/refEmBoxData.json"

CANON_INK_SPAN = 784.0  # [108, 892] = centerline [130, 870] +/- 22 half-stroke
HALF_STROKE_INSET = 22.0
MIN_CENTERLINE_SPAN = 40.0
SMALL_SPAN_THRESHOLD = 620.0
OFFSET_THRESHOLD = 65.0

HANZI_CAL = "愛待和字讀读等漢語書學國電龍體風雨山水木火土金日月明時春秋冬"
HANGUL_CAL = "한글사랑안녕감사행복대한민국서울부산친구마음하늘바다"
CORE_BMP_RANGES = (
    (0x02C7, 0x02D9), (0x2014, 0x2026), (0x2E80, 0x2EF3), (0x3001, 0x3002),
    (0x3005, 0x3011), (0x3021, 0x3029), (0x3038, 0x303A), (0x3041, 0x3096),
    (0x309B, 0x30FF), (0x3105, 0x312F), (0x3131, 0x3163), (0x3190, 0x31FF),
    (0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0xAC00, 0xD7A3), (0xFA0E, 0xFA29),
    (0xFF01, 0xFF5E),
)
PRIMARY_CJK = (
    ("HiraginoSansGB-W3", HANZI_CAL),
    ("PingFangSC-Regular", HANZI_CAL),
    ("STHeitiSC-Light", HANZI_CAL),
)
FALLBACK_HANGUL = (
    ("AppleSDGothicNeo-Regular", HANGUL_CAL),
    ("AppleGothic", HANGUL_CAL),
)


class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]


class CGSize(ctypes.Structure):
    _fields_ = [("width", ctypes.c_double), ("height", ctypes.c_double)]


class CGRect(ctypes.Structure):
    _fields_ = [("origin", CGPoint), ("size", CGSize)]


class CoreTextBridge:
    def __init__(self) -> None:
        self.cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        self.ct = ctypes.CDLL("/System/Library/Frameworks/CoreText.framework/CoreText")
        c_vp, c_u16p = ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint16)
        self.cf.CFStringCreateWithCString.argtypes = [c_vp, ctypes.c_char_p, ctypes.c_uint32]
        self.cf.CFStringCreateWithCString.restype = c_vp
        self.cf.CFRelease.argtypes = [c_vp]
        self.ct.CTFontCreateWithName.argtypes = [c_vp, ctypes.c_double, c_vp]
        self.ct.CTFontCreateWithName.restype = c_vp
        self.ct.CTFontGetGlyphsForCharacters.argtypes = [c_vp, c_u16p, c_u16p, ctypes.c_long]
        self.ct.CTFontGetGlyphsForCharacters.restype = ctypes.c_bool
        self.ct.CTFontGetBoundingRectsForGlyphs.argtypes = [c_vp, ctypes.c_uint32, c_u16p, ctypes.POINTER(CGRect), ctypes.c_long]
        self.ct.CTFontGetBoundingRectsForGlyphs.restype = CGRect
        self.ct.CTFontGetAdvancesForGlyphs.argtypes = [c_vp, ctypes.c_uint32, c_u16p, ctypes.POINTER(CGSize), ctypes.c_long]
        self.ct.CTFontGetAdvancesForGlyphs.restype = ctypes.c_double

    def load_font(self, name: str, sample: str) -> dict | None:
        s = self.cf.CFStringCreateWithCString(None, name.encode("utf-8"), 0x08000100)
        f = self.ct.CTFontCreateWithName(s, 1000.0, None)
        self.cf.CFRelease(s)
        if not f:
            return None
        pts = [r for ch in sample if (r := self.raw_rect(f, ord(ch))) is not None]
        if len(pts) < 5:
            self.cf.CFRelease(f)
            return None
        return {"name": name, "font": f, "cal": tuple(statistics.median(p[i] for p in pts) for i in range(5))}

    def raw_rect(self, font: ctypes.c_void_p, cp: int):
        if cp <= 0 or cp > 0xFFFF:
            return None
        u, g = ctypes.c_uint16(cp), ctypes.c_uint16(0)
        if not self.ct.CTFontGetGlyphsForCharacters(font, ctypes.byref(u), ctypes.byref(g), 1) or g.value == 0:
            return None
        rect, adv = CGRect(), CGSize()
        self.ct.CTFontGetBoundingRectsForGlyphs(font, 0, ctypes.byref(g), ctypes.byref(rect), 1)
        self.ct.CTFontGetAdvancesForGlyphs(font, 0, ctypes.byref(g), ctypes.byref(adv), 1)
        if rect.size.width <= 0.0 or rect.size.height <= 0.0:
            return None
        return (rect.origin.x, rect.origin.y, rect.origin.x + rect.size.width, rect.origin.y + rect.size.height, adv.width)


def map_ink(rect, cal, fullwidth_only: bool):
    x0, y0, x1, y1, adv = rect
    mx0, my0, mx1, my1, madv = cal
    if fullwidth_only and madv > 0 and adv < 0.85 * madv:
        return None
    ref_span = max(mx1 - mx0, my1 - my0)
    if ref_span <= 0:
        return None
    sc = CANON_INK_SPAN / ref_span
    x_orig = adv * 0.5 if (adv > 0 and adv < 0.75 * madv) else (mx0 + mx1) * 0.5
    return (
        500.0 + ((x0 + x1) * 0.5 - x_orig) * sc,
        500.0 - ((y0 + y1) * 0.5 - (my0 + my1) * 0.5) * sc,
        (x1 - x0) * sc,
        (y1 - y0) * sc,
    )


def ink_to_centerline(cx: float, cy: float, w: float, h: float) -> list[int]:
    ix = min(HALF_STROKE_INSET, max(0.0, (w - MIN_CENTERLINE_SPAN) * 0.5))
    iy = min(HALF_STROKE_INSET, max(0.0, (h - MIN_CENTERLINE_SPAN) * 0.5))
    cw, ch = max(1.0, w - 2.0 * ix), max(1.0, h - 2.0 * iy)
    x0, y0 = max(0, min(1000, round(cx - cw * 0.5))), max(0, min(1000, round(cy - ch * 0.5)))
    return [x0, y0, max(x0 + 1, min(1000, round(cx + cw * 0.5))), max(y0 + 1, min(1000, round(cy + ch * 0.5)))]


def query_ensemble(ct: CoreTextBridge, fonts: list[dict], cp: int):
    for fw_only in (True, False):
        hits = [m for e in fonts if (r := ct.raw_rect(e["font"], cp)) and (m := map_ink(r, e["cal"], fw_only))]
        if hits:
            return tuple(statistics.median(h[i] for h in hits) for i in range(4))
    return None


def main() -> int:
    ct = CoreTextBridge()
    primary = [f for n, s in PRIMARY_CJK if (f := ct.load_font(n, s))]
    fallback = [f for n, s in FALLBACK_HANGUL if (f := ct.load_font(n, s))]
    if not primary:
        print("Error: no primary CJK OpenType system fonts loaded.", file=sys.stderr)
        return 1

    cps: set[int] = set()
    if CURATED_JSON.exists():
        for rows in json.loads(CURATED_JSON.read_text(encoding="utf-8")).values():
            if isinstance(rows, list):
                cps.update(ord(r[0][0]) for r in rows if r and isinstance(r[0], str) and r[0] and ord(r[0][0]) <= 0xFFFF)
    for lo, hi in CORE_BMP_RANGES:
        cps.update(range(lo, hi + 1))

    result: dict[str, list[int]] = {}
    missing = 0
    for cp in sorted(cps):
        ink = query_ensemble(ct, primary, cp) or (query_ensemble(ct, fallback, cp) if fallback else None)
        if not ink:
            missing += 1
            continue
        cx, cy, w, h = ink
        if max(w, h) < SMALL_SPAN_THRESHOLD or abs(cx - 500.0) > OFFSET_THRESHOLD or abs(cy - 500.0) > OFFSET_THRESHOLD:
            result[f"U+{cp:04X}"] = ink_to_centerline(cx, cy, w, h)

    raw = json.dumps(result, separators=(",", ":"), sort_keys=True)
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    OUT_JSON.write_text(raw + "\n", encoding="utf-8")
    print(f"Fonts: primary={[f['name'] for f in primary]}, fallback={[f['name'] for f in fallback]}")
    print(f"Scanned {len(cps):,} BMP codepoints (missing={missing})")
    print(f"Wrote {len(result)} entries to {OUT_JSON.relative_to(ROOT)} (raw={len(raw):,} B, gzip={len(gzip.compress(raw.encode())):,} B)")
    for ch in "つっよょㄏㄜˊˇˋ˙。，、“”「」『』（）…一愛待和字读等":
        gid = f"U+{ord(ch):04X}"
        b = result.get(gid)
        print(f"  {ch} {gid}: {b if b else '<full-frame default>'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
