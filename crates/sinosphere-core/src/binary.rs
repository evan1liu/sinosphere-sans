//! Shared low-level binary reader/writer and JS-exact rounding helpers
//! matching `src/lib/domain/strokeCodec.ts`.

use std::fmt;

/// Fast single-instruction `f64.sqrt` Euclidean length for bounded coordinates (`|x|,|y| <= 1e5`),
/// avoiding slow software `libm::hypot` calls on `wasm32-unknown-unknown`.
#[inline]
pub fn hypot2(dx: f64, dy: f64) -> f64 {
    (dx * dx + dy * dy).sqrt()
}

/// Exact ECMAScript `Math.round(v)` semantics (ties round toward +Infinity,
/// without IEEE-754 `(0.5 - eps) + 0.5 == 1.0` carry error).
#[inline]
pub fn js_round(v: f64) -> f64 {
    if !v.is_finite() || v == 0.0 {
        return 0.0;
    }
    let f = v.floor();
    let res = if v - f >= 0.5 { f + 1.0 } else { f };
    if res == 0.0 {
        0.0
    } else {
        res
    }
}

#[inline]
pub fn js_round_i32(v: f64) -> i32 {
    js_round(v) as i32
}

#[inline]
pub fn js_round_i64(v: f64) -> i64 {
    js_round(v) as i64
}

#[inline]
pub fn tenth(v: f64) -> f64 {
    let r = js_round(v * 10.0) / 10.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

#[inline]
pub fn round3(v: f64) -> f64 {
    let r = js_round(v * 1000.0) / 1000.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

#[inline]
pub fn round4(v: f64) -> f64 {
    let r = js_round(v * 10000.0) / 10000.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    InvalidMagic,
    UnexpectedEof,
    VarintOverflow,
    LimitExceeded(&'static str, usize),
    InvalidData(String),
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidMagic => write!(f, "invalid binary magic header"),
            Self::UnexpectedEof => write!(f, "unexpected EOF while decoding binary payload"),
            Self::VarintOverflow => write!(f, "varint overflow (>32-bit)"),
            Self::LimitExceeded(kind, n) => write!(f, "{kind} count {n} exceeds decoder limit"),
            Self::InvalidData(msg) => write!(f, "invalid payload data: {msg}"),
        }
    }
}

impl std::error::Error for CodecError {}

pub struct ByteReader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    pub fn new(bytes: &'a [u8], pos: usize) -> Self {
        Self { bytes, pos }
    }

    pub fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    pub fn read_byte(&mut self) -> Result<u8, CodecError> {
        if self.pos >= self.bytes.len() {
            return Err(CodecError::UnexpectedEof);
        }
        let b = self.bytes[self.pos];
        self.pos += 1;
        Ok(b)
    }

    pub fn read_u16_le(&mut self) -> Result<u16, CodecError> {
        if self.pos + 2 > self.bytes.len() {
            return Err(CodecError::UnexpectedEof);
        }
        let v = u16::from_le_bytes([self.bytes[self.pos], self.bytes[self.pos + 1]]);
        self.pos += 2;
        Ok(v)
    }

    pub fn read_slice(&mut self, len: usize) -> Result<&'a [u8], CodecError> {
        let end = self.pos.checked_add(len).ok_or(CodecError::UnexpectedEof)?;
        if end > self.bytes.len() {
            return Err(CodecError::UnexpectedEof);
        }
        let out = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(out)
    }

    pub fn read_var_uint(&mut self) -> Result<u32, CodecError> {
        let mut res: u32 = 0;
        let mut shift: u32 = 0;
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            self.pos += 1;
            if shift >= 32 {
                return Err(CodecError::VarintOverflow);
            }
            res |= ((b & 0x7f) as u32).wrapping_shl(shift);
            if (b & 0x80) == 0 {
                return Ok(res);
            }
            shift += 7;
            if shift > 35 {
                return Err(CodecError::VarintOverflow);
            }
        }
        Err(CodecError::UnexpectedEof)
    }

    pub fn read_var_sint(&mut self) -> Result<i32, CodecError> {
        let z = self.read_var_uint()?;
        Ok(((z >> 1) as i32) ^ -((z & 1) as i32))
    }
}

#[derive(Default)]
pub struct ByteWriter {
    buf: Vec<u8>,
}

impl ByteWriter {
    pub fn with_capacity(cap: usize) -> Self {
        Self {
            buf: Vec::with_capacity(cap),
        }
    }

    pub fn byte(&mut self, b: u8) {
        self.buf.push(b);
    }

    pub fn u16_le(&mut self, v: u16) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    pub fn bytes(&mut self, src: &[u8]) {
        self.buf.extend_from_slice(src);
    }

    pub fn var_uint(&mut self, mut v: u32) {
        while v >= 0x80 {
            self.buf.push(((v & 0x7f) as u8) | 0x80);
            v >>= 7;
        }
        self.buf.push(v as u8);
    }

    pub fn var_sint(&mut self, val: i32) {
        self.var_uint(((val << 1) ^ (val >> 31)) as u32);
    }

    pub fn finish(self) -> Vec<u8> {
        self.buf
    }
}
