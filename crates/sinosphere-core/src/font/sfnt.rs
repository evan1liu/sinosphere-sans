//! OpenType / TrueType SFNT big-endian writer, checksums & container packer (`sfntTables.ts`).

pub struct SfntWriter {
    pub buf: Vec<u8>,
}

impl SfntWriter {
    pub fn with_capacity(cap: usize) -> Self {
        Self { buf: Vec::with_capacity(cap.max(32)) }
    }
    #[inline]
    pub fn len(&self) -> usize { self.buf.len() }
    #[inline]
    pub fn is_empty(&self) -> bool { self.buf.is_empty() }
    #[inline]
    pub fn clear(&mut self) { self.buf.clear(); }
    #[inline]
    pub fn u8(&mut self, v: u8) { self.buf.push(v); }
    #[inline]
    pub fn u16(&mut self, v: u16) { self.buf.extend_from_slice(&v.to_be_bytes()); }
    #[inline]
    pub fn i16(&mut self, v: i16) { self.buf.extend_from_slice(&v.to_be_bytes()); }
    #[inline]
    pub fn u32(&mut self, v: u32) { self.buf.extend_from_slice(&v.to_be_bytes()); }
    #[inline]
    pub fn u16s(&mut self, vals: &[u16]) { for &v in vals { self.u16(v); } }
    pub fn tag(&mut self, s: &str) {
        let bytes = s.as_bytes();
        for i in 0..4 { self.buf.push(bytes.get(i).copied().unwrap_or(b' ') & 0x7f); }
    }
    #[inline]
    pub fn bytes(&mut self, arr: &[u8]) { self.buf.extend_from_slice(arr); }
    pub fn pad4(&mut self) {
        let rem = self.buf.len() & 3;
        if rem != 0 { self.buf.resize(self.buf.len() + (4 - rem), 0); }
    }
    pub fn finish(self) -> Vec<u8> { self.buf }
}

pub fn calc_table_checksum(bytes: &[u8]) -> u32 {
    let mut sum = 0u32;
    let full = bytes.len() & !3;
    let mut i = 0;
    while i < full {
        let w = u32::from_be_bytes([bytes[i], bytes[i + 1], bytes[i + 2], bytes[i + 3]]);
        sum = sum.wrapping_add(w);
        i += 4;
    }
    if full < bytes.len() {
        let mut tail = 0u32;
        for (k, &b) in bytes[full..].iter().enumerate() { tail |= (b as u32) << (24 - k * 8); }
        sum = sum.wrapping_add(tail);
    }
    sum
}

#[derive(Clone)]
pub struct SfntTableRecord {
    pub tag: [u8; 4],
    pub checksum: u32,
    pub offset: u32,
    pub length: u32,
}

pub fn build_sfnt_directory_header(records: &[SfntTableRecord]) -> (Vec<u8>, u32) {
    let mut sorted = records.to_vec();
    sorted.sort_by_key(|r| r.tag);
    let num_tables = sorted.len() as u16;
    let (mut max_pow2, mut entry_sel) = (1u16, 0u16);
    while max_pow2 * 2 <= num_tables { max_pow2 *= 2; entry_sel += 1; }
    let mut w = SfntWriter::with_capacity(12 + sorted.len() * 16);
    w.u32(0x0001_0000);
    w.u16(num_tables);
    w.u16(max_pow2 * 16);
    w.u16(entry_sel);
    w.u16(num_tables * 16 - max_pow2 * 16);
    let mut table_sum = 0u32;
    for r in &sorted {
        w.bytes(&r.tag);
        w.u32(r.checksum);
        w.u32(r.offset);
        w.u32(r.length);
        table_sum = table_sum.wrapping_add(r.checksum);
    }
    let header = w.finish();
    let total_checksum = table_sum.wrapping_add(calc_table_checksum(&header));
    (header, total_checksum)
}

pub fn pack_sfnt(table_pairs: &[([u8; 4], Vec<u8>)]) -> Vec<u8> {
    let mut sorted: Vec<&([u8; 4], Vec<u8>)> = table_pairs.iter().collect();
    sorted.sort_by_key(|(tag, _)| *tag);
    let mut cursor = (12 + sorted.len() * 16) as u32;
    let mut head_offset: Option<usize> = None;
    let mut records = Vec::with_capacity(sorted.len());
    for (tag, data) in &sorted {
        let offset = cursor;
        if tag == b"head" { head_offset = Some(offset as usize); }
        cursor += ((data.len() + 3) & !3) as u32;
        records.push(SfntTableRecord { tag: *tag, checksum: calc_table_checksum(data), offset, length: data.len() as u32 });
    }
    let (header, total_checksum) = build_sfnt_directory_header(&records);
    let mut out = vec![0u8; cursor as usize];
    out[..header.len()].copy_from_slice(&header);
    for (rec, (_, data)) in records.iter().zip(sorted.iter()) {
        let off = rec.offset as usize;
        out[off..off + data.len()].copy_from_slice(data);
    }
    if let Some(hoff) = head_offset {
        let adj = 0xb1b0_afba_u32.wrapping_sub(total_checksum);
        out[hoff + 8..hoff + 12].copy_from_slice(&adj.to_be_bytes());
    }
    out
}
