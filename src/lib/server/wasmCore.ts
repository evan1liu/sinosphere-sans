/**
 * Lazy singleton Cloudflare Workers (`workerd`) + Node/Vitest bridge to `sinosphere-wasm`.
 *
 * Uses static CompiledWasm import (`#sinosphere-wasm`) so `workerd` instantiates via
 * `new WebAssembly.Instance(wasmModule)` with zero dynamic `WebAssembly.compile(bytes)`.
 * Automatically falls back to pure TypeScript `src/lib/domain/*` if WASM is unavailable.
 */
import wasmAsset from '#sinosphere-wasm';
import type { Stroke } from '$lib/types';
import {
  applyDrawingToGlyph as applyDrawingToGlyphTs,
  recomputeGlyphFromDrawings as recomputeGlyphFromDrawingsTs,
  type ApplyDrawingResult,
  type GlyphState,
  type RawDrawingRecord,
  type RecomputedGlyphState,
} from '$lib/domain/averaging';
import {
  decodeDrawingMeta as decodeDrawingMetaTs,
  encodeDrawingMeta as encodeDrawingMetaTs,
  type DrawingMeta,
} from '$lib/domain/drawingMetaCodec';
import {
  buildTrueTypeFont as buildTrueTypeFontTs,
  type FontBuildOptions,
  type FontGlyphEntry,
} from '$lib/domain/fontBuilder';
import { isValidEmBox, type EmBox } from '$lib/domain/glyphBox';
import {
  decodeStrokesPayload as decodeStrokesPayloadTs,
  encodeStrokesBlob as encodeStrokesBlobTs,
  toByteArray,
} from '$lib/domain/strokeCodec';

interface SinosphereWasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  result_ptr(): number;
  result_len(): number;
  error_ptr(): number;
  error_len(): number;
  encode_strokes_s2(ptr: number, len: number): number;
  decode_strokes_s2(ptr: number, len: number): number;
  encode_meta_k1(ptr: number, len: number): number;
  decode_meta_k1(ptr: number, len: number): number;
  recompute_glyph_json(ptr: number, len: number): number;
  apply_drawing_json(ptr: number, len: number): number;
  build_ttf_from_json(ptr: number, len: number): number;
  build_ttf_from_bin(ptr: number, len: number): number;
  encode_streaming_glyph_bin(ptr: number, len: number): number;
  render_run_og_png(ptr: number, len: number): number;
  render_letter_og_png(ptr: number, len: number): number;
}

export interface StreamingGlyphEncoded {
  empty: boolean;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  numPoints: number;
  numContours: number;
  advanceWidth: number;
  lsb: number;
  glyfBytes: Uint8Array;
}

export interface OgGlyphItemInput {
  glyphId?: string;
  strokes: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  emBox?: readonly [number, number, number, number] | null;
}

export interface RunOgPngInput {
  id?: string;
  title?: string;
  urlLabel?: string;
  items: ReadonlyArray<OgGlyphItemInput>;
}

export interface LetterOgTokenInput {
  kind: 'glyph' | 'space' | 'newline';
  strokes?: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
  emBox?: readonly [number, number, number, number] | null;
}

export interface LetterOgPngInput {
  id?: string;
  paper: string;
  ink: string;
  dir: 'h' | 'v';
  sealColor?: string;
  urlLabel?: string;
  tokens: ReadonlyArray<LetterOgTokenInput>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
let cachedExports: SinosphereWasmExports | null | undefined;
let initErrorLogged = false;

function getWasmExports(): SinosphereWasmExports | null {
  if (cachedExports !== undefined) return cachedExports;
  try {
    if (!(wasmAsset instanceof WebAssembly.Module)) {
      throw new Error('Static WebAssembly.Module unavailable in current runtime');
    }
    cachedExports = new WebAssembly.Instance(wasmAsset).exports as SinosphereWasmExports;
    return cachedExports;
  } catch (err) {
    cachedExports = null;
    if (!initErrorLogged) {
      initErrorLogged = true;
      console.warn('[wasmCore] falling back to pure TS engine:', (err as Error)?.message || err);
    }
    return null;
  }
}

export function isWasmCoreReady(): boolean {
  return getWasmExports() !== null;
}

function callWasm(
  exports: SinosphereWasmExports,
  fn: (ptr: number, len: number) => number,
  input: Uint8Array
): Uint8Array {
  const len = input.byteLength;
  const inPtr = len > 0 ? exports.alloc(len) : 0;
  try {
    if (len > 0) new Uint8Array(exports.memory.buffer, inPtr, len).set(input);
    if (fn(inPtr, len) !== 1) {
      const ePtr = exports.error_ptr(), eLen = exports.error_len();
      const msg = eLen > 0 ? textDecoder.decode(new Uint8Array(exports.memory.buffer, ePtr, eLen)) : 'WASM call failed';
      throw new Error(msg);
    }
    const rPtr = exports.result_ptr(), rLen = exports.result_len();
    return rLen > 0 ? new Uint8Array(exports.memory.buffer, rPtr, rLen).slice() : new Uint8Array(0);
  } finally {
    if (len > 0 && inPtr !== 0) exports.dealloc(inPtr, len);
  }
}

function normalizePayloadForJson(raw: unknown): unknown {
  if (raw == null || typeof raw === 'string' || Array.isArray(raw)) return raw;
  const bytes = toByteArray(raw);
  return bytes ? Array.from(bytes) : raw;
}

function normalizeRawDrawings(rawDrawings: ReadonlyArray<RawDrawingRecord> | null | undefined): RawDrawingRecord[] {
  if (!Array.isArray(rawDrawings)) return [];
  return rawDrawings.map((rec) => {
    if (!rec) return rec;
    const normA = rec.strokes_json != null && typeof rec.strokes_json !== 'string' && !Array.isArray(rec.strokes_json);
    const normB = rec.strokesJson != null && typeof rec.strokesJson !== 'string' && !Array.isArray(rec.strokesJson);
    if (!normA && !normB) return rec;
    return {
      ...rec,
      ...(normA ? { strokes_json: normalizePayloadForJson(rec.strokes_json) } : {}),
      ...(normB ? { strokesJson: normalizePayloadForJson(rec.strokesJson) } : {}),
    };
  });
}

export function encodeStrokesS2Wasm(strokes: ReadonlyArray<Stroke>): Uint8Array {
  const exp = getWasmExports();
  if (!exp) return encodeStrokesBlobTs(strokes);
  return callWasm(exp, exp.encode_strokes_s2, textEncoder.encode(JSON.stringify(strokes || [])));
}

export function decodeStrokesS2Wasm(raw: Uint8Array): Stroke[] {
  const exp = getWasmExports();
  if (!exp) return decodeStrokesPayloadTs(raw);
  try {
    return JSON.parse(textDecoder.decode(callWasm(exp, exp.decode_strokes_s2, raw))) as Stroke[];
  } catch {
    return [];
  }
}

export function encodeMetaK1Wasm(meta: DrawingMeta): Uint8Array {
  const exp = getWasmExports();
  if (!exp) return encodeDrawingMetaTs(meta);
  return callWasm(exp, exp.encode_meta_k1, textEncoder.encode(JSON.stringify(meta)));
}

export function decodeMetaK1Wasm(raw: Uint8Array): DrawingMeta | null {
  const exp = getWasmExports();
  if (!exp) return decodeDrawingMetaTs(raw);
  try {
    return JSON.parse(textDecoder.decode(callWasm(exp, exp.decode_meta_k1, raw))) as DrawingMeta;
  } catch {
    return null;
  }
}

export function recomputeGlyphFromDrawingsFast(
  meta: { id?: string; glyphId?: string; char?: string } | null | undefined,
  rawDrawings: ReadonlyArray<RawDrawingRecord> | null | undefined,
  opts: { pull?: number; drawingCount?: number; referenceStrokes?: Stroke[]; referenceCount?: number } = {}
): RecomputedGlyphState {
  const exp = getWasmExports();
  if (!exp) return recomputeGlyphFromDrawingsTs(meta, rawDrawings, opts);
  const payload = JSON.stringify({
    meta: meta ?? null,
    rawDrawings: normalizeRawDrawings(rawDrawings),
    opts: { ...opts, fallbackNowIso: new Date().toISOString() },
  });
  const out = callWasm(exp, exp.recompute_glyph_json, textEncoder.encode(payload));
  return JSON.parse(textDecoder.decode(out)) as RecomputedGlyphState;
}

export function applyDrawingToGlyphFast(
  state: GlyphState,
  rawStrokes: unknown,
  opts: { region?: string; nowIso?: string; pull?: number } = {}
): ApplyDrawingResult {
  const exp = getWasmExports();
  if (!exp) return applyDrawingToGlyphTs(state, rawStrokes, opts);
  const payload = JSON.stringify({
    state,
    rawStrokes: rawStrokes === undefined ? null : rawStrokes,
    opts: { ...opts, nowIso: opts.nowIso ?? new Date().toISOString() },
  });
  const out = callWasm(exp, exp.apply_drawing_json, textEncoder.encode(payload));
  return JSON.parse(textDecoder.decode(out)) as ApplyDrawingResult;
}

function sanitizeFontBuildOpts(opts: FontBuildOptions, timestamp: number): Record<string, unknown> {
  const kerningPairs = Array.isArray(opts.kerningPairs)
    ? opts.kerningPairs.filter(
        (p) => p && Number.isInteger(p.leftCp) && Number.isInteger(p.rightCp) && Number.isFinite(p.value)
      )
    : undefined;
  return { ...opts, timestamp, ...(kerningPairs ? { kerningPairs } : {}) };
}

export function buildTrueTypeFontJsonWasm(
  glyphEntries: Iterable<FontGlyphEntry> = [],
  opts: FontBuildOptions = {}
): Uint8Array {
  const exp = getWasmExports();
  if (!exp) return buildTrueTypeFontTs(glyphEntries, opts);
  const entries = Array.isArray(glyphEntries) ? glyphEntries : Array.from(glyphEntries);
  const timestamp =
    opts.timestamp instanceof Date
      ? opts.timestamp.getTime()
      : typeof opts.timestamp === 'number' && Number.isFinite(opts.timestamp)
        ? opts.timestamp
        : Date.now();
  return callWasm(
    exp,
    exp.build_ttf_from_json,
    textEncoder.encode(JSON.stringify({ entries, opts: sanitizeFontBuildOpts(opts, timestamp) }))
  );
}

export function buildTrueTypeFontFast(
  glyphEntries: Iterable<FontGlyphEntry> = [],
  opts: FontBuildOptions = {}
): Uint8Array {
  const exp = getWasmExports();
  if (!exp) return buildTrueTypeFontTs(glyphEntries, opts);
  const entries = Array.isArray(glyphEntries) ? glyphEntries : Array.from(glyphEntries);
  const timestamp =
    opts.timestamp instanceof Date
      ? opts.timestamp.getTime()
      : typeof opts.timestamp === 'number' && Number.isFinite(opts.timestamp)
        ? opts.timestamp
        : Date.now();
  const optsBytes = textEncoder.encode(JSON.stringify(sanitizeFontBuildOpts(opts, timestamp)));
  let totalBytes = 4 + optsBytes.byteLength + 4;
  const parsed: Array<{
    cp: number; flags: number; adv: number; lines: ReadonlyArray<Stroke>;
    crowdRawBbox?: EmBox; k1Count?: number;
  }> = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    const cp = typeof e.codepoint === 'number' && Number.isInteger(e.codepoint)
      ? e.codepoint : typeof e.char === 'string' && e.char.length > 0 ? (e.char.codePointAt(0) ?? -1) : -1;
    if (cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) || cp === 0xffff) continue;
    const hasAdv = typeof e.advanceWidth === 'number' && Number.isFinite(e.advanceWidth) && e.advanceWidth >= 0;
    const isContours = Array.isArray(e.contours);
    const hasBox = !isContours && isValidEmBox(e.crowdRawBbox) && typeof e.k1Count === 'number' && Number.isFinite(e.k1Count) && e.k1Count > 0;
    const lines = isContours ? e.contours! : Array.isArray(e.strokes) ? e.strokes! : [];
    parsed.push({
      cp,
      flags: (hasAdv ? 1 : 0) | (isContours ? 2 : 0) | (hasBox ? 4 : 0),
      adv: hasAdv ? e.advanceWidth! : 0,
      lines,
      ...(hasBox ? { crowdRawBbox: e.crowdRawBbox!, k1Count: e.k1Count! } : {}),
    });
    totalBytes += 4 + 1 + (hasAdv ? 8 : 0) + (hasBox ? 40 : 0) + 4;
    for (let s = 0; s < lines.length; s++) totalBytes += 4 + (lines[s]?.length || 0) * 16;
  }
  const buf = new Uint8Array(totalBytes);
  const dv = new DataView(buf.buffer);
  let pos = 0;
  dv.setUint32(pos, optsBytes.byteLength, true); pos += 4;
  buf.set(optsBytes, pos); pos += optsBytes.byteLength;
  dv.setUint32(pos, parsed.length, true); pos += 4;
  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    dv.setUint32(pos, p.cp, true); pos += 4;
    buf[pos++] = p.flags;
    if (p.flags & 1) { dv.setFloat64(pos, p.adv, true); pos += 8; }
    if (p.flags & 4) {
      const b = p.crowdRawBbox!;
      dv.setFloat64(pos, b[0], true); pos += 8;
      dv.setFloat64(pos, b[1], true); pos += 8;
      dv.setFloat64(pos, b[2], true); pos += 8;
      dv.setFloat64(pos, b[3], true); pos += 8;
      dv.setFloat64(pos, p.k1Count!, true); pos += 8;
    }
    dv.setUint32(pos, p.lines.length, true); pos += 4;
    for (let s = 0; s < p.lines.length; s++) {
      const line = p.lines[s] || [];
      dv.setUint32(pos, line.length, true); pos += 4;
      for (let k = 0; k < line.length; k++) {
        dv.setFloat64(pos, line[k][0], true); pos += 8;
        dv.setFloat64(pos, line[k][1], true); pos += 8;
      }
    }
  }
  return callWasm(exp, exp.build_ttf_from_bin, buf);
}

export function encodeStreamingGlyphFast(
  cp: number,
  strokes: ReadonlyArray<Stroke>,
  simplifyTol?: number,
  crowdRawBbox?: EmBox | null,
  k1Count?: number
): StreamingGlyphEncoded | null {
  const exp = getWasmExports();
  if (!exp) return null;
  const payloadObj: Record<string, unknown> = { cp, strokes };
  if (simplifyTol !== undefined) payloadObj.simplifyTol = simplifyTol;
  if (isValidEmBox(crowdRawBbox) && typeof k1Count === 'number' && Number.isFinite(k1Count) && k1Count > 0) {
    payloadObj.crowdRawBbox = crowdRawBbox;
    payloadObj.k1Count = k1Count;
  }
  const raw = callWasm(exp, exp.encode_streaming_glyph_bin, textEncoder.encode(JSON.stringify(payloadObj)));
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  return {
    empty: raw[0] !== 0,
    xMin: dv.getInt16(1, true),
    yMin: dv.getInt16(3, true),
    xMax: dv.getInt16(5, true),
    yMax: dv.getInt16(7, true),
    numPoints: dv.getUint16(9, true),
    numContours: dv.getUint16(11, true),
    advanceWidth: dv.getUint16(13, true),
    lsb: dv.getInt16(15, true),
    glyfBytes: raw.subarray(17),
  };
}

export async function renderRunOgPngWasm(input: RunOgPngInput): Promise<Uint8Array> {
  const exp = getWasmExports();
  if (!exp) throw new Error('sinosphere-wasm is unavailable for OG PNG rendering');
  return callWasm(exp, exp.render_run_og_png, textEncoder.encode(JSON.stringify(input ?? { items: [] })));
}

export async function renderLetterOgPngWasm(input: LetterOgPngInput): Promise<Uint8Array> {
  const exp = getWasmExports();
  if (!exp) throw new Error('sinosphere-wasm is unavailable for OG PNG rendering');
  return callWasm(
    exp,
    exp.render_letter_og_png,
    textEncoder.encode(JSON.stringify(input ?? { paper: 'washi', ink: 'sumi', dir: 'h', tokens: [] }))
  );
}
