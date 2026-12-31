/**
 * Lossless Binary Codecs for Freehand Phrases:
 * - Strokes reuse `'S2'` (`strokeCodec.ts`), aspect-preserved into `[0..1000]`.
 * - Metadata uses `'K2'` (`0x4B 0x32`), zero PII [R290], matched bit-for-bit in `sinosphere-core`.
 */
import type { Point, Stroke } from '$lib/types';
import {
  ByteWriter, STROKES_MAGIC_0, STROKES_MAGIC_1, decodeStrokesPayload, encodeStrokesBlob,
  q10, readByte, readUint16LE, readVarSint, readVarUint, toByteArray,
  type BinaryOrTextPayload, type ByteReader,
} from './strokeCodec';
import {
  normalizeCfCountry, normalizePointerType, normalizeUiLang, readDelta1Rle, readDelta2Rle,
  writeBitMask, writeDelta1Rle, writeDelta2Rle,
  type OsFamily, type PointerTypeCode, type UiLangMeta,
} from './drawingMetaCodec';

export const PHRASE_META_MAGIC_0 = 0x4b; // 'K'
export const PHRASE_META_MAGIC_1 = 0x32; // '2'

export interface PhraseStrokeInput {
  pts: Stroke;
  dt?: number[];
  p?: number[];
  tx?: number[];
  ty?: number[];
  gapMs?: number;
  pointerType?: 'mouse' | 'touch' | 'pen' | 'unknown';
}

export interface PhraseMetaPayload {
  dir: 'h' | 'v';
  pointerType: 'mouse' | 'touch' | 'pen' | 'unknown';
  canvasW: number;
  canvasH: number;
  rawBbox?: [number, number, number, number];
  strokeGapsMs: number[];
  dt?: number[][];
  pressure?: number[][];
  tiltX?: number[][];
  tiltY?: number[][];
  undoCount?: number;
  clearCount?: number;
  durationMs?: number;
  osFamily?: string;
  uiLang?: string;
  cfCountry?: string;
}

const FLAG_RAW_BBOX = 0x01, FLAG_DURATION = 0x02, FLAG_EDITS = 0x04, FLAG_COUNTRY = 0x08;
const FLAG_DT = 0x10, FLAG_PRESSURE = 0x20, FLAG_TILT = 0x40, FLAG_VERTICAL = 0x80;

const POINTERS: readonly PointerTypeCode[] = ['unknown', 'mouse', 'touch', 'pen'];
const LANGS: readonly UiLangMeta[] = ['unknown', 'en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'zh-HK'];
const OS_LIST: readonly OsFamily[] = ['unknown', 'ios', 'ipados', 'android', 'macos', 'windows', 'linux', 'chromeos'];
const POINTER_ID = new Map<string, number>(POINTERS.map((v, i) => [v, i]));
const LANG_ID = new Map<string, number>(LANGS.map((v, i) => [v, i]));
const OS_ID = new Map<string, number>(OS_LIST.map((v, i) => [v, i]));

const MAX_DUR = 600_000, MAX_DT = 60_000, MAX_STROKES_DEC = 1024, MAX_PTS_DEC = 4096, MAX_TOTAL_DEC = 65_536;
const clampInt = (v: unknown, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : min;
const fromQ10 = (q: number): number => (q === 0 ? 0 : q / 10);

/**
 * Aspect-preserving projection of freehand phrase strokes into `[0..1000]`
 * using `max(canvasW, canvasH)` so relative horizontal/vertical kerning is 100% preserved.
 */
export function normalizePhraseStrokes(
  strokes: ReadonlyArray<Stroke>,
  canvasW: number,
  canvasH: number
): { strokes: Stroke[]; rawBbox: [number, number, number, number] } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, found = false;
  for (const s of strokes || []) if (Array.isArray(s)) for (const pt of s) {
    if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    found = true;
    if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
  }
  if (!found) return { strokes: [], rawBbox: [0, 0, 0, 0] };

  const rawBbox: [number, number, number, number] = [fromQ10(q10(minX)), fromQ10(q10(minY)), fromQ10(q10(maxX)), fromQ10(q10(maxY))];
  const w = Number.isFinite(canvasW) && canvasW > 0 ? canvasW : Math.max(1, maxX - minX, 1000);
  const h = Number.isFinite(canvasH) && canvasH > 0 ? canvasH : Math.max(1, maxY - minY, 1000);
  const scale = 1000 / Math.max(w, h);
  const normalized: Stroke[] = [];
  for (const s of strokes) {
    if (!Array.isArray(s) || s.length === 0) continue;
    const out: Stroke = [];
    for (const pt of s) {
      if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
      out.push([fromQ10(q10(pt[0] * scale)), fromQ10(q10(pt[1] * scale))] as Point);
    }
    if (out.length > 0) normalized.push(out);
  }
  return { strokes: normalized, rawBbox };
}

export const encodePhraseStrokesBlob = (strokes: ReadonlyArray<Stroke>): Uint8Array => encodeStrokesBlob(strokes);

export function decodePhraseStrokesBlob(bytes: BinaryOrTextPayload): Stroke[] | null {
  if (bytes == null) return null;
  if (typeof bytes === 'string') {
    if (!bytes.trim().startsWith('[')) return null;
    try { const p = JSON.parse(bytes) as unknown; return Array.isArray(p) ? (p as Stroke[]) : null; } catch { return null; }
  }
  const arr = toByteArray(bytes);
  if (!arr || arr.length < 3 || arr[0] !== STROKES_MAGIC_0 || arr[1] !== STROKES_MAGIC_1) return null;
  const decoded = decodeStrokesPayload(arr);
  return decoded.length === 0 && arr[2] !== 0 ? null : decoded;
}

export function encodePhraseMetaBlob(meta: PhraseMetaPayload): Uint8Array {
  const dir: 'h' | 'v' = meta.dir === 'v' ? 'v' : 'h';
  const ptr = normalizePointerType(meta.pointerType);
  const uiLang = normalizeUiLang(meta.uiLang);
  const osId = OS_ID.get(String(meta.osFamily || 'unknown')) ?? 0;
  const canvasW = clampInt(meta.canvasW, 0, 65_535), canvasH = clampInt(meta.canvasH, 0, 65_535);
  const hasBbox = Boolean(meta.rawBbox?.length === 4 && meta.rawBbox.every((n) => typeof n === 'number' && Number.isFinite(n)));
  const dur = clampInt(meta.durationMs ?? 0, 0, MAX_DUR);
  const undo = clampInt(meta.undoCount ?? 0, 0, 255), clear = clampInt(meta.clearCount ?? 0, 0, 255);
  const country = normalizeCfCountry(meta.cfCountry);
  const gaps = Array.isArray(meta.strokeGapsMs) ? meta.strokeGapsMs : [];
  const dt = Array.isArray(meta.dt) && meta.dt.length > 0 ? meta.dt : null;
  const pArr = Array.isArray(meta.pressure) && meta.pressure.some((a) => Array.isArray(a) && a.length > 0) ? meta.pressure : null;
  const tArr = Array.isArray(meta.tiltX) && Array.isArray(meta.tiltY) && meta.tiltX.length === meta.tiltY.length &&
    meta.tiltX.some((a, i) => Array.isArray(a) && a.length > 0 && Array.isArray(meta.tiltY?.[i]) && meta.tiltY![i].length === a.length)
    ? { tx: meta.tiltX, ty: meta.tiltY } : null;

  const flags = (hasBbox ? FLAG_RAW_BBOX : 0) | (dur > 0 ? FLAG_DURATION : 0) | (undo > 0 || clear > 0 ? FLAG_EDITS : 0) |
    (country ? FLAG_COUNTRY : 0) | (dt ? FLAG_DT : 0) | (pArr ? FLAG_PRESSURE : 0) | (tArr ? FLAG_TILT : 0) | (dir === 'v' ? FLAG_VERTICAL : 0);

  const w = new ByteWriter(64 + gaps.length * 4);
  w.byte(PHRASE_META_MAGIC_0); w.byte(PHRASE_META_MAGIC_1); w.byte(flags);
  w.byte(((POINTER_ID.get(ptr) ?? 0) & 3) | (((LANG_ID.get(uiLang) ?? 0) & 15) << 2));
  w.byte(osId & 15);
  w.uint16LE(canvasW); w.uint16LE(canvasH);

  if (hasBbox && meta.rawBbox) {
    const qx0 = q10(Math.min(meta.rawBbox[0], meta.rawBbox[2])), qy0 = q10(Math.min(meta.rawBbox[1], meta.rawBbox[3]));
    w.varSint(qx0); w.varSint(qy0); w.varUint(q10(Math.max(meta.rawBbox[0], meta.rawBbox[2])) - qx0); w.varUint(q10(Math.max(meta.rawBbox[1], meta.rawBbox[3])) - qy0);
  }
  if (flags & FLAG_DURATION) w.varUint(dur);
  if (flags & FLAG_EDITS) { w.varUint(undo); w.varUint(clear); }
  if (flags & FLAG_COUNTRY) { w.byte(country.charCodeAt(0)); w.byte(country.charCodeAt(1)); }
  w.varUint(gaps.length);
  for (let i = 0; i < gaps.length; i++) w.varUint(clampInt(gaps[i], 0, MAX_DUR));

  if (dt) {
    w.varUint(dt.length);
    for (const s of dt) {
      const a = Array.isArray(s) ? s : [];
      w.varUint(a.length);
      for (let i = 1; i < a.length; i++) w.varUint(clampInt(a[i], 0, MAX_DT));
    }
  }
  if (pArr) {
    w.varUint(pArr.length);
    const mask = pArr.map((a) => Array.isArray(a) && a.length > 0);
    writeBitMask(w, mask);
    for (let s = 0; s < pArr.length; s++) if (mask[s]) { w.varUint(pArr[s].length); writeDelta2Rle(w, pArr[s].map((v) => clampInt(v, 0, 1000))); }
  }
  if (tArr) {
    w.varUint(tArr.tx.length);
    const mask = tArr.tx.map((a, i) => Array.isArray(a) && a.length > 0 && Array.isArray(tArr.ty[i]) && tArr.ty[i].length === a.length);
    writeBitMask(w, mask);
    for (let s = 0; s < tArr.tx.length; s++) if (mask[s]) {
      w.varUint(tArr.tx[s].length);
      writeDelta1Rle(w, tArr.tx[s].map((v) => clampInt(v, -90, 90)));
      writeDelta1Rle(w, tArr.ty[s].map((v) => clampInt(v, -90, 90)));
    }
  }
  return w.finish();
}

export function decodePhraseMetaBlob(bytes: BinaryOrTextPayload): PhraseMetaPayload | null {
  const arr = toByteArray(bytes);
  if (!arr || arr.length < 9 || arr[0] !== PHRASE_META_MAGIC_0 || arr[1] !== PHRASE_META_MAGIC_1) return null;
  try {
    const r: ByteReader = { bytes: arr, pos: 2 };
    const flags = readByte(r), p0 = readByte(r), p1 = readByte(r);
    const canvasW = readUint16LE(r), canvasH = readUint16LE(r);
    let rawBbox: [number, number, number, number] | undefined;
    if (flags & FLAG_RAW_BBOX) {
      const x0 = readVarSint(r), y0 = readVarSint(r), dx = readVarUint(r), dy = readVarUint(r);
      rawBbox = [fromQ10(x0), fromQ10(y0), fromQ10(x0 + dx), fromQ10(y0 + dy)];
    }
    const durationMs = flags & FLAG_DURATION ? readVarUint(r) : 0;
    const undoCount = flags & FLAG_EDITS ? readVarUint(r) : 0;
    const clearCount = flags & FLAG_EDITS ? readVarUint(r) : 0;
    let cfCountry = '';
    if (flags & FLAG_COUNTRY) {
      const c0 = readByte(r), c1 = readByte(r);
      if (c0 >= 65 && c0 <= 90 && c1 >= 65 && c1 <= 90) cfCountry = String.fromCharCode(c0, c1);
    }
    const gapCount = readVarUint(r);
    if (gapCount > MAX_STROKES_DEC) throw new Error('K2 gap limit');
    const strokeGapsMs = new Array<number>(gapCount);
    for (let i = 0; i < gapCount; i++) strokeGapsMs[i] = readVarUint(r);

    let dt: number[][] | undefined;
    if (flags & FLAG_DT) {
      const sc = readVarUint(r);
      if (sc > MAX_STROKES_DEC) throw new Error('K2 dt stroke limit');
      dt = new Array<number[]>(sc);
      for (let s = 0, total = 0; s < sc; s++) {
        const n = readVarUint(r);
        if (n > MAX_PTS_DEC || (total += n) > MAX_TOTAL_DEC) throw new Error('K2 dt point limit');
        const row = n > 0 ? [0] : [];
        for (let i = 1; i < n; i++) row.push(readVarUint(r));
        dt[s] = row;
      }
    }
    let pressure: number[][] | undefined;
    if (flags & FLAG_PRESSURE) {
      const sc = readVarUint(r);
      if (sc > MAX_STROKES_DEC) throw new Error('K2 pressure limit');
      const mask = new Uint8Array((sc + 7) >> 3);
      for (let b = 0; b < mask.length; b++) mask[b] = readByte(r);
      pressure = new Array<number[]>(sc);
      for (let s = 0, total = 0; s < sc; s++) {
        if ((mask[s >> 3] & (1 << (s & 7))) === 0) { pressure[s] = []; continue; }
        const n = readVarUint(r);
        if (n > MAX_PTS_DEC || (total += n) > MAX_TOTAL_DEC) throw new Error('K2 pressure point limit');
        pressure[s] = readDelta2Rle(r, n);
      }
    }
    let tiltX: number[][] | undefined, tiltY: number[][] | undefined;
    if (flags & FLAG_TILT) {
      const sc = readVarUint(r);
      if (sc > MAX_STROKES_DEC) throw new Error('K2 tilt limit');
      const mask = new Uint8Array((sc + 7) >> 3);
      for (let b = 0; b < mask.length; b++) mask[b] = readByte(r);
      tiltX = new Array<number[]>(sc); tiltY = new Array<number[]>(sc);
      for (let s = 0, total = 0; s < sc; s++) {
        if ((mask[s >> 3] & (1 << (s & 7))) === 0) { tiltX[s] = []; tiltY[s] = []; continue; }
        const n = readVarUint(r);
        if (n > MAX_PTS_DEC || (total += n) > MAX_TOTAL_DEC) throw new Error('K2 tilt point limit');
        tiltX[s] = readDelta1Rle(r, n); tiltY[s] = readDelta1Rle(r, n);
      }
    }
    return {
      dir: flags & FLAG_VERTICAL ? 'v' : 'h', pointerType: POINTERS[p0 & 3] ?? 'unknown', canvasW, canvasH,
      ...(rawBbox ? { rawBbox } : {}), strokeGapsMs, ...(dt ? { dt } : {}), ...(pressure ? { pressure } : {}),
      ...(tiltX && tiltY ? { tiltX, tiltY } : {}), undoCount, clearCount, durationMs,
      osFamily: OS_LIST[p1 & 15] ?? 'unknown', uiLang: LANGS[(p0 >>> 2) & 15] ?? 'unknown', cfCountry,
    };
  } catch { return null; }
}
