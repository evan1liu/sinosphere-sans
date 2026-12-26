//! 100% bit-exact `'S2'` Delta2 ZigZag varint stroke codec + legacy JSON fallback.
//! Matches `src/lib/domain/strokeCodec.ts` bit-for-bit.

use crate::binary::{ByteReader, ByteWriter, CodecError};
use std::fmt::Write as _;

pub const STROKES_MAGIC_0: u8 = 0x53; // 'S'
pub const STROKES_MAGIC_1: u8 = 0x32; // '2'

const MAX_STROKES_DEC: usize = 4096;
const MAX_PTS_DEC: usize = 65536;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StrokePayloadFormat {
    BinaryS2,
    LegacyJson,
    Empty,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportedStrokes {
    pub canonical_json: String,
    pub stroke_count: usize,
    pub format: StrokePayloadFormat,
}

/// JavaScript-identical `Math.round(v * 10)` quantization (ties round toward +Inf).
#[inline]
pub fn q10(v: f64) -> i32 {
    if !v.is_finite() { 0 } else { (v * 10.0 + 0.5).floor() as i32 }
}

#[inline]
pub fn is_s2_blob(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == STROKES_MAGIC_0 && bytes[1] == STROKES_MAGIC_1
}

fn read_delta2_tenths(r: &mut ByteReader<'_>, n: usize) -> Result<Vec<i64>, CodecError> {
    let mut out = Vec::with_capacity(n);
    if n == 0 { return Ok(out); }
    let q0 = r.read_var_sint()? as i64;
    out.push(q0);
    if n == 1 { return Ok(out); }
    let (mut p2, mut p1) = (q0, q0 + r.read_var_sint()? as i64);
    out.push(p1);
    for _ in 2..n {
        let cur = 2 * p1 - p2 + r.read_var_sint()? as i64;
        out.push(cur);
        p2 = p1;
        p1 = cur;
    }
    Ok(out)
}

fn write_delta2(w: &mut ByteWriter, line: &[[f64; 2]], axis: usize) {
    if line.is_empty() { return; }
    let q0 = q10(line[0][axis]);
    w.var_sint(q0);
    if line.len() == 1 { return; }
    let (mut p2, mut p1) = (q0, q10(line[1][axis]));
    w.var_sint(p1.wrapping_sub(p2));
    for pt in &line[2..] {
        let cur = q10(pt[axis]);
        w.var_sint(cur.wrapping_sub(p1.wrapping_mul(2).wrapping_sub(p2)));
        p2 = p1;
        p1 = cur;
    }
}

/// Encode strokes to `'S2'` binary format matching `encodeStrokesBlob`.
pub fn encode_s2_strokes(strokes: &[Vec<[f64; 2]>]) -> Vec<u8> {
    let est = 16 + strokes.len() * 4 + strokes.iter().map(|s| s.len() * 3).sum::<usize>();
    let mut w = ByteWriter::with_capacity(est);
    w.byte(STROKES_MAGIC_0);
    w.byte(STROKES_MAGIC_1);
    w.var_uint(strokes.len() as u32);
    for line in strokes {
        w.var_uint(line.len() as u32);
        if !line.is_empty() {
            write_delta2(&mut w, line, 0);
            write_delta2(&mut w, line, 1);
        }
    }
    w.finish()
}

/// Decode `'S2'` binary strokes into exact integer tenths `(x_q10, y_q10)`.
pub fn decode_s2_tenths(bytes: &[u8]) -> Result<Vec<Vec<[i64; 2]>>, CodecError> {
    if !is_s2_blob(bytes) { return Err(CodecError::InvalidMagic); }
    let mut r = ByteReader::new(bytes, 2);
    let count = r.read_var_uint()? as usize;
    if count > MAX_STROKES_DEC { return Err(CodecError::LimitExceeded("stroke", count)); }
    let mut strokes = Vec::with_capacity(count);
    for _ in 0..count {
        let pts = r.read_var_uint()? as usize;
        if pts > MAX_PTS_DEC { return Err(CodecError::LimitExceeded("point", pts)); }
        if pts == 0 {
            strokes.push(Vec::new());
            continue;
        }
        let xs = read_delta2_tenths(&mut r, pts)?;
        let ys = read_delta2_tenths(&mut r, pts)?;
        strokes.push((0..pts).map(|i| [xs[i], ys[i]]).collect());
    }
    Ok(strokes)
}

/// Decode `'S2'` binary strokes into `[f64; 2]` coordinates (0.1 px exact tenths).
pub fn decode_s2_strokes(bytes: &[u8]) -> Result<Vec<Vec<[f64; 2]>>, CodecError> {
    let to_f = |q: i64| if q == 0 { 0.0 } else { (q as f64) / 10.0 };
    Ok(decode_s2_tenths(bytes)?
        .into_iter()
        .map(|l| l.into_iter().map(|[x, y]| [to_f(x), to_f(y)]).collect())
        .collect())
}

#[inline]
fn write_tenths(out: &mut String, q: i64) {
    if q == 0 { out.push('0'); return; }
    if q < 0 { out.push('-'); }
    let abs = q.unsigned_abs();
    let _ = write!(out, "{}", abs / 10);
    let frac = abs % 10;
    if frac != 0 {
        out.push('.');
        out.push((b'0' + frac as u8) as char);
    }
}

#[inline]
fn write_canonical_coord(out: &mut String, v: f64) {
    if !v.is_finite() || v == 0.0 { out.push('0'); return; }
    let scaled = v * 10.0;
    let rounded = (scaled + 0.5).floor();
    if (scaled - rounded).abs() <= 1e-9 && rounded >= (i64::MIN as f64) && rounded <= (i64::MAX as f64) {
        write_tenths(out, rounded as i64);
    } else if v.fract() == 0.0 && v >= (i64::MIN as f64) && v <= (i64::MAX as f64) {
        let _ = write!(out, "{}", v as i64);
    } else {
        let _ = write!(out, "{v}");
    }
}

fn format_strokes_with<T: Copy, F: Fn(&mut String, T)>(strokes: &[Vec<[T; 2]>], fmt_num: F) -> String {
    let est = 2 + strokes.len() * 2 + strokes.iter().map(Vec::len).sum::<usize>() * 12;
    let mut out = String::with_capacity(est);
    out.push('[');
    for (si, line) in strokes.iter().enumerate() {
        if si > 0 { out.push(','); }
        out.push('[');
        for (pi, &[x, y]) in line.iter().enumerate() {
            if pi > 0 { out.push(','); }
            out.push('[');
            fmt_num(&mut out, x);
            out.push(',');
            fmt_num(&mut out, y);
            out.push(']');
        }
        out.push(']');
    }
    out.push(']');
    out
}

pub fn format_tenths_strokes_json(strokes: &[Vec<[i64; 2]>]) -> String {
    format_strokes_with(strokes, write_tenths)
}

pub fn format_strokes_json(strokes: &[Vec<[f64; 2]>]) -> String {
    format_strokes_with(strokes, write_canonical_coord)
}

fn parse_legacy_json(raw: &str) -> Result<Vec<Vec<[f64; 2]>>, CodecError> {
    let t = raw.trim();
    if t.is_empty() || t == "[]" { return Ok(Vec::new()); }
    serde_json::from_str::<Vec<Vec<[f64; 2]>>>(t).map_err(|e| CodecError::InvalidData(e.to_string()))
}

/// Decode raw `'S2'` binary or UTF-8 JSON bytes into canonical compact JSON.
pub fn decode_strokes_bytes_for_export(bytes: &[u8]) -> Result<ExportedStrokes, CodecError> {
    if bytes.is_empty() {
        return Ok(ExportedStrokes { canonical_json: "[]".into(), stroke_count: 0, format: StrokePayloadFormat::Empty });
    }
    if is_s2_blob(bytes) {
        let tenths = decode_s2_tenths(bytes)?;
        let stroke_count = tenths.len();
        return Ok(ExportedStrokes {
            canonical_json: format_tenths_strokes_json(&tenths),
            stroke_count,
            format: StrokePayloadFormat::BinaryS2,
        });
    }
    let text = std::str::from_utf8(bytes).map_err(|e| CodecError::InvalidData(e.to_string()))?;
    let strokes = parse_legacy_json(text)?;
    let stroke_count = strokes.len();
    let format = if stroke_count == 0 && text.trim().is_empty() {
        StrokePayloadFormat::Empty
    } else {
        StrokePayloadFormat::LegacyJson
    };
    Ok(ExportedStrokes { canonical_json: format_strokes_json(&strokes), stroke_count, format })
}

/// Decode a SQLite `strokes_json` cell (BLOB or TEXT) for export.
pub fn decode_strokes_for_export(val: Option<&rusqlite::types::ValueRef<'_>>) -> Result<ExportedStrokes, CodecError> {
    match val {
        None | Some(rusqlite::types::ValueRef::Null) => Ok(ExportedStrokes {
            canonical_json: "[]".into(), stroke_count: 0, format: StrokePayloadFormat::Empty,
        }),
        Some(rusqlite::types::ValueRef::Blob(b)) | Some(rusqlite::types::ValueRef::Text(b)) => {
            decode_strokes_bytes_for_export(b)
        }
        Some(_) => Err(CodecError::InvalidData("unsupported SQLite type for strokes_json".into())),
    }
}
