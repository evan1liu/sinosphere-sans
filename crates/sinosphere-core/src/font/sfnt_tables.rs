//! OpenType / TrueType `cmap`, `name`, `head`, `hhea`, `maxp`, `OS/2`, `post` table encoders.

use super::sfnt::SfntWriter;
use crate::binary::js_round_i32;
use serde::Deserialize;

const MAC_EPOCH_SEC: i64 = 2_082_844_800;

#[derive(Debug, Clone, Copy)]
pub struct MappedGlyph {
    pub cp: u32,
    pub gid: u16,
}

#[derive(Debug, Clone, Copy)]
pub struct GidKerningPair {
    pub left_gid: u16,
    pub right_gid: u16,
    pub value: f64,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FontNameOptions {
    pub family_name: Option<String>,
    pub subfamily_name: Option<String>,
    pub full_name: Option<String>,
    pub version: Option<String>,
    pub vendor_id: Option<String>,
    pub url: Option<String>,
    pub copyright: Option<String>,
    pub manufacturer: Option<String>,
    pub designer: Option<String>,
    pub description: Option<String>,
    pub license: Option<String>,
    pub license_url: Option<String>,
}

pub struct FontMetricInputs<'a> {
    pub units_per_em: u16,
    pub ascender: i16,
    pub descender: i16,
    pub timestamp_ms: f64,
    pub font_revision: u32,
    pub vendor_id: &'a str,
    pub num_glyphs: u16,
    pub max_points: u16,
    pub max_contours: u16,
    pub x_min: i16,
    pub y_min: i16,
    pub x_max: i16,
    pub y_max: i16,
    pub advance_width_max: u16,
    pub min_lsb: i16,
    pub min_rsb: i16,
    pub x_max_extent: i16,
    pub avg_char_width: i16,
    pub first_char_index: u16,
    pub last_char_index: u16,
    pub unicode_range: [u32; 4],
    pub code_page_1: u32,
}

struct CmapRun {
    start: u16,
    end: u16,
    start_gid: u16,
    gids: Option<Vec<u16>>,
    sentinel: bool,
}

pub fn build_cmap_table(mapped_glyphs: &[MappedGlyph]) -> Vec<u8> {
    let mut runs: Vec<CmapRun> = Vec::new();
    for &MappedGlyph { cp, gid } in mapped_glyphs {
        if cp > 0xfffe { break; }
        let c16 = cp as u16;
        if let Some(prev) = runs.last_mut() {
            if cp == prev.end as u32 + 1 && gid as u32 == prev.start_gid as u32 + (prev.end - prev.start) as u32 + 1 {
                prev.end = c16;
                continue;
            }
        }
        runs.push(CmapRun { start: c16, end: c16, start_gid: gid, gids: None, sentinel: false });
    }
    let est = |ls: &[CmapRun]| -> usize {
        16 + (ls.len() + 1) * 8 + ls.iter().map(|r| r.gids.as_ref().map_or(0, |g| g.len() * 2)).sum::<usize>()
    };
    let mut gap = 1u32;
    while est(&runs) > 65535 && gap <= 4096 {
        let mut merged: Vec<CmapRun> = Vec::new();
        for cur in runs {
            if let Some(p) = merged.last_mut() {
                if (cur.start as u32).saturating_sub(p.end as u32 + 1) <= gap {
                    let gids = p.gids.get_or_insert_with(|| (0..=(p.end - p.start)).map(|k| p.start_gid + k).collect());
                    for _ in (p.end as u32 + 1)..(cur.start as u32) { gids.push(0); }
                    if let Some(cg) = cur.gids { gids.extend(cg); } else {
                        for k in 0..=(cur.end - cur.start) { gids.push(cur.start_gid + k); }
                    }
                    p.end = cur.end;
                    continue;
                }
            }
            merged.push(cur);
        }
        runs = merged;
        gap *= 2;
    }
    runs.push(CmapRun { start: 0xffff, end: 0xffff, start_gid: 0, gids: None, sentinel: true });

    let seg_count = runs.len();
    let (mut max_pow2, mut entry_sel) = (1usize, 0u16);
    while max_pow2 * 2 <= seg_count { max_pow2 *= 2; entry_sel += 1; }
    let mut glyph_id_array: Vec<u16> = Vec::new();
    let mut id_deltas: Vec<i16> = vec![0; seg_count];
    let mut id_ranges: Vec<u16> = vec![0; seg_count];
    for (i, r) in runs.iter().enumerate() {
        if r.sentinel { id_deltas[i] = 1; } else if let Some(ref gids) = r.gids {
            id_ranges[i] = ((seg_count - i) * 2 + glyph_id_array.len() * 2) as u16;
            glyph_id_array.extend_from_slice(gids);
        } else {
            id_deltas[i] = (r.start_gid as i32 - r.start as i32) as i16;
        }
    }
    let f4_len = (16 + seg_count * 8 + glyph_id_array.len() * 2) as u16;
    let mut f4 = SfntWriter::with_capacity(f4_len as usize);
    f4.u16s(&[4, f4_len, 0, (seg_count * 2) as u16, (max_pow2 * 2) as u16, entry_sel, ((seg_count - max_pow2) * 2) as u16]);
    for r in &runs { f4.u16(r.end); }
    f4.u16(0);
    for r in &runs { f4.u16(r.start); }
    for &d in &id_deltas { f4.i16(d); }
    for &ro in &id_ranges { f4.u16(ro); }
    f4.u16s(&glyph_id_array);
    let f4_bytes = f4.finish();

    let mut groups: Vec<(u32, u32, u32)> = Vec::new();
    for &MappedGlyph { cp, gid } in mapped_glyphs {
        if let Some(prev) = groups.last_mut() {
            if cp == prev.1 + 1 && gid as u32 == prev.2 + (prev.1 - prev.0) + 1 { prev.1 = cp; continue; }
        }
        groups.push((cp, cp, gid as u32));
    }
    let f12_len = (16 + groups.len() * 12) as u32;
    let mut f12 = SfntWriter::with_capacity(f12_len as usize);
    f12.u16s(&[12, 0]);
    f12.u32(f12_len); f12.u32(0); f12.u32(groups.len() as u32);
    for (s, e, sg) in groups { f12.u32(s); f12.u32(e); f12.u32(sg); }
    let f12_bytes = f12.finish();

    let f4_off = 36u32;
    let f4_pad = (4 - (f4_bytes.len() & 3)) & 3;
    let f12_off = f4_off + f4_bytes.len() as u32 + f4_pad as u32;
    let mut w = SfntWriter::with_capacity(f12_off as usize + f12_bytes.len());
    w.u16s(&[0, 4]);
    for (pid, eid, off) in [(0u16, 3u16, f4_off), (0, 4, f12_off), (3, 1, f4_off), (3, 10, f12_off)] {
        w.u16(pid); w.u16(eid); w.u32(off);
    }
    w.bytes(&f4_bytes);
    for _ in 0..f4_pad { w.u8(0); }
    w.bytes(&f12_bytes);
    w.finish()
}

pub fn build_name_table(opts: &FontNameOptions) -> Vec<u8> {
    let family = opts.family_name.as_deref().filter(|s| !s.is_empty()).unwrap_or("Sinosphere Sans");
    let subfamily = opts.subfamily_name.as_deref().filter(|s| !s.is_empty()).unwrap_or("Regular");
    let default_full = if subfamily == "Regular" { family.to_string() } else { format!("{family} {subfamily}") };
    let full_name = opts.full_name.as_deref().filter(|s| !s.is_empty()).unwrap_or(&default_full);
    let raw_ver = opts.version.as_deref().filter(|s| !s.is_empty()).unwrap_or("Version 1.000");
    let version = if raw_ver.starts_with("Version ") { raw_ver.to_string() } else { format!("Version {raw_ver}") };
    let ps_raw: String = format!("{family}-{subfamily}").chars().filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-').collect();
    let ps_name: String = (if ps_raw.is_empty() { "SinosphereSans-Regular" } else { &ps_raw }).chars().take(63).collect();
    let mut vid = opts.vendor_id.as_deref().filter(|s| !s.is_empty()).unwrap_or("SINO").to_string();
    while vid.len() < 4 { vid.push(' '); }
    let vendor_id = &vid[..4];
    let url = opts.url.as_deref().filter(|s| !s.is_empty()).unwrap_or("https://sinosphere-sans.com");
    let ver_short = version.strip_prefix("Version").map(str::trim_start).unwrap_or(&version);
    let unique_id = format!("{ver_short};{vendor_id};{ps_name}");
    let entries: [(u16, &str); 14] = [
        (0, opts.copyright.as_deref().filter(|s| !s.is_empty()).unwrap_or("CC0 1.0 Universal - Sinosphere Sans Community Contributors")),
        (1, family), (2, subfamily), (3, &unique_id), (4, full_name), (5, &version), (6, &ps_name),
        (8, opts.manufacturer.as_deref().filter(|s| !s.is_empty()).unwrap_or("Sinosphere Sans Community")),
        (9, opts.designer.as_deref().filter(|s| !s.is_empty()).unwrap_or("Sinosphere Sans Community Contributors")),
        (10, opts.description.as_deref().filter(|s| !s.is_empty()).unwrap_or("Crowdsourced East Asian typeface unifying averaged CJKV shapes across Taiwan, Hong Kong, China, Japan, and Korea.")),
        (11, url), (12, url),
        (13, opts.license.as_deref().filter(|s| !s.is_empty()).unwrap_or("CC0 1.0 Universal (Public Domain)")),
        (14, opts.license_url.as_deref().filter(|s| !s.is_empty()).unwrap_or("https://creativecommons.org/publicdomain/zero/1.0/")),
    ];

    let (mut recs, mut chunks, mut off) = (Vec::<[u16; 6]>::new(), Vec::<Vec<u8>>::new(), 0usize);
    for (id, txt) in entries {
        let b: Vec<u8> = txt.encode_utf16().map(|u| if (0x20..=0x7e).contains(&u) { u as u8 } else if u == 0x2014 { 0x2d } else { 0x3f }).collect();
        recs.push([1, 0, 0, id, b.len() as u16, off as u16]);
        off += b.len();
        chunks.push(b);
    }
    for (id, txt) in entries {
        let mut b = Vec::with_capacity(txt.len() * 2);
        for u in txt.encode_utf16() { b.push((u >> 8) as u8); b.push((u & 0xff) as u8); }
        recs.push([3, 1, 0x0409, id, b.len() as u16, off as u16]);
        off += b.len();
        chunks.push(b);
    }
    let mut w = SfntWriter::with_capacity(6 + recs.len() * 12 + off);
    w.u16s(&[0, recs.len() as u16, (6 + recs.len() * 12) as u16]);
    for r in recs { w.u16s(&r); }
    for c in chunks { w.bytes(&c); }
    w.finish()
}

pub struct MetricTables {
    pub head: Vec<u8>,
    pub hhea: Vec<u8>,
    pub maxp: Vec<u8>,
    pub os2: Vec<u8>,
    pub post: Vec<u8>,
}

pub fn build_metric_tables(m: &FontMetricInputs<'_>) -> MetricTables {
    let sf = m.units_per_em as f64 / 1000.0;
    let mac_sec = (m.timestamp_ms / 1000.0).floor() as i64 + MAC_EPOCH_SEC;
    let (mac_hi, mac_lo) = ((mac_sec >> 32) as u32, mac_sec as u32);

    let mut head = SfntWriter::with_capacity(54);
    head.u16s(&[1, 0]); head.u32(m.font_revision); head.u32(0); head.u32(0x5f0f_3cf5); head.u16s(&[0x000b, m.units_per_em]);
    head.u32(mac_hi); head.u32(mac_lo); head.u32(mac_hi); head.u32(mac_lo);
    head.i16(m.x_min); head.i16(m.y_min); head.i16(m.x_max); head.i16(m.y_max); head.u16s(&[0, 8, 2, 1, 0]);

    let mut hhea = SfntWriter::with_capacity(36);
    hhea.u16s(&[1, 0]); hhea.i16(m.ascender); hhea.i16(m.descender); hhea.u16(0); hhea.u16(m.advance_width_max);
    hhea.i16(m.min_lsb); hhea.i16(m.min_rsb); hhea.i16(m.x_max_extent); hhea.u16s(&[1, 0, 0, 0, 0, 0, 0, 0, m.num_glyphs]);

    let mut maxp = SfntWriter::with_capacity(32);
    maxp.u32(0x0001_0000); maxp.u16s(&[m.num_glyphs, m.max_points, m.max_contours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);

    let r16 = |v: f64| js_round_i32(v) as u16;
    let mut os2 = SfntWriter::with_capacity(96);
    os2.u16s(&[4, m.avg_char_width as u16, 400, 5, 0, r16(650.0 * sf), r16(600.0 * sf), 0, r16(75.0 * sf),
        r16(650.0 * sf), r16(600.0 * sf), 0, r16(350.0 * sf), r16(50.0 * sf), r16(300.0 * sf), 0]);
    os2.bytes(&[2, 11, 5, 3, 2, 2, 2, 2, 2, 4]);
    for u in m.unicode_range { os2.u32(u); }
    os2.tag(m.vendor_id);
    let win_asc = (m.ascender as i32).max(m.y_max as i32).max(0) as u16;
    let win_desc = (-(m.descender as i32)).max(-(m.y_min as i32)).max(0) as u16;
    os2.u16s(&[0x00c0, m.first_char_index, m.last_char_index, m.ascender as u16, m.descender as u16, 0, win_asc, win_desc]);
    os2.u32(m.code_page_1); os2.u32(0);
    os2.u16s(&[r16(500.0 * sf), r16(750.0 * sf), 0, 0x0020, 0]);

    let mut post = SfntWriter::with_capacity(32);
    post.u32(0x0003_0000); post.u32(0); post.i16(js_round_i32(-100.0 * sf) as i16); post.i16(js_round_i32(50.0 * sf) as i16);
    for _ in 0..5 { post.u32(0); }

    MetricTables { head: head.finish(), hhea: hhea.finish(), maxp: maxp.finish(), os2: os2.finish(), post: post.finish() }
}

/// Build OpenType TrueType `kern` table v0 with 1 Format 0 horizontal subtable (`0x0001`).
/// Matches `buildKernTable` in `src/lib/domain/sfntTables.ts` byte-for-byte.
pub fn build_kern_table(pairs: &[GidKerningPair]) -> Option<Vec<u8>> {
    if pairs.is_empty() {
        return None;
    }
    let mut dedup: std::collections::BTreeMap<u32, i16> = std::collections::BTreeMap::new();
    for p in pairs {
        if !p.value.is_finite() {
            continue;
        }
        let val = js_round_i32(p.value).clamp(-32768, 32767) as i16;
        if val == 0 {
            continue;
        }
        let key = ((p.left_gid as u32) << 16) | (p.right_gid as u32);
        dedup.insert(key, val);
    }
    if dedup.is_empty() {
        return None;
    }

    let n_pairs = dedup.len().min(10920) as u16;
    let (mut max_pow2, mut entry_selector) = (1u16, 0u16);
    while max_pow2 * 2 <= n_pairs {
        max_pow2 *= 2;
        entry_selector += 1;
    }
    let search_range = max_pow2 * 6;
    let range_shift = n_pairs * 6 - search_range;
    let subtable_len = 14 + n_pairs * 6;

    let mut w = SfntWriter::with_capacity(4 + subtable_len as usize);
    w.u16s(&[0, 1]);
    w.u16s(&[0, subtable_len, 0x0001]);
    w.u16s(&[n_pairs, search_range, entry_selector, range_shift]);
    for (&key, &val) in dedup.iter().take(n_pairs as usize) {
        w.u16((key >> 16) as u16);
        w.u16((key & 0xffff) as u16);
        w.i16(val);
    }
    Some(w.finish())
}
