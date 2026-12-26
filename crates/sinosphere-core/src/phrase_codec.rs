//! 100% bit-exact `'K2'` binary phrase metadata codec matching `src/lib/domain/phraseCodec.ts`.

use crate::binary::{ByteReader, ByteWriter, CodecError};
use crate::meta_codec::encode::{
    lookup_index, normalize_cf_country, write_delta1_rle, write_delta2_rle, write_mask,
};
use crate::meta_codec::{format_bbox_tenths, read_delta1_rle, read_delta2_rle, LANGS, OS_LIST, POINTERS};
use crate::stroke_codec::q10;
use serde::{Deserialize, Serialize};

pub const PHRASE_META_MAGIC_0: u8 = 0x4b; // 'K'
pub const PHRASE_META_MAGIC_1: u8 = 0x32; // '2'

const FLAG_RAW_BBOX: u8 = 0x01;
const FLAG_DURATION: u8 = 0x02;
const FLAG_EDITS: u8 = 0x04;
const FLAG_COUNTRY: u8 = 0x08;
const FLAG_DT: u8 = 0x10;
const FLAG_PRESSURE: u8 = 0x20;
const FLAG_TILT: u8 = 0x40;
const FLAG_VERTICAL: u8 = 0x80;

const MAX_DUR: i64 = 600_000;
const MAX_DT: i64 = 60_000;
const MAX_STROKES_DEC: usize = 1024;
const MAX_PTS_DEC: usize = 4096;
const MAX_TOTAL_DEC: usize = 65_536;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhraseMeta {
    pub dir: String,
    pub pointer_type: String,
    pub canvas_w: u16,
    pub canvas_h: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_bbox: Option<[f64; 4]>,
    #[serde(default)]
    pub stroke_gaps_ms: Vec<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dt: Option<Vec<Vec<u32>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pressure: Option<Vec<Vec<i32>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilt_x: Option<Vec<Vec<i32>>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilt_y: Option<Vec<Vec<i32>>>,
    #[serde(default)]
    pub undo_count: u32,
    #[serde(default)]
    pub clear_count: u32,
    #[serde(default)]
    pub duration_ms: u32,
    #[serde(default)]
    pub os_family: String,
    #[serde(default)]
    pub ui_lang: String,
    #[serde(default)]
    pub cf_country: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DecodedPhraseMetaColumns {
    pub pointer_type: Option<String>,
    pub canvas_w: Option<i32>,
    pub canvas_h: Option<i32>,
    pub raw_bbox_json: Option<String>,
    pub duration_ms: Option<i32>,
    pub undo_count: Option<i32>,
    pub clear_count: Option<i32>,
    pub cf_country: Option<String>,
    pub ui_lang: Option<String>,
    pub os_family: Option<String>,
    pub stroke_gaps_json: Option<String>,
    pub dt_json: Option<String>,
    pub pressure_json: Option<String>,
}

pub fn encode_k2_phrase_meta(meta: &PhraseMeta) -> Vec<u8> {
    let valid_bbox = meta.raw_bbox.filter(|b| b.iter().all(|v| v.is_finite()));
    let (dur, undo, clear) = ((meta.duration_ms as i64).clamp(0, MAX_DUR) as u32, meta.undo_count.min(255), meta.clear_count.min(255));
    let country = normalize_cf_country(&meta.cf_country);
    let dt = meta.dt.as_deref().filter(|a| !a.is_empty());
    let p_arr = meta.pressure.as_deref().filter(|a| a.iter().any(|s| !s.is_empty()));
    let t_arr = match (meta.tilt_x.as_deref(), meta.tilt_y.as_deref()) {
        (Some(tx), Some(ty)) if tx.len() == ty.len() && tx.iter().zip(ty).any(|(a, b)| !a.is_empty() && a.len() == b.len()) => Some((tx, ty)),
        _ => None,
    };
    let flags = (if valid_bbox.is_some() { FLAG_RAW_BBOX } else { 0 })
        | (if dur > 0 { FLAG_DURATION } else { 0 }) | (if undo > 0 || clear > 0 { FLAG_EDITS } else { 0 })
        | (if country.is_some() { FLAG_COUNTRY } else { 0 }) | (if dt.is_some() { FLAG_DT } else { 0 })
        | (if p_arr.is_some() { FLAG_PRESSURE } else { 0 }) | (if t_arr.is_some() { FLAG_TILT } else { 0 })
        | (if meta.dir == "v" { FLAG_VERTICAL } else { 0 });

    let mut w = ByteWriter::with_capacity(64 + meta.stroke_gaps_ms.len() * 4);
    w.byte(PHRASE_META_MAGIC_0); w.byte(PHRASE_META_MAGIC_1); w.byte(flags);
    w.byte((lookup_index(&POINTERS, &meta.pointer_type) & 3) | ((lookup_index(&LANGS, &meta.ui_lang) & 15) << 2));
    w.byte(lookup_index(&OS_LIST, &meta.os_family) & 15);
    w.u16_le(meta.canvas_w); w.u16_le(meta.canvas_h);

    if let Some(b) = valid_bbox {
        let (qx0, qy0) = (q10(b[0].min(b[2])), q10(b[1].min(b[3])));
        w.var_sint(qx0); w.var_sint(qy0);
        w.var_uint(q10(b[0].max(b[2])).wrapping_sub(qx0) as u32);
        w.var_uint(q10(b[1].max(b[3])).wrapping_sub(qy0) as u32);
    }
    if flags & FLAG_DURATION != 0 { w.var_uint(dur); }
    if flags & FLAG_EDITS != 0 { w.var_uint(undo); w.var_uint(clear); }
    if let Some([c0, c1]) = country { w.byte(c0); w.byte(c1); }

    w.var_uint(meta.stroke_gaps_ms.len() as u32);
    for &g in &meta.stroke_gaps_ms { w.var_uint((g as i64).clamp(0, MAX_DUR) as u32); }

    if let Some(rows) = dt {
        w.var_uint(rows.len() as u32);
        for row in rows {
            w.var_uint(row.len() as u32);
            for &v in row.iter().skip(1) { w.var_uint((v as i64).clamp(0, MAX_DT) as u32); }
        }
    }
    if let Some(rows) = p_arr {
        w.var_uint(rows.len() as u32);
        let mask: Vec<bool> = rows.iter().map(|r| !r.is_empty()).collect();
        write_mask(&mut w, &mask);
        for (s, row) in rows.iter().enumerate() {
            if !mask[s] { continue; }
            w.var_uint(row.len() as u32);
            let vals: Vec<i32> = row.iter().map(|&v| v.clamp(0, 1000)).collect();
            write_delta2_rle(&mut w, &vals);
        }
    }
    if let Some((tx, ty)) = t_arr {
        w.var_uint(tx.len() as u32);
        let mask: Vec<bool> = tx.iter().zip(ty).map(|(a, b)| !a.is_empty() && a.len() == b.len()).collect();
        write_mask(&mut w, &mask);
        for s in 0..tx.len() {
            if !mask[s] { continue; }
            w.var_uint(tx[s].len() as u32);
            let vx: Vec<i32> = tx[s].iter().map(|&v| v.clamp(-90, 90)).collect();
            let vy: Vec<i32> = ty[s].iter().map(|&v| v.clamp(-90, 90)).collect();
            write_delta1_rle(&mut w, &vx); write_delta1_rle(&mut w, &vy);
        }
    }
    w.finish()
}

pub fn decode_k2_phrase_meta(bytes: &[u8]) -> Result<(PhraseMeta, Option<[i64; 4]>), CodecError> {
    if bytes.len() < 9 || bytes[0] != PHRASE_META_MAGIC_0 || bytes[1] != PHRASE_META_MAGIC_1 {
        return Err(CodecError::InvalidMagic);
    }
    let mut r = ByteReader::new(bytes, 2);
    let (flags, p0, p1) = (r.read_byte()?, r.read_byte()?, r.read_byte()?);
    let (canvas_w, canvas_h) = (r.read_u16_le()?, r.read_u16_le()?);
    let raw_bbox_q10 = if flags & FLAG_RAW_BBOX != 0 {
        let (x0, y0) = (r.read_var_sint()? as i64, r.read_var_sint()? as i64);
        let (dx, dy) = (r.read_var_uint()? as i64, r.read_var_uint()? as i64);
        Some([x0, y0, x0 + dx, y0 + dy])
    } else { None };
    let duration_ms = if flags & FLAG_DURATION != 0 { r.read_var_uint()? } else { 0 };
    let (undo_count, clear_count) = if flags & FLAG_EDITS != 0 { (r.read_var_uint()?, r.read_var_uint()?) } else { (0, 0) };
    let cf_country = if flags & FLAG_COUNTRY != 0 {
        let (c0, c1) = (r.read_byte()?, r.read_byte()?);
        if c0.is_ascii_uppercase() && c1.is_ascii_uppercase() { String::from_utf8(vec![c0, c1]).unwrap() } else { String::new() }
    } else { String::new() };

    let gap_count = r.read_var_uint()? as usize;
    if gap_count > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("k2_gap", gap_count)); }
    let mut stroke_gaps_ms = Vec::with_capacity(gap_count);
    for _ in 0..gap_count { stroke_gaps_ms.push(r.read_var_uint()?); }

    let dt = if flags & FLAG_DT != 0 {
        let sc = r.read_var_uint()? as usize;
        if sc > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("k2_dt_stroke", sc)); }
        let (mut rows, mut total) = (Vec::with_capacity(sc), 0usize);
        for _ in 0..sc {
            let n = r.read_var_uint()? as usize;
            total = total.saturating_add(n);
            if n > MAX_PTS_DEC || total > MAX_TOTAL_DEC { return Err(CodecError::LimitExceeded("k2_dt_point", total)); }
            let mut row = Vec::with_capacity(n);
            if n > 0 { row.push(0); for _ in 1..n { row.push(r.read_var_uint()?); } }
            rows.push(row);
        }
        Some(rows)
    } else { None };

    let pressure = if flags & FLAG_PRESSURE != 0 {
        let sc = r.read_var_uint()? as usize;
        if sc > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("k2_p_stroke", sc)); }
        let mask = r.read_slice((sc + 7) >> 3)?.to_vec();
        let (mut rows, mut total) = (Vec::with_capacity(sc), 0usize);
        for s in 0..sc {
            if (mask[s >> 3] & (1 << (s & 7))) == 0 { rows.push(Vec::new()); continue; }
            let n = r.read_var_uint()? as usize;
            total = total.saturating_add(n);
            if n > MAX_PTS_DEC || total > MAX_TOTAL_DEC { return Err(CodecError::LimitExceeded("k2_p_point", total)); }
            rows.push(read_delta2_rle(&mut r, n)?);
        }
        Some(rows)
    } else { None };

    let (tilt_x, tilt_y) = if flags & FLAG_TILT != 0 {
        let sc = r.read_var_uint()? as usize;
        if sc > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("k2_t_stroke", sc)); }
        let mask = r.read_slice((sc + 7) >> 3)?.to_vec();
        let (mut tx, mut ty, mut total) = (Vec::with_capacity(sc), Vec::with_capacity(sc), 0usize);
        for s in 0..sc {
            if (mask[s >> 3] & (1 << (s & 7))) == 0 { tx.push(Vec::new()); ty.push(Vec::new()); continue; }
            let n = r.read_var_uint()? as usize;
            total = total.saturating_add(n);
            if n > MAX_PTS_DEC || total > MAX_TOTAL_DEC { return Err(CodecError::LimitExceeded("k2_t_point", total)); }
            tx.push(read_delta1_rle(&mut r, n)?); ty.push(read_delta1_rle(&mut r, n)?);
        }
        (Some(tx), Some(ty))
    } else { (None, None) };

    let from_q10 = |q: i64| if q == 0 { 0.0 } else { (q as f64) / 10.0 };
    Ok((PhraseMeta {
        dir: if flags & FLAG_VERTICAL != 0 { "v" } else { "h" }.to_string(),
        pointer_type: (*POINTERS.get((p0 & 3) as usize).unwrap_or(&"unknown")).to_string(),
        canvas_w, canvas_h,
        raw_bbox: raw_bbox_q10.map(|b| [from_q10(b[0]), from_q10(b[1]), from_q10(b[2]), from_q10(b[3])]),
        stroke_gaps_ms, dt, pressure, tilt_x, tilt_y, undo_count, clear_count, duration_ms,
        os_family: (*OS_LIST.get((p1 & 15) as usize).unwrap_or(&"unknown")).to_string(),
        ui_lang: (*LANGS.get(((p0 >> 2) & 15) as usize).unwrap_or(&"unknown")).to_string(),
        cf_country,
    }, raw_bbox_q10))
}

pub fn decode_k2_columns(bytes: &[u8]) -> Option<DecodedPhraseMetaColumns> {
    let (meta, bbox_q10) = decode_k2_phrase_meta(bytes).ok()?;
    Some(DecodedPhraseMetaColumns {
        pointer_type: Some(meta.pointer_type), canvas_w: Some(meta.canvas_w as i32), canvas_h: Some(meta.canvas_h as i32),
        raw_bbox_json: bbox_q10.map(format_bbox_tenths),
        duration_ms: if meta.duration_ms > 0 { Some(meta.duration_ms as i32) } else { None },
        undo_count: Some(meta.undo_count as i32), clear_count: Some(meta.clear_count as i32),
        cf_country: if meta.cf_country.is_empty() { None } else { Some(meta.cf_country) },
        ui_lang: Some(meta.ui_lang), os_family: Some(meta.os_family),
        stroke_gaps_json: serde_json::to_string(&meta.stroke_gaps_ms).ok(),
        dt_json: meta.dt.as_ref().and_then(|v| serde_json::to_string(v).ok()),
        pressure_json: meta.pressure.as_ref().and_then(|v| serde_json::to_string(v).ok()),
    })
}
