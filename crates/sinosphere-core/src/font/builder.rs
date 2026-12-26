//! Complete TrueType (.ttf) Builder & Streaming Per-Glyph Encoder (`fontBuilder.ts`).

use super::glyph_box::{em_box_optical_stroke_scale, project_strokes_to_em_box, resolve_glyph_em_box, EmBox};
use super::metrics::{add_cjk_compat_aliases, apply_optical_metrics, default_advance_width, expand_glyph_strokes, record_unicode_range};
use super::outline::{DEFAULT_HALF_WIDTH, FONT_ASCENDER, FONT_DESCENDER, FONT_UNITS_PER_EM};
use super::sfnt::{pack_sfnt, SfntWriter};
use super::sfnt_tables::{
    build_cmap_table, build_kern_table, build_metric_tables, build_name_table, FontMetricInputs,
    FontNameOptions, GidKerningPair, MappedGlyph,
};
use crate::binary::{js_round, js_round_i32};
use crate::geometry::{simplify, Stroke};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontGlyphEntry {
    pub char: Option<String>,
    pub codepoint: Option<u32>,
    pub strokes: Option<Vec<Stroke>>,
    pub contours: Option<Vec<Stroke>>,
    pub advance_width: Option<f64>,
    #[serde(default)]
    pub crowd_raw_bbox: Option<EmBox>,
    #[serde(default)]
    pub k1_count: Option<f64>,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontKerningPair {
    pub left_cp: u32,
    pub right_cp: u32,
    pub value: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontBuildOptions {
    #[serde(flatten)]
    pub name: FontNameOptions,
    pub units_per_em: Option<f64>,
    pub ascender: Option<f64>,
    pub descender: Option<f64>,
    pub half_width: Option<f64>,
    pub timestamp: Option<f64>,
    pub part_id: Option<String>,
    #[serde(default)]
    pub kerning_pairs: Option<Vec<FontKerningPair>>,
}

#[derive(Debug, Clone, Copy)]
pub struct EncodedGlyphInfo {
    pub empty: bool,
    pub x_min: i16,
    pub y_min: i16,
    pub x_max: i16,
    pub y_max: i16,
    pub num_points: u16,
    pub num_contours: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamingGlyphResult {
    pub empty: bool,
    pub x_min: i16,
    pub y_min: i16,
    pub x_max: i16,
    pub y_max: i16,
    pub num_points: u16,
    pub num_contours: u16,
    pub advance_width: u16,
    pub lsb: i16,
    pub glyf_bytes: Vec<u8>,
}

pub fn make_notdef_contours(upm: i32, ascender: i32, descender: i32) -> Vec<Stroke> {
    let sf = upm as f64 / 1000.0;
    let (x0, x1) = (js_round(120.0 * sf), js_round(880.0 * sf));
    let (y0, y1) = (js_round(descender as f64 + 100.0 * sf), js_round(ascender as f64 - 100.0 * sf));
    let t = js_round(60.0 * sf).max(20.0);
    vec![
        vec![[x0, y0], [x0, y1], [x1, y1], [x1, y0]],
        vec![[x0 + t, y0 + t], [x1 - t, y0 + t], [x1 - t, y1 - t], [x0 + t, y1 - t]],
    ]
}

#[derive(Default)]
pub struct GlyphScratch {
    flags: Vec<u8>,
    x_bytes: Vec<u8>,
    y_bytes: Vec<u8>,
}

pub fn encode_simple_glyph(glyf: &mut SfntWriter, contours: &[Stroke]) -> EncodedGlyphInfo {
    let mut scratch = GlyphScratch::default();
    encode_simple_glyph_with_scratch(glyf, contours, &mut scratch)
}

pub fn encode_simple_glyph_with_scratch(glyf: &mut SfntWriter, contours: &[Stroke], scratch: &mut GlyphScratch) -> EncodedGlyphInfo {
    let empty_info = EncodedGlyphInfo { empty: true, x_min: 0, y_min: 0, x_max: 0, y_max: 0, num_points: 0, num_contours: 0 };
    if contours.is_empty() { return empty_info; }
    let (mut total_pts, mut x_min, mut y_min, mut x_max, mut y_max) = (0usize, 32767i32, 32767i32, -32768i32, -32768i32);
    for ct in contours {
        for &[fx, fy] in ct {
            let (x, y) = (fx as i32, fy as i32);
            x_min = x_min.min(x);
            x_max = x_max.max(x);
            y_min = y_min.min(y);
            y_max = y_max.max(y);
        }
        total_pts += ct.len();
    }
    if total_pts == 0 { return empty_info; }

    scratch.flags.clear();
    scratch.x_bytes.clear();
    scratch.y_bytes.clear();
    let (mut prev_x, mut prev_y) = (0i32, 0i32);
    for ct in contours {
        for &[fx, fy] in ct {
            let (cx, cy) = (fx as i32, fy as i32);
            let (dx, dy) = (cx - prev_x, cy - prev_y);
            prev_x = cx; prev_y = cy;
            let mut flag = 0x01u8;
            if dx == 0 { flag |= 0x10; }
            else if (-255..=255).contains(&dx) { flag |= if dx > 0 { 0x12 } else { 0x02 }; scratch.x_bytes.push(dx.unsigned_abs() as u8); }
            else { scratch.x_bytes.push(((dx >> 8) & 0xff) as u8); scratch.x_bytes.push((dx & 0xff) as u8); }
            if dy == 0 { flag |= 0x20; }
            else if (-255..=255).contains(&dy) { flag |= if dy > 0 { 0x24 } else { 0x04 }; scratch.y_bytes.push(dy.unsigned_abs() as u8); }
            else { scratch.y_bytes.push(((dy >> 8) & 0xff) as u8); scratch.y_bytes.push((dy & 0xff) as u8); }
            scratch.flags.push(flag);
        }
    }

    let num_contours = contours.len() as u16;
    glyf.u16(num_contours); glyf.i16(x_min as i16); glyf.i16(y_min as i16); glyf.i16(x_max as i16); glyf.i16(y_max as i16);
    let mut end_pt: i32 = -1;
    for ct in contours { end_pt += ct.len() as i32; glyf.u16(end_pt as u16); }
    glyf.u16(0);
    let mut i = 0;
    while i < total_pts {
        let f = scratch.flags[i];
        let mut run = 1usize;
        while i + run < total_pts && scratch.flags[i + run] == f && run < 256 { run += 1; }
        if run >= 3 { glyf.u8(f | 0x08); glyf.u8((run - 1) as u8); }
        else { for _ in 0..run { glyf.u8(f); } }
        i += run;
    }
    glyf.bytes(&scratch.x_bytes);
    glyf.bytes(&scratch.y_bytes);
    glyf.pad4();
    EncodedGlyphInfo { empty: false, x_min: x_min as i16, y_min: y_min as i16, x_max: x_max as i16, y_max: y_max as i16, num_points: total_pts as u16, num_contours }
}

fn extract_valid_cp(e: &FontGlyphEntry) -> Option<u32> {
    let cp = match e.codepoint {
        Some(c) => c,
        None => e.char.as_deref().and_then(|s| s.chars().next()).map(|c| c as u32)?,
    };
    if cp > 0x10ffff || (0xd800..=0xdfff).contains(&cp) || cp == 0xffff { None } else { Some(cp) }
}

fn parse_font_revision(ver: Option<&str>) -> u32 {
    let s = ver.unwrap_or("1.000");
    let bytes = s.as_bytes();
    let Some(start) = bytes.iter().position(|b| b.is_ascii_digit()) else { return 0x0001_0000; };
    let mut end = start;
    let mut saw_dot = false;
    while end < bytes.len() {
        let b = bytes[end];
        if b.is_ascii_digit() { end += 1; }
        else if b == b'.' && !saw_dot && bytes.get(end + 1).is_some_and(u8::is_ascii_digit) { saw_dot = true; end += 1; }
        else { break; }
    }
    match s[start..end].parse::<f64>() {
        Ok(v) if v > 0.0 => js_round(v * 65536.0) as u32,
        _ => 0x0001_0000,
    }
}

pub fn build_true_type_font(entries: &[FontGlyphEntry], opts: &FontBuildOptions) -> Result<Vec<u8>, String> {
    let upm = opts.units_per_em.filter(|v| v.is_finite()).map_or(FONT_UNITS_PER_EM, js_round_i32);
    let ascender = opts.ascender.filter(|v| v.is_finite()).map_or(FONT_ASCENDER, js_round_i32);
    let descender = opts.descender.filter(|v| v.is_finite()).map_or(FONT_DESCENDER, js_round_i32);
    let half_width = opts.half_width.filter(|v| v.is_finite()).unwrap_or(DEFAULT_HALF_WIDTH);
    let timestamp_ms = opts.timestamp.filter(|v| v.is_finite()).unwrap_or(0.0);
    let mut vid = opts.name.vendor_id.as_deref().filter(|s| !s.is_empty()).unwrap_or("SINO").to_string();
    while vid.len() < 4 { vid.push(' '); }
    let vendor_id = &vid[..4];

    let mut by_cp: BTreeMap<u32, &FontGlyphEntry> = BTreeMap::new();
    for e in entries { if let Some(cp) = extract_valid_cp(e) { by_cp.insert(cp, e); } }
    let synth_space = FontGlyphEntry { char: Some(" ".into()), codepoint: Some(0x0020), strokes: Some(Vec::new()), contours: None, advance_width: Some(default_advance_width(0x0020, upm) as f64), crowd_raw_bbox: None, k1_count: None };
    by_cp.entry(0x0020).or_insert(&synth_space);

    let num_glyphs = 1 + by_cp.len();
    if num_glyphs > 65535 { return Err(format!("TrueType SFNT supports at most 65,535 glyphs (received {num_glyphs})")); }

    let (mut glyf, mut loca, mut hmtx) = (SfntWriter::with_capacity((num_glyphs * 320).max(4096)), SfntWriter::with_capacity((num_glyphs + 1) * 4), SfntWriter::with_capacity(num_glyphs * 4));
    let mut scratch = GlyphScratch::default();
    let (mut max_points, mut max_contours, mut any_non_empty) = (0u16, 0u16, false);
    let (mut x_min, mut y_min, mut x_max, mut y_max) = (32767i16, 32767i16, -32768i16, -32768i16);
    let (mut adv_max, mut min_lsb, mut min_rsb, mut x_max_ext, mut sum_adv, mut cnt_adv) = (0u16, 32767i16, 32767i16, -32768i16, 0i64, 0i64);

    let mut emit = |contours: &[Stroke], adv_in: f64| {
        let aw = js_round_i32(adv_in).clamp(0, 65535) as u16;
        if aw > adv_max { adv_max = aw; }
        if aw > 0 { sum_adv += aw as i64; cnt_adv += 1; }
        loca.u32(glyf.len() as u32);
        let info = encode_simple_glyph_with_scratch(&mut glyf, contours, &mut scratch);
        let lsb = if info.empty { 0 } else { info.x_min };
        hmtx.u16(aw); hmtx.i16(lsb);
        if !info.empty {
            any_non_empty = true;
            max_points = max_points.max(info.num_points); max_contours = max_contours.max(info.num_contours);
            x_min = x_min.min(info.x_min); y_min = y_min.min(info.y_min); x_max = x_max.max(info.x_max); y_max = y_max.max(info.y_max);
            let extent = (lsb as i32 + (info.x_max as i32 - info.x_min as i32)) as i16;
            let rsb = (aw as i32 - extent as i32) as i16;
            min_lsb = min_lsb.min(lsb); min_rsb = min_rsb.min(rsb); x_max_ext = x_max_ext.max(extent);
        }
    };

    emit(&make_notdef_contours(upm, ascender, descender), upm as f64);
    let (mut mapped, mut ur, mut cp1) = (Vec::with_capacity(by_cp.len()), [0u32; 4], 1u32);
    for (idx, (&cp, entry)) in by_cp.iter().enumerate() {
        mapped.push(MappedGlyph { cp, gid: (idx + 1) as u16 });
        record_unicode_range(cp, &mut ur, &mut cp1);
        let raw_contours = match &entry.contours {
            Some(c) => c.clone(),
            None => expand_glyph_strokes_for_codepoint(
                cp,
                entry.strokes.as_deref().unwrap_or(&[]),
                half_width,
                ascender as f64,
                entry.crowd_raw_bbox,
                entry.k1_count.unwrap_or(0.0),
            ),
        };
        if let Some(adv) = entry.advance_width.filter(|v| v.is_finite() && *v >= 0.0) {
            emit(&raw_contours, adv);
        } else {
            let (fitted, aw) = apply_optical_metrics(&raw_contours, cp, upm, ascender, descender);
            emit(&fitted, aw as f64);
        }
    }
    add_cjk_compat_aliases(&mut mapped, &mut ur, &mut cp1, opts.part_id.as_deref());
    loca.u32(glyf.len() as u32);
    if !any_non_empty { x_min = 0; y_min = 0; x_max = 0; y_max = 0; min_lsb = 0; min_rsb = 0; x_max_ext = 0; }

    let last_cp = mapped.last().map_or(0, |m| m.cp);
    let fixed = build_metric_tables(&FontMetricInputs {
        units_per_em: upm as u16, ascender: ascender as i16, descender: descender as i16, timestamp_ms,
        font_revision: parse_font_revision(opts.name.version.as_deref()), vendor_id, num_glyphs: num_glyphs as u16,
        max_points, max_contours, x_min, y_min, x_max, y_max, advance_width_max: adv_max, min_lsb, min_rsb,
        x_max_extent: x_max_ext, avg_char_width: if cnt_adv > 0 { js_round_i32(sum_adv as f64 / cnt_adv as f64) as i16 } else { upm as i16 },
        first_char_index: mapped.first().map_or(0, |m| m.cp.min(0xffff) as u16), last_char_index: last_cp.min(0xffff) as u16,
        unicode_range: ur, code_page_1: cp1,
    });
    let mut tables = vec![
        (*b"OS/2", fixed.os2), (*b"cmap", build_cmap_table(&mapped)), (*b"glyf", glyf.finish()),
        (*b"head", fixed.head), (*b"hhea", fixed.hhea), (*b"hmtx", hmtx.finish()),
        (*b"loca", loca.finish()), (*b"maxp", fixed.maxp), (*b"name", build_name_table(&opts.name)), (*b"post", fixed.post),
    ];
    if let Some(pairs) = opts.kerning_pairs.as_deref().filter(|p| !p.is_empty()) {
        let gid_by_cp: BTreeMap<u32, u16> = mapped.iter().map(|m| (m.cp, m.gid)).collect();
        let mut gid_pairs = Vec::with_capacity(pairs.len());
        for p in pairs {
            if let (Some(&left_gid), Some(&right_gid)) = (gid_by_cp.get(&p.left_cp), gid_by_cp.get(&p.right_cp)) {
                gid_pairs.push(GidKerningPair { left_gid, right_gid, value: p.value });
            }
        }
        if let Some(kern_bytes) = build_kern_table(&gid_pairs) {
            tables.push((*b"kern", kern_bytes));
        }
    }
    Ok(pack_sfnt(&tables))
}

fn expand_glyph_strokes_for_codepoint(
    cp: u32,
    strokes: &[Stroke],
    half_width: f64,
    ascender: f64,
    crowd_raw_bbox: Option<EmBox>,
    k1_count: f64,
) -> Vec<Stroke> {
    if strokes.is_empty() {
        return Vec::new();
    }
    if let Some(em_box) = resolve_glyph_em_box(cp, crowd_raw_bbox, k1_count) {
        let projected = project_strokes_to_em_box(strokes, em_box);
        let eff_hw = half_width * em_box_optical_stroke_scale(Some(em_box));
        expand_glyph_strokes(&projected, eff_hw, ascender)
    } else {
        expand_glyph_strokes(strokes, half_width, ascender)
    }
}

/// Fast single-glyph encoder for streaming R2 multipart cron builds (`StreamingFontPartBuilder`).
pub fn encode_streaming_glyph(cp: u32, strokes: &[Stroke], simplify_tol: Option<f64>) -> StreamingGlyphResult {
    encode_streaming_glyph_with_box(cp, strokes, simplify_tol, None, 0.0)
}

pub fn encode_streaming_glyph_with_box(
    cp: u32,
    strokes: &[Stroke],
    simplify_tol: Option<f64>,
    crowd_raw_bbox: Option<EmBox>,
    k1_count: f64,
) -> StreamingGlyphResult {
    let owned_simplified: Vec<Stroke>;
    let src: &[Stroke] = if let Some(tol) = simplify_tol {
        owned_simplified = strokes.iter().filter(|s| !s.is_empty()).map(|s| {
            simplify(s, tol).into_iter().map(|[x, y]| [js_round(x), js_round(y)]).collect()
        }).collect();
        &owned_simplified
    } else {
        strokes
    };
    let raw = expand_glyph_strokes_for_codepoint(cp, src, DEFAULT_HALF_WIDTH, FONT_ASCENDER as f64, crowd_raw_bbox, k1_count);
    let (fitted, aw) = apply_optical_metrics(&raw, cp, FONT_UNITS_PER_EM, FONT_ASCENDER, FONT_DESCENDER);
    let mut glyf = SfntWriter::with_capacity(512);
    let info = encode_simple_glyph(&mut glyf, &fitted);
    StreamingGlyphResult {
        empty: info.empty, x_min: info.x_min, y_min: info.y_min, x_max: info.x_max, y_max: info.y_max,
        num_points: info.num_points, num_contours: info.num_contours,
        advance_width: aw.clamp(0, 65535) as u16, lsb: if info.empty { 0 } else { info.x_min },
        glyf_bytes: glyf.finish(),
    }
}

/// High-throughput zero-JSON-float binary decoder + `.ttf` builder for multi-thousand-glyph batches.
/// Wire format: `[optsJsonLen:u32LE][optsJson][entryCount:u32LE]` followed by entries:
/// `[cp:u32LE][flags:u8 (1=adv, 2=contours, 4=crowdBox)][adv?:f64LE][crowdBox?:4*f64LE + k1:f64LE][strokeCount:u32LE]([ptCount:u32LE][x,y:f64LE*])`.
pub fn build_true_type_font_from_bin(raw: &[u8]) -> Result<Vec<u8>, String> {
    let mut pos = 0usize;
    let take = |p: &mut usize, n: usize| -> Result<&[u8], String> {
        let end = p.checked_add(n).ok_or_else(|| "binary TTF input overflow".to_string())?;
        if end > raw.len() { return Err("unexpected EOF in binary TTF input".into()); }
        let s = &raw[*p..end];
        *p = end;
        Ok(s)
    };
    let read_u32 = |p: &mut usize| -> Result<u32, String> {
        Ok(u32::from_le_bytes(take(p, 4)?.try_into().unwrap()))
    };
    let read_f64 = |p: &mut usize| -> Result<f64, String> {
        Ok(f64::from_le_bytes(take(p, 8)?.try_into().unwrap()))
    };

    let opts_len = read_u32(&mut pos)? as usize;
    let opts_bytes = take(&mut pos, opts_len)?;
    let opts: FontBuildOptions = if opts_len == 0 {
        FontBuildOptions::default()
    } else {
        serde_json::from_slice(opts_bytes).map_err(|e| format!("opts JSON error: {e}"))?
    };
    let count = read_u32(&mut pos)? as usize;
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let cp = read_u32(&mut pos)?;
        let flags = take(&mut pos, 1)?[0];
        let advance_width = if flags & 1 != 0 { Some(read_f64(&mut pos)?) } else { None };
        let (crowd_raw_bbox, k1_count) = if flags & 4 != 0 {
            let b = [read_f64(&mut pos)?, read_f64(&mut pos)?, read_f64(&mut pos)?, read_f64(&mut pos)?];
            let k1 = read_f64(&mut pos)?;
            (Some(b), Some(k1))
        } else {
            (None, None)
        };
        let sc = read_u32(&mut pos)? as usize;
        let mut lines = Vec::with_capacity(sc);
        for _ in 0..sc {
            let pts = read_u32(&mut pos)? as usize;
            let mut line = Vec::with_capacity(pts);
            for _ in 0..pts { line.push([read_f64(&mut pos)?, read_f64(&mut pos)?]); }
            lines.push(line);
        }
        let (strokes, contours) = if flags & 2 != 0 { (None, Some(lines)) } else { (Some(lines), None) };
        entries.push(FontGlyphEntry { char: None, codepoint: Some(cp), strokes, contours, advance_width, crowd_raw_bbox, k1_count });
    }
    build_true_type_font(&entries, &opts)
}
