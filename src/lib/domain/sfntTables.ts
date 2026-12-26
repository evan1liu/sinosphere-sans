/**
 * OpenType / TrueType SFNT table encoders and container packer.
 */

const MAC_EPOCH_SEC = 2082844800;

export interface MappedGlyph { cp: number; gid: number; }
export interface GidKerningPair { leftGid: number; rightGid: number; value: number; }
export interface FontNameOptions {
  familyName?: string; subfamilyName?: string; fullName?: string; version?: string;
  vendorId?: string; url?: string; copyright?: string; manufacturer?: string;
  designer?: string; description?: string; license?: string; licenseUrl?: string;
}
export interface FontMetricInputs {
  unitsPerEm: number; ascender: number; descender: number; timestampMs: number;
  fontRevision: number; vendorId: string; numGlyphs: number; maxPoints: number;
  maxContours: number; xMin: number; yMin: number; xMax: number; yMax: number;
  advanceWidthMax: number; minLSB: number; minRSB: number; xMaxExtent: number;
  avgCharWidth: number; firstCharIndex: number; lastCharIndex: number;
  unicodeRange: number[]; codePage1: number;
}

export class ByteWriter {
  buf: Uint8Array;
  len: number;
  constructor(cap = 256) {
    this.buf = new Uint8Array(Math.max(32, cap));
    this.len = 0;
  }
  ensure(extra: number): void {
    if (this.len + extra <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < this.len + extra) cap *= 2;
    const next = new Uint8Array(cap);
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  u8(v: number): void { this.ensure(1); this.buf[this.len++] = v & 0xff; }
  u16(v: number): void { this.ensure(2); this.buf[this.len++] = (v >>> 8) & 0xff; this.buf[this.len++] = v & 0xff; }
  i16(v: number): void { this.u16(v & 0xffff); }
  u32(v: number): void {
    this.ensure(4);
    const b = this.buf, p = this.len;
    b[p] = (v >>> 24) & 0xff; b[p + 1] = (v >>> 16) & 0xff;
    b[p + 2] = (v >>> 8) & 0xff; b[p + 3] = v & 0xff;
    this.len = p + 4;
  }
  u16s(vals: ReadonlyArray<number>): void { this.ensure(vals.length * 2); for (let i = 0; i < vals.length; i++) this.u16(vals[i]); }
  tag(str: string): void { this.ensure(4); for (let i = 0; i < 4; i++) this.buf[this.len++] = str.charCodeAt(i) & 0x7f; }
  bytes(arr: Uint8Array): void { this.ensure(arr.length); this.buf.set(arr, this.len); this.len += arr.length; }
  pad4(): void {
    const rem = this.len & 3;
    if (!rem) return;
    this.ensure(4 - rem);
    for (let i = 0; i < 4 - rem; i++) this.buf[this.len++] = 0;
  }
  toUint8Array(): Uint8Array { return this.buf.slice(0, this.len); }
}

export function calcTableChecksum(bytes: Uint8Array): number {
  let sum = 0;
  const len = bytes.length, full = len & ~3;
  for (let i = 0; i < full; i += 4) {
    sum = (sum + (((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0)) >>> 0;
  }
  if (full < len) {
    let tail = 0;
    for (let i = full; i < len; i++) tail |= bytes[i] << (24 - (i - full) * 8);
    sum = (sum + (tail >>> 0)) >>> 0;
  }
  return sum;
}

interface CmapRun { start: number; end: number; startGid: number; gids: number[] | null; sentinel?: boolean; }

export function buildCmapTable(mappedGlyphs: ReadonlyArray<MappedGlyph>): Uint8Array {
  let runs: CmapRun[] = [];
  for (let i = 0; i < mappedGlyphs.length; i++) {
    const { cp, gid } = mappedGlyphs[i];
    if (cp > 0xfffe) break;
    const prev = runs[runs.length - 1];
    if (prev && cp === prev.end + 1 && gid === prev.startGid + (prev.end - prev.start) + 1) prev.end = cp;
    else runs.push({ start: cp, end: cp, startGid: gid, gids: null });
  }
  const est = (ls: CmapRun[]) => 16 + (ls.length + 1) * 8 + ls.reduce((a, r) => a + (r.gids ? r.gids.length * 2 : 0), 0);
  for (let gap = 1; est(runs) > 65535 && gap <= 4096; gap *= 2) {
    const merged: CmapRun[] = [];
    for (const cur of runs) {
      const p = merged[merged.length - 1];
      if (p && cur.start - p.end - 1 <= gap) {
        if (!p.gids) { p.gids = []; for (let k = 0; k <= p.end - p.start; k++) p.gids.push(p.startGid + k); }
        for (let g = p.end + 1; g < cur.start; g++) p.gids.push(0);
        if (cur.gids) p.gids.push(...cur.gids);
        else for (let k = 0; k <= cur.end - cur.start; k++) p.gids.push(cur.startGid + k);
        p.end = cur.end;
      } else merged.push(cur);
    }
    runs = merged;
  }
  runs.push({ start: 0xffff, end: 0xffff, startGid: 0, sentinel: true, gids: null });

  const segCount = runs.length;
  let maxPow2 = 1, entrySelector = 0;
  while (maxPow2 * 2 <= segCount) { maxPow2 *= 2; entrySelector++; }
  const glyphIdArray: number[] = [], idDeltas = new Int16Array(segCount), idRanges = new Uint16Array(segCount);
  for (let i = 0; i < segCount; i++) {
    const r = runs[i];
    if (r.sentinel) idDeltas[i] = 1;
    else if (r.gids) { idRanges[i] = (segCount - i) * 2 + glyphIdArray.length * 2; glyphIdArray.push(...r.gids); }
    else idDeltas[i] = (r.startGid - r.start) & 0xffff;
  }
  const f4Len = 16 + segCount * 8 + glyphIdArray.length * 2;
  const f4 = new ByteWriter(f4Len);
  f4.u16s([4, f4Len, 0, segCount * 2, maxPow2 * 2, entrySelector, segCount * 2 - maxPow2 * 2]);
  for (let i = 0; i < segCount; i++) f4.u16(runs[i].end);
  f4.u16(0);
  for (let i = 0; i < segCount; i++) f4.u16(runs[i].start);
  for (let i = 0; i < segCount; i++) f4.i16(idDeltas[i]);
  for (let i = 0; i < segCount; i++) f4.u16(idRanges[i]);
  f4.u16s(glyphIdArray);
  const f4Bytes = f4.toUint8Array();

  const groups: Array<{ start: number; end: number; startGid: number }> = [];
  for (let i = 0; i < mappedGlyphs.length; i++) {
    const { cp, gid } = mappedGlyphs[i], prev = groups[groups.length - 1];
    if (prev && cp === prev.end + 1 && gid === prev.startGid + (prev.end - prev.start) + 1) prev.end = cp;
    else groups.push({ start: cp, end: cp, startGid: gid });
  }
  const f12 = new ByteWriter(16 + groups.length * 12);
  f12.u16s([12, 0]); f12.u32(16 + groups.length * 12); f12.u32(0); f12.u32(groups.length);
  for (let i = 0; i < groups.length; i++) { f12.u32(groups[i].start); f12.u32(groups[i].end); f12.u32(groups[i].startGid); }
  const f12Bytes = f12.toUint8Array();

  const f4Off = 36, f4Pad = (4 - (f4Bytes.length & 3)) & 3, f12Off = f4Off + f4Bytes.length + f4Pad;
  const w = new ByteWriter(f12Off + f12Bytes.length);
  w.u16s([0, 4]);
  for (const [pid, eid, off] of [[0, 3, f4Off], [0, 4, f12Off], [3, 1, f4Off], [3, 10, f12Off]] as const) {
    w.u16(pid); w.u16(eid); w.u32(off);
  }
  w.bytes(f4Bytes);
  for (let i = 0; i < f4Pad; i++) w.u8(0);
  w.bytes(f12Bytes);
  return w.toUint8Array();
}

export function buildNameTable(opts: FontNameOptions = {}): Uint8Array {
  const family = String(opts.familyName || 'Sinosphere Sans');
  const subfamily = String(opts.subfamilyName || 'Regular');
  const fullName = String(opts.fullName || (subfamily === 'Regular' ? family : `${family} ${subfamily}`));
  const rawVer = String(opts.version || 'Version 1.000');
  const version = rawVer.startsWith('Version ') ? rawVer : `Version ${rawVer}`;
  const psName = (`${family}-${subfamily}`.replace(/[^A-Za-z0-9_-]/g, '') || 'SinosphereSans-Regular').slice(0, 63);
  const vendorId = String(opts.vendorId || 'SINO').padEnd(4, ' ').slice(0, 4);
  const url = String(opts.url || 'https://sinosphere-sans.com');
  const entries: ReadonlyArray<[number, string]> = [
    [0, String(opts.copyright || 'CC0 1.0 Universal - Sinosphere Sans Community Contributors')],
    [1, family], [2, subfamily], [3, `${version.replace(/^Version\s+/, '')};${vendorId};${psName}`],
    [4, fullName], [5, version], [6, psName],
    [8, String(opts.manufacturer || 'Sinosphere Sans Community')],
    [9, String(opts.designer || 'Sinosphere Sans Community Contributors')],
    [10, String(opts.description || 'Crowdsourced East Asian typeface unifying averaged CJKV shapes across Taiwan, Hong Kong, China, Japan, and Korea.')],
    [11, url], [12, url],
    [13, String(opts.license || 'CC0 1.0 Universal (Public Domain)')],
    [14, String(opts.licenseUrl || 'https://creativecommons.org/publicdomain/zero/1.0/')],
  ];
  const encMac = (s: string) => Uint8Array.from(s, (c) => { const u = c.charCodeAt(0); return u >= 0x20 && u <= 0x7e ? u : u === 0x2014 ? 0x2d : 0x3f; });
  const encU16 = (s: string) => { const a = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) { const u = s.charCodeAt(i); a[i * 2] = u >>> 8; a[i * 2 + 1] = u & 0xff; } return a; };
  const recs: number[][] = [], chunks: Uint8Array[] = [];
  let off = 0;
  const encodings: ReadonlyArray<[number, number, number, (s: string) => Uint8Array]> = [[1, 0, 0, encMac], [3, 1, 0x0409, encU16]];
  for (const [pid, eid, lid, enc] of encodings) {
    for (const [id, txt] of entries) { const b = enc(txt); recs.push([pid, eid, lid, id, b.length, off]); chunks.push(b); off += b.length; }
  }
  const w = new ByteWriter(6 + recs.length * 12 + off);
  w.u16s([0, recs.length, 6 + recs.length * 12]);
  for (const r of recs) w.u16s(r);
  for (const c of chunks) w.bytes(c);
  return w.toUint8Array();
}

export function buildMetricTables(m: FontMetricInputs): {
  head: Uint8Array; hhea: Uint8Array; maxp: Uint8Array; 'OS/2': Uint8Array; post: Uint8Array;
} {
  const sf = m.unitsPerEm / 1000;
  const macSec = Math.floor(m.timestampMs / 1000) + MAC_EPOCH_SEC;
  const macHi = Math.floor(macSec / 4294967296), macLo = macSec >>> 0;

  const head = new ByteWriter(54);
  head.u16s([1, 0]); head.u32(m.fontRevision); head.u32(0); head.u32(0x5f0f3cf5); head.u16s([0x000b, m.unitsPerEm]);
  head.u32(macHi); head.u32(macLo); head.u32(macHi); head.u32(macLo);
  head.u16s([m.xMin & 0xffff, m.yMin & 0xffff, m.xMax & 0xffff, m.yMax & 0xffff, 0, 8, 2, 1, 0]);

  const hhea = new ByteWriter(36);
  hhea.u16s([1, 0, m.ascender & 0xffff, m.descender & 0xffff, 0, m.advanceWidthMax, m.minLSB & 0xffff, m.minRSB & 0xffff, m.xMaxExtent & 0xffff, 1, 0, 0, 0, 0, 0, 0, 0, m.numGlyphs]);

  const maxp = new ByteWriter(32);
  maxp.u32(0x00010000); maxp.u16s([m.numGlyphs, m.maxPoints, m.maxContours, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);

  const os2 = new ByteWriter(96);
  os2.u16s([4, m.avgCharWidth & 0xffff, 400, 5, 0, Math.round(650 * sf), Math.round(600 * sf), 0, Math.round(75 * sf),
    Math.round(650 * sf), Math.round(600 * sf), 0, Math.round(350 * sf), Math.round(50 * sf), Math.round(300 * sf), 0]);
  os2.bytes(new Uint8Array([2, 11, 5, 3, 2, 2, 2, 2, 2, 4]));
  for (let i = 0; i < 4; i++) os2.u32(m.unicodeRange[i]);
  os2.tag(m.vendorId);
  os2.u16s([0x00c0, m.firstCharIndex, m.lastCharIndex, m.ascender & 0xffff, m.descender & 0xffff, 0, Math.max(m.ascender, m.yMax, 0), Math.max(-m.descender, -m.yMin, 0)]);
  os2.u32(m.codePage1 >>> 0); os2.u32(0);
  os2.u16s([Math.round(500 * sf), Math.round(750 * sf), 0, 0x0020, 0]);

  const post = new ByteWriter(32);
  post.u32(0x00030000); post.u32(0); post.i16(Math.round(-100 * sf)); post.i16(Math.round(50 * sf));
  for (let i = 0; i < 5; i++) post.u32(0);

  return { head: head.toUint8Array(), hhea: hhea.toUint8Array(), maxp: maxp.toUint8Array(), 'OS/2': os2.toUint8Array(), post: post.toUint8Array() };
}

export interface SfntTableRecord {
  tag: string;
  checksum: number;
  offset: number;
  length: number;
}

export function buildKernTable(pairs: ReadonlyArray<GidKerningPair>): Uint8Array | null {
  if (!pairs || pairs.length === 0) return null;
  const dedup = new Map<number, number>();
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    if (!p || !Number.isFinite(p.value)) continue;
    const lg = p.leftGid & 0xffff;
    const rg = p.rightGid & 0xffff;
    const val = Math.max(-32768, Math.min(32767, Math.round(p.value)));
    if (val === 0) continue;
    dedup.set(((lg << 16) | rg) >>> 0, val);
  }
  if (dedup.size === 0) return null;

  const sortedKeys = Array.from(dedup.keys()).sort((a, b) => a - b);
  // OpenType kern Format 0 subtable length is uint16 (14 + nPairs * 6 <= 65535 => max 10,920 pairs)
  const nPairs = Math.min(sortedKeys.length, 10920);
  let maxPow2 = 1;
  let entrySelector = 0;
  while (maxPow2 * 2 <= nPairs) {
    maxPow2 *= 2;
    entrySelector++;
  }
  const searchRange = maxPow2 * 6;
  const rangeShift = nPairs * 6 - searchRange;
  const subtableLen = 14 + nPairs * 6;

  const w = new ByteWriter(4 + subtableLen);
  // Table header: version 0, nTables 1
  w.u16s([0, 1]);
  // Subtable header: version 0, length, coverage 0x0001 (Format 0 horizontal)
  w.u16s([0, subtableLen, 0x0001]);
  // Format 0 binary search header
  w.u16s([nPairs, searchRange, entrySelector, rangeShift]);
  for (let i = 0; i < nPairs; i++) {
    const key = sortedKeys[i];
    w.u16((key >>> 16) & 0xffff);
    w.u16(key & 0xffff);
    w.i16(dedup.get(key)!);
  }
  return w.toUint8Array();
}

export function buildSfntDirectoryHeader(records: ReadonlyArray<SfntTableRecord>): { header: Uint8Array; totalChecksum: number } {
  const sorted = records.slice().sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
  const numTables = sorted.length;
  let maxPow2 = 1, entrySelector = 0;
  while (maxPow2 * 2 <= numTables) { maxPow2 *= 2; entrySelector++; }
  const header = new Uint8Array(12 + numTables * 16);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x00010000, false); view.setUint16(4, numTables, false);
  view.setUint16(6, maxPow2 * 16, false); view.setUint16(8, entrySelector, false);
  view.setUint16(10, numTables * 16 - maxPow2 * 16, false);
  let tableSum = 0;
  for (let i = 0, pos = 12; i < sorted.length; i++, pos += 16) {
    const r = sorted[i];
    for (let k = 0; k < 4; k++) header[pos + k] = r.tag.charCodeAt(k);
    view.setUint32(pos + 4, r.checksum, false); view.setUint32(pos + 8, r.offset, false); view.setUint32(pos + 12, r.length, false);
    tableSum = (tableSum + r.checksum) >>> 0;
  }
  return { header, totalChecksum: (tableSum + calcTableChecksum(header)) >>> 0 };
}

export function packSfnt(tablePairs: ReadonlyArray<[string, Uint8Array]>): Uint8Array {
  const sorted = tablePairs.slice().sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let cursor = 12 + sorted.length * 16, headOffset = -1;
  const records = sorted.map(([tag, data]) => {
    const offset = cursor;
    if (tag === 'head') headOffset = offset;
    cursor += (data.length + 3) & ~3;
    return { tag, data, offset, length: data.length, checksum: calcTableChecksum(data) };
  });
  const { header, totalChecksum } = buildSfntDirectoryHeader(records);
  const out = new Uint8Array(cursor);
  out.set(header, 0);
  for (const r of records) out.set(r.data, r.offset);
  if (headOffset >= 0) {
    new DataView(out.buffer, out.byteOffset, out.byteLength).setUint32(headOffset + 8, (0xb1b0afba - totalChecksum) >>> 0, false);
  }
  return out;
}
