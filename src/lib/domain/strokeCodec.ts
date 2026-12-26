/**
 * 100% Bit-Exact Lossless Binary Codec (0.1 px tenths precision).
 * Headers: 'S2' (Delta2 ZigZag Varint Stroke[]), 'G2' (uncompressed groups), 'GZ' (deflate-raw 'G2').
 * Dual-reads legacy JSON strings, Uint8Array, Node Buffer, ArrayBuffer/View, and Cloudflare D1 number[].
 */
import type { Point, Stroke } from '$lib/types';
import type { OrderTimelineRecord, StrokeGroup } from './averagingTypes';

export const STROKES_MAGIC_0 = 0x53, STROKES_MAGIC_1 = 0x32; // 'S2'
export const GROUPS_MAGIC_0 = 0x47, GROUPS_MAGIC_1 = 0x32; // 'G2'
export const GROUPS_ZLIB_MAGIC_0 = 0x47, GROUPS_ZLIB_MAGIC_1 = 0x5a; // 'GZ'
export type BinaryOrTextPayload = string | Uint8Array | ArrayBuffer | ArrayBufferView | number[] | null | undefined;

const MAX_STROKES_DEC = 4096, MAX_PTS_DEC = 65536, MAX_GROUPS_DEC = 256, MAX_KEY_BYTES = 128;
const textEncoder = new TextEncoder(), textDecoder = new TextDecoder();

export class ByteWriter {
  buf: Uint8Array;
  len = 0;
  constructor(cap = 256) { this.buf = new Uint8Array(cap); }
  private grow(n: number) {
    if (this.len + n <= this.buf.length) return;
    let next = this.buf.length * 2;
    while (next < this.len + n) next *= 2;
    const out = new Uint8Array(next); out.set(this.buf.subarray(0, this.len), 0); this.buf = out;
  }
  byte(b: number) { this.grow(1); this.buf[this.len++] = b & 0xff; }
  uint16LE(v: number) { this.grow(2); this.buf[this.len++] = v & 0xff; this.buf[this.len++] = (v >>> 8) & 0xff; }
  bytes(src: Uint8Array) { this.grow(src.byteLength); this.buf.set(src, this.len); this.len += src.byteLength; }
  f64(v: number) { this.grow(8); new DataView(this.buf.buffer, this.buf.byteOffset + this.len, 8).setFloat64(0, v, true); this.len += 8; }
  varUint(val: number) {
    this.grow(5);
    let v = val >>> 0;
    while (v >= 0x80) { this.buf[this.len++] = (v & 0x7f) | 0x80; v >>>= 7; }
    this.buf[this.len++] = v;
  }
  varSint(val: number) { const i = val | 0; this.varUint(((i << 1) ^ (i >> 31)) >>> 0); }
  finish(): Uint8Array { return this.buf.slice(0, this.len); }
}

export interface ByteReader { bytes: Uint8Array; pos: number }
export const readByte = (r: ByteReader): number => { if (r.pos >= r.bytes.length) throw new Error('EOF'); return r.bytes[r.pos++]; };
export const readUint16LE = (r: ByteReader): number => {
  if (r.pos + 2 > r.bytes.length) throw new Error('EOF');
  return r.bytes[r.pos++] | (r.bytes[r.pos++] << 8);
};
export const readVarUint = (r: ByteReader): number => {
  let res = 0, shift = 0;
  while (r.pos < r.bytes.length) {
    const b = r.bytes[r.pos++]; res |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return res >>> 0;
    shift += 7; if (shift > 35) throw new Error('Varint overflow');
  }
  throw new Error('EOF');
};
export const readVarSint = (r: ByteReader): number => { const z = readVarUint(r); return (z >>> 1) ^ -(z & 1); };
const readF64 = (r: ByteReader): number => {
  if (r.pos + 8 > r.bytes.length) throw new Error('EOF');
  const v = new DataView(r.bytes.buffer, r.bytes.byteOffset + r.pos, 8).getFloat64(0, true);
  r.pos += 8; return v;
};
export const q10 = (v: number): number => (Number.isFinite(v) ? Math.round(v * 10) : 0);

function writeDelta2(w: ByteWriter, line: ReadonlyArray<Point>, axis: 0 | 1): void {
  const n = line.length;
  if (n === 0) return;
  const q0 = q10(line[0][axis]); w.varSint(q0);
  if (n === 1) return;
  let p2 = q0, p1 = q10(line[1][axis]); w.varSint(p1 - p2);
  for (let i = 2; i < n; i++) { const cur = q10(line[i][axis]); w.varSint(cur - (2 * p1 - p2)); p2 = p1; p1 = cur; }
}

function readDelta2(r: ByteReader, n: number): number[] {
  const out = new Array<number>(n);
  if (n === 0) return out;
  const q0 = readVarSint(r); out[0] = q0 === 0 ? 0 : q0 / 10;
  if (n === 1) return out;
  let p2 = q0, p1 = q0 + readVarSint(r); out[1] = p1 === 0 ? 0 : p1 / 10;
  for (let i = 2; i < n; i++) { const cur = 2 * p1 - p2 + readVarSint(r); out[i] = cur === 0 ? 0 : cur / 10; p2 = p1; p1 = cur; }
  return out;
}

function writeStrokeArray(w: ByteWriter, strokes: ReadonlyArray<Stroke>): void {
  const count = Array.isArray(strokes) ? strokes.length : 0;
  w.varUint(count);
  for (let s = 0; s < count; s++) {
    const line = strokes[s], pts = Array.isArray(line) ? line.length : 0;
    w.varUint(pts);
    if (pts > 0) { writeDelta2(w, line, 0); writeDelta2(w, line, 1); }
  }
}

function readStrokeArray(r: ByteReader): Stroke[] {
  const count = readVarUint(r);
  if (count > MAX_STROKES_DEC) throw new Error('Stroke count limit');
  const strokes = new Array<Stroke>(count);
  for (let s = 0; s < count; s++) {
    const pts = readVarUint(r);
    if (pts > MAX_PTS_DEC) throw new Error('Point count limit');
    if (pts === 0) { strokes[s] = []; continue; }
    const xs = readDelta2(r, pts), ys = readDelta2(r, pts), line = new Array<Point>(pts);
    for (let i = 0; i < pts; i++) line[i] = [xs[i], ys[i]];
    strokes[s] = line;
  }
  return strokes;
}

export function toByteArray(raw: unknown): Uint8Array | null {
  if (raw == null || typeof raw === 'string') return null;
  if (raw instanceof Uint8Array) return raw;
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (Array.isArray(raw) && raw.length > 0 && typeof raw[0] === 'number') {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255) return null;
      out[i] = v;
    }
    return out;
  }
  return null;
}

export const isBinaryCodecPayload = (raw: unknown): boolean => {
  const b = toByteArray(raw);
  return Boolean(b && b.length >= 2 && ((b[0] === STROKES_MAGIC_0 && b[1] === STROKES_MAGIC_1) ||
    (b[0] === GROUPS_MAGIC_0 && (b[1] === GROUPS_MAGIC_1 || b[1] === GROUPS_ZLIB_MAGIC_1))));
};

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

export function encodeStrokesBlob(strokes: ReadonlyArray<Stroke>): Uint8Array {
  const list = Array.isArray(strokes) ? strokes : [];
  let est = 16 + list.length * 4;
  for (const l of list) est += (Array.isArray(l) ? l.length : 0) * 3;
  const w = new ByteWriter(est);
  w.byte(STROKES_MAGIC_0); w.byte(STROKES_MAGIC_1);
  writeStrokeArray(w, list);
  return w.finish();
}

export function decodeStrokesPayload(raw: unknown): Stroke[] {
  if (raw == null) return [];
  if (typeof raw === 'string') {
    if (!raw || raw === '[]') return [];
    try { const p = JSON.parse(raw) as unknown; return Array.isArray(p) ? (p as Stroke[]) : []; } catch { return []; }
  }
  const bytes = toByteArray(raw);
  if (!bytes || bytes.length === 0) return [];
  if (bytes.length >= 2 && bytes[0] === STROKES_MAGIC_0 && bytes[1] === STROKES_MAGIC_1) {
    try { return readStrokeArray({ bytes, pos: 2 }); } catch { return []; }
  }
  if (bytes[0] === 0x5b) {
    try { const p = JSON.parse(textDecoder.decode(bytes)) as unknown; return Array.isArray(p) ? (p as Stroke[]) : []; } catch { return []; }
  }
  return [];
}

export function encodeGroupsBlobUncompressed(groups: Record<string, StrokeGroup> | null | undefined): Uint8Array {
  const entries = groups && typeof groups === 'object' ? Object.entries(groups).filter(([, g]) => Boolean(g)) : [];
  let est = 16 + entries.length * 24;
  for (const [, g] of entries) if (Array.isArray(g.sum)) for (const s of g.sum) est += (Array.isArray(s) ? s.length : 0) * 3;
  const w = new ByteWriter(est);
  w.byte(GROUPS_MAGIC_0); w.byte(GROUPS_MAGIC_1); w.varUint(entries.length);
  for (const [key, g] of entries) {
    const kb = textEncoder.encode(key), hasCount = typeof g.count === 'number' && Number.isFinite(g.count);
    w.varUint(kb.byteLength); w.bytes(kb); w.byte(hasCount ? 1 : 0);
    w.f64(Number.isFinite(g.n) ? g.n : 0);
    if (hasCount) w.f64(g.count!);
    writeStrokeArray(w, Array.isArray(g.sum) ? g.sum : []);
  }
  return w.finish();
}

function decodeGroupsUncompressed(bytes: Uint8Array): Record<string, StrokeGroup> {
  if (bytes.length < 3 || bytes[0] !== GROUPS_MAGIC_0 || bytes[1] !== GROUPS_MAGIC_1) return {};
  const r: ByteReader = { bytes, pos: 2 }, entryCount = readVarUint(r);
  if (entryCount > MAX_GROUPS_DEC) throw new Error('Group count limit');
  const out: Record<string, StrokeGroup> = {};
  for (let i = 0; i < entryCount; i++) {
    const keyLen = readVarUint(r);
    if (keyLen > MAX_KEY_BYTES || r.pos + keyLen > bytes.length) throw new Error('Invalid key length');
    const key = textDecoder.decode(bytes.subarray(r.pos, r.pos + keyLen)); r.pos += keyLen;
    const flags = readByte(r), n = readF64(r), hasCount = (flags & 1) !== 0;
    const count = hasCount ? readF64(r) : undefined;
    const sum = readStrokeArray(r);
    out[key] = hasCount ? { n, count, sum } : { n, sum };
  }
  return out;
}

async function runTransform(input: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const writeAll = async () => {
    const w = stream.writable.getWriter();
    try { await w.write(input as BufferSource); await w.close(); } catch { /* surfaced via readable */ } finally { w.releaseLock(); }
  };
  const readAll = async () => {
    const rd = stream.readable.getReader(), chunks: Uint8Array[] = [];
    let total = 0;
    try { while (true) { const { done, value } = await rd.read(); if (done) break; chunks.push(value); total += value.byteLength; } }
    finally { rd.releaseLock(); }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(total); let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return out;
  };
  return (await Promise.all([writeAll(), readAll()]))[1];
}

export async function encodeGroupsBlob(groups: Record<string, StrokeGroup> | null | undefined): Promise<Uint8Array> {
  const g2 = encodeGroupsBlobUncompressed(groups);
  if (g2.byteLength <= 16 || typeof CompressionStream !== 'function') return g2;
  const deflated = await runTransform(g2, new CompressionStream('deflate-raw'));
  if (deflated.byteLength + 2 >= g2.byteLength) return g2;
  const gz = new Uint8Array(2 + deflated.byteLength);
  gz[0] = GROUPS_ZLIB_MAGIC_0; gz[1] = GROUPS_ZLIB_MAGIC_1; gz.set(deflated, 2);
  return gz;
}

export async function decodeGroupsPayload(raw: unknown): Promise<Record<string, StrokeGroup>> {
  if (raw == null) return {};
  if (typeof raw === 'string') {
    if (!raw || raw === '{}') return {};
    try { const p = JSON.parse(raw) as unknown; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, StrokeGroup>) : {}; } catch { return {}; }
  }
  const bytes = toByteArray(raw);
  if (!bytes || bytes.length < 2) return {};
  if (bytes[0] === GROUPS_MAGIC_0 && bytes[1] === GROUPS_MAGIC_1) { try { return decodeGroupsUncompressed(bytes); } catch { return {}; } }
  if (bytes[0] === GROUPS_ZLIB_MAGIC_0 && bytes[1] === GROUPS_ZLIB_MAGIC_1) {
    try { return decodeGroupsUncompressed(await runTransform(bytes.subarray(2), new DecompressionStream('deflate-raw'))); } catch { return {}; }
  }
  if (bytes[0] === 0x7b) {
    try { const p = JSON.parse(textDecoder.decode(bytes)) as unknown; return p && typeof p === 'object' && !Array.isArray(p) ? (p as Record<string, StrokeGroup>) : {}; } catch { return {}; }
  }
  return {};
}

export const encodeStrokesPayload = (strokes: ReadonlyArray<Stroke>, binary: boolean): string | Uint8Array =>
  binary ? encodeStrokesBlob(strokes) : JSON.stringify(strokes || []);

export const encodeGroupsPayload = (groups: Record<string, StrokeGroup> | null | undefined, binary: boolean): Promise<string | Uint8Array> =>
  binary ? encodeGroupsBlob(groups || {}) : Promise.resolve(JSON.stringify(groups || {}));

export function slimOrderTimelineForStorage(timeline: ReadonlyArray<OrderTimelineRecord> | null | undefined): OrderTimelineRecord[] {
  if (!Array.isArray(timeline)) return [];
  return timeline.filter((pt): pt is OrderTimelineRecord => Boolean(pt && typeof pt === 'object')).map((pt) => {
    const at = typeof pt.at === 'string' && pt.at.length >= 10 ? pt.at.slice(0, 10) : undefined;
    return { ...(at ? { at } : {}), drawingCount: Number(pt.drawingCount) || 0, dominantOrder: String(pt.dominantOrder || ''), dominantShare: Number(pt.dominantShare) || 0 };
  });
}
