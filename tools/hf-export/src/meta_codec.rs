//! 100% bit-exact decoder for Sinosphere Sans `'K1'` binary drawing telemetry
//! metadata (`meta_blob`), matching `src/lib/domain/drawingMetaCodec.ts`.

use crate::binary::{ByteReader, CodecError};
use serde::Serialize;
use std::fmt::Write as _;

pub const DRAWING_META_MAGIC_0: u8 = 0x4b; // 'K'
pub const DRAWING_META_MAGIC_1: u8 = 0x31; // '1'

const FLAG_RAW_BBOX: u8 = 0x01;
const FLAG_CANVAS: u8 = 0x02;
const FLAG_DURATION: u8 = 0x04;
const FLAG_COUNTRY: u8 = 0x08;
const FLAG_TIMING: u8 = 0x10;
const FLAG_PRESSURE: u8 = 0x20;
const FLAG_TILT: u8 = 0x40;
const FLAG_EDITS: u8 = 0x80;

const POINTERS: [&str; 4] = ["unknown", "mouse", "touch", "pen"];
const SURFACES: [&str; 4] = ["unknown", "session", "quick_draw", "letter"];
const LANGS: [&str; 6] = ["unknown", "en", "zh-CN", "zh-TW", "ja", "ko"];
const OS_LIST: [&str; 8] = ["unknown", "ios", "ipados", "android", "macos", "windows", "linux", "chromeos"];
const MAX_STROKES_DEC: usize = 1024;
const MAX_PTS_DEC: usize = 4096;
const MAX_TOTAL_DEC: usize = 65_536;
const RLE_SHORT_MAX: u32 = 16;

/// Flat nullable columns emitted to `drawings-*.parquet` (all `None` for legacy/NULL rows).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DecodedDrawingMeta {
    pub pointer_type: Option<String>,
    pub surface: Option<String>,
    pub raw_bbox_json: Option<String>,
    pub draw_duration_ms: Option<i32>,
    pub undo_count: Option<i32>,
    pub clear_count: Option<i32>,
    pub cf_country: Option<String>,
    pub ui_lang: Option<String>,
    pub os_family: Option<String>,
    pub dt_json: Option<String>,
    pub pressure_json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StrokeTiming {
    pub gap_ms: u32,
    pub dt: Vec<u32>,
    pub pressure: Option<Vec<i32>>,
    pub tilt_x: Option<Vec<i32>>,
    pub tilt_y: Option<Vec<i32>>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawDrawingMeta {
    pub pointer_type: String,
    pub surface: String,
    pub raw_bbox: Option<[i64; 4]>,
    pub canvas_css_w: u16,
    pub dpr10: u8,
    pub draw_duration_ms: Option<u32>,
    pub undo_count: u32,
    pub clear_count: u32,
    pub cf_country: Option<String>,
    pub ui_lang: String,
    pub os_family: String,
    pub strokes_timing: Vec<StrokeTiming>,
}

#[derive(Serialize)]
struct DtEntry<'a> {
    g: u32,
    dt: &'a [u32],
}

fn read_signed_rle(r: &mut ByteReader<'_>, n: usize) -> Result<Vec<i32>, CodecError> {
    let mut out = Vec::with_capacity(n);
    while out.len() < n {
        let code = r.read_var_uint()?;
        if code < RLE_SHORT_MAX {
            let run = (code + 1) as usize;
            if out.len() + run > n { return Err(CodecError::InvalidData("invalid K1 RLE run".into())); }
            out.extend(std::iter::repeat_n(0, run));
        } else if code == RLE_SHORT_MAX {
            let run = (RLE_SHORT_MAX as usize) + 1 + (r.read_var_uint()? as usize);
            if run > n - out.len() { return Err(CodecError::InvalidData("invalid K1 RLE run".into())); }
            out.extend(std::iter::repeat_n(0, run));
        } else {
            let zz = code - RLE_SHORT_MAX;
            out.push(((zz >> 1) as i32) ^ -((zz & 1) as i32));
        }
    }
    Ok(out)
}

fn read_delta1_rle(r: &mut ByteReader<'_>, n: usize) -> Result<Vec<i32>, CodecError> {
    let mut out = Vec::with_capacity(n);
    if n == 0 { return Ok(out); }
    out.push(r.read_var_sint()?);
    if n == 1 { return Ok(out); }
    let d = read_signed_rle(r, n - 1)?;
    for i in 1..n { out.push(out[i - 1].wrapping_add(d[i - 1])); }
    Ok(out)
}

fn read_delta2_rle(r: &mut ByteReader<'_>, n: usize) -> Result<Vec<i32>, CodecError> {
    let mut out = Vec::with_capacity(n);
    if n == 0 { return Ok(out); }
    out.push(r.read_var_sint()?);
    if n == 1 { return Ok(out); }
    let second = out[0].wrapping_add(r.read_var_sint()?);
    out.push(second);
    if n == 2 { return Ok(out); }
    let d = read_signed_rle(r, n - 2)?;
    for i in 2..n {
        let pred = out[i - 1].wrapping_mul(2).wrapping_sub(out[i - 2]);
        out.push(pred.wrapping_add(d[i - 2]));
    }
    Ok(out)
}

fn format_bbox_tenths(b: [i64; 4]) -> String {
    let mut out = String::with_capacity(32);
    out.push('[');
    for (i, q) in b.into_iter().enumerate() {
        if i > 0 { out.push(','); }
        if q == 0 { out.push('0'); continue; }
        if q < 0 { out.push('-'); }
        let abs = q.unsigned_abs();
        let _ = write!(out, "{}", abs / 10);
        if abs % 10 != 0 {
            out.push('.');
            out.push((b'0' + (abs % 10) as u8) as char);
        }
    }
    out.push(']');
    out
}

/// Decode a raw `'K1'` byte slice into structured `RawDrawingMeta`.
pub fn decode_k1_raw(bytes: &[u8]) -> Result<RawDrawingMeta, CodecError> {
    if bytes.len() < 5 || bytes[0] != DRAWING_META_MAGIC_0 || bytes[1] != DRAWING_META_MAGIC_1 {
        return Err(CodecError::InvalidMagic);
    }
    let mut r = ByteReader::new(bytes, 2);
    let (flags, p0, p1) = (r.read_byte()?, r.read_byte()?, r.read_byte()?);
    let raw_bbox = if flags & FLAG_RAW_BBOX != 0 {
        let (x0, y0) = (r.read_var_sint()? as i64, r.read_var_sint()? as i64);
        let (dx, dy) = (r.read_var_uint()? as i64, r.read_var_uint()? as i64);
        Some([x0, y0, x0 + dx, y0 + dy])
    } else { None };
    let (canvas_css_w, dpr10) = if flags & FLAG_CANVAS != 0 { (r.read_u16_le()?, r.read_byte()?) } else { (0, 0) };
    let draw_duration_ms = if flags & FLAG_DURATION != 0 { Some(r.read_var_uint()?) } else { None };
    let (undo_count, clear_count) = if flags & FLAG_EDITS != 0 { (r.read_var_uint()?, r.read_var_uint()?) } else { (0, 0) };
    let cf_country = if flags & FLAG_COUNTRY != 0 {
        let (c0, c1) = (r.read_byte()?, r.read_byte()?);
        if c0.is_ascii_uppercase() && c1.is_ascii_uppercase() { Some(String::from_utf8(vec![c0, c1]).unwrap()) } else { None }
    } else { None };

    let mut strokes_timing = Vec::new();
    if flags & FLAG_TIMING != 0 {
        let sc = r.read_var_uint()? as usize;
        if sc > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("k1_stroke", sc)); }
        let (mut pt_counts, mut total) = (Vec::with_capacity(sc), 0usize);
        for _ in 0..sc {
            let (gap_ms, n) = (r.read_var_uint()?, r.read_var_uint()? as usize);
            total = total.saturating_add(n);
            if n > MAX_PTS_DEC || total > MAX_TOTAL_DEC { return Err(CodecError::LimitExceeded("k1_point", total)); }
            pt_counts.push(n);
            let mut dt = Vec::with_capacity(n);
            if n > 0 { dt.push(0); for _ in 1..n { dt.push(r.read_var_uint()?); } }
            strokes_timing.push(StrokeTiming { gap_ms, dt, pressure: None, tilt_x: None, tilt_y: None });
        }
        let mask_len = (sc + 7) >> 3;
        if flags & FLAG_PRESSURE != 0 {
            let m = r.read_slice(mask_len)?.to_vec();
            for s in 0..sc {
                if (m[s >> 3] & (1 << (s & 7))) != 0 && pt_counts[s] > 0 {
                    strokes_timing[s].pressure = Some(read_delta2_rle(&mut r, pt_counts[s])?);
                }
            }
        }
        if flags & FLAG_TILT != 0 {
            let m = r.read_slice(mask_len)?.to_vec();
            for s in 0..sc {
                if (m[s >> 3] & (1 << (s & 7))) != 0 && pt_counts[s] > 0 {
                    strokes_timing[s].tilt_x = Some(read_delta1_rle(&mut r, pt_counts[s])?);
                    strokes_timing[s].tilt_y = Some(read_delta1_rle(&mut r, pt_counts[s])?);
                }
            }
        }
    }
    Ok(RawDrawingMeta {
        pointer_type: (*POINTERS.get((p0 & 3) as usize).unwrap_or(&"unknown")).to_string(),
        surface: (*SURFACES.get(((p0 >> 2) & 3) as usize).unwrap_or(&"unknown")).to_string(),
        raw_bbox, canvas_css_w, dpr10, draw_duration_ms, undo_count, clear_count, cf_country,
        ui_lang: (*LANGS.get(((p0 >> 4) & 15) as usize).unwrap_or(&"unknown")).to_string(),
        os_family: (*OS_LIST.get((p1 & 15) as usize).unwrap_or(&"unknown")).to_string(),
        strokes_timing,
    })
}

/// Convert decoded `'K1'` bytes into flat nullable Parquet columns (`None` on invalid/non-K1).
pub fn decode_k1_meta(bytes: &[u8]) -> Option<DecodedDrawingMeta> {
    let raw = decode_k1_raw(bytes).ok()?;
    let dt_json = if raw.strokes_timing.is_empty() { None } else {
        let entries: Vec<DtEntry<'_>> = raw.strokes_timing.iter().map(|s| DtEntry { g: s.gap_ms, dt: &s.dt }).collect();
        serde_json::to_string(&entries).ok()
    };
    let pressure_json = if raw.strokes_timing.iter().any(|s| s.pressure.is_some()) {
        let arr: Vec<Option<&[i32]>> = raw.strokes_timing.iter().map(|s| s.pressure.as_deref()).collect();
        serde_json::to_string(&arr).ok()
    } else { None };
    Some(DecodedDrawingMeta {
        pointer_type: Some(raw.pointer_type),
        surface: Some(raw.surface),
        raw_bbox_json: raw.raw_bbox.map(format_bbox_tenths),
        draw_duration_ms: raw.draw_duration_ms.map(|v| v as i32),
        undo_count: Some(raw.undo_count as i32),
        clear_count: Some(raw.clear_count as i32),
        cf_country: raw.cf_country,
        ui_lang: Some(raw.ui_lang),
        os_family: Some(raw.os_family),
        dt_json,
        pressure_json,
    })
}

/// Gracefully decode a SQLite `meta_blob` cell (`NULL`, missing column, or malformed -> all nulls).
pub fn decode_k1_meta_cell(val: Option<&rusqlite::types::ValueRef<'_>>) -> (DecodedDrawingMeta, bool) {
    match val {
        Some(rusqlite::types::ValueRef::Blob(b)) | Some(rusqlite::types::ValueRef::Text(b)) => {
            decode_k1_meta(b).map_or_else(|| (DecodedDrawingMeta::default(), false), |m| (m, true))
        }
        _ => (DecodedDrawingMeta::default(), false),
    }
}
