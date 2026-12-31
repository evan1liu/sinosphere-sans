/**
 * Lossless Compact Binary Drawing Telemetry Codec ('K1', magic 0x4B 0x31).
 * Reuses ByteWriter/ByteReader/toByteArray from strokeCodec.ts; zero changes to 'S2' blobs.
 */
import type { Point, Stroke } from '$lib/types';
import { ByteWriter, q10, readByte, readUint16LE, readVarSint, readVarUint, toByteArray, type ByteReader } from './strokeCodec';

export const DRAWING_META_MAGIC_0 = 0x4b, DRAWING_META_MAGIC_1 = 0x31; // 'K1'
export type PointerTypeCode = 'unknown' | 'mouse' | 'touch' | 'pen';
export type DrawingSurface = 'unknown' | 'session' | 'quick_draw' | 'letter';
export type UiLangMeta = 'unknown' | 'en' | 'zh-CN' | 'zh-TW' | 'ja' | 'ko' | 'zh-HK';
export type OsFamily = 'unknown' | 'ios' | 'ipados' | 'android' | 'macos' | 'windows' | 'linux' | 'chromeos';
export type RawBbox = [number, number, number, number];
export interface StrokeTimingMeta { gapMs: number; dt: number[]; pressure?: number[]; tiltX?: number[]; tiltY?: number[]; }
export interface DrawingMeta {
  pointerType: PointerTypeCode; surface: DrawingSurface; rawBbox: RawBbox | null;
  canvasCssW: number; dpr10: number; drawDurationMs: number; undoCount: number; clearCount: number;
  cfCountry: string; uiLang: UiLangMeta; osFamily: OsFamily; strokesTiming: StrokeTimingMeta[];
}
export interface ClientStrokeTimingPayload { g: number; dt: number[]; p?: number[]; tx?: number[]; ty?: number[]; }
export interface ClientDrawingMetaPayload {
  pointerType?: PointerTypeCode; surface?: DrawingSurface; canvasCssW?: number; dpr10?: number;
  drawDurationMs?: number; undoCount?: number; clearCount?: number; uiLang?: UiLangMeta; strokesTiming?: ClientStrokeTimingPayload[];
}
export interface ServerMetaContext { cfCountry?: string | null; userAgent?: string | null; cookieHeader?: string | null; acceptLanguage?: string | null; }

const FLAG_RAW_BBOX = 0x01, FLAG_CANVAS = 0x02, FLAG_DURATION = 0x04, FLAG_COUNTRY = 0x08;
const FLAG_TIMING = 0x10, FLAG_PRESSURE = 0x20, FLAG_TILT = 0x40, FLAG_EDITS = 0x80;
const POINTERS: readonly PointerTypeCode[] = ['unknown', 'mouse', 'touch', 'pen'];
const SURFACES: readonly DrawingSurface[] = ['unknown', 'session', 'quick_draw', 'letter'];
const LANGS: readonly UiLangMeta[] = ['unknown', 'en', 'zh-CN', 'zh-TW', 'ja', 'ko', 'zh-HK'];
const OS_LIST: readonly OsFamily[] = ['unknown', 'ios', 'ipados', 'android', 'macos', 'windows', 'linux', 'chromeos'];
const POINTER_ID = new Map<string, number>(POINTERS.map((v, i) => [v, i]));
const SURFACE_ID = new Map<string, number>(SURFACES.map((v, i) => [v, i]));
const LANG_ID = new Map<string, number>(LANGS.map((v, i) => [v, i]));
const OS_ID = new Map<string, number>(OS_LIST.map((v, i) => [v, i]));
const MAX_DUR = 600_000, MAX_DT = 60_000, MAX_STROKES_DEC = 1024, MAX_PTS_DEC = 4096, MAX_TOTAL_DEC = 65_536;
const clampInt = (v: unknown, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.round(v))) : min;
const fromQ10 = (q: number): number => (q === 0 ? 0 : q / 10);

const RLE_SHORT_MAX = 16;

export function writeSignedRle(w: ByteWriter, deltas: ReadonlyArray<number>): void {
  for (let i = 0, n = deltas.length; i < n;) {
    const d = deltas[i] | 0;
    if (d === 0) {
      let run = 1;
      while (i + run < n && (deltas[i + run] | 0) === 0) run++;
      if (run <= RLE_SHORT_MAX) w.varUint(run - 1);
      else { w.varUint(RLE_SHORT_MAX); w.varUint(run - RLE_SHORT_MAX - 1); }
      i += run;
    } else { w.varUint((((d << 1) ^ (d >> 31)) >>> 0) + RLE_SHORT_MAX); i++; }
  }
}

export function readSignedRle(r: ByteReader, n: number): number[] {
  const out = new Array<number>(n);
  for (let i = 0; i < n;) {
    const code = readVarUint(r);
    if (code < RLE_SHORT_MAX) {
      const run = code + 1;
      if (i + run > n) throw new Error('Invalid RLE run');
      for (let k = 0; k < run; k++) out[i++] = 0;
    } else if (code === RLE_SHORT_MAX) {
      const run = RLE_SHORT_MAX + 1 + readVarUint(r);
      if (run > n - i) throw new Error('Invalid RLE run');
      for (let k = 0; k < run; k++) out[i++] = 0;
    } else { const zz = code - RLE_SHORT_MAX; out[i++] = (zz >>> 1) ^ -(zz & 1); }
  }
  return out;
}

export function writeDelta1Rle(w: ByteWriter, values: ReadonlyArray<number>): void {
  const n = values.length;
  if (n === 0) return;
  w.varSint(values[0] | 0);
  if (n === 1) return;
  const d = new Array<number>(n - 1);
  for (let i = 1; i < n; i++) d[i - 1] = (values[i] | 0) - (values[i - 1] | 0);
  writeSignedRle(w, d);
}

export function readDelta1Rle(r: ByteReader, n: number): number[] {
  const out = new Array<number>(n);
  if (n === 0) return out;
  out[0] = readVarSint(r);
  if (n === 1) return out;
  const d = readSignedRle(r, n - 1);
  for (let i = 1; i < n; i++) out[i] = (out[i - 1] + d[i - 1]) | 0;
  return out;
}

export function writeDelta2Rle(w: ByteWriter, values: ReadonlyArray<number>): void {
  const n = values.length;
  if (n === 0) return;
  const p0 = values[0] | 0;
  w.varSint(p0);
  if (n === 1) return;
  const p1 = values[1] | 0;
  w.varSint(p1 - p0);
  if (n === 2) return;
  const d = new Array<number>(n - 2);
  let a = p0, b = p1;
  for (let i = 2; i < n; i++) { const c = values[i] | 0; d[i - 2] = c - (2 * b - a); a = b; b = c; }
  writeSignedRle(w, d);
}

export function readDelta2Rle(r: ByteReader, n: number): number[] {
  const out = new Array<number>(n);
  if (n === 0) return out;
  out[0] = readVarSint(r);
  if (n === 1) return out;
  out[1] = (out[0] + readVarSint(r)) | 0;
  if (n === 2) return out;
  const d = readSignedRle(r, n - 2);
  for (let i = 2; i < n; i++) out[i] = (2 * out[i - 1] - out[i - 2] + d[i - 2]) | 0;
  return out;
}

export const normalizePointerType = (v: unknown): PointerTypeCode => (typeof v === 'string' && POINTER_ID.has(v) ? (v as PointerTypeCode) : 'unknown');
export const normalizeDrawingSurface = (v: unknown): DrawingSurface => (typeof v === 'string' && SURFACE_ID.has(v) ? (v as DrawingSurface) : 'unknown');
export const normalizeUiLang = (v: unknown): UiLangMeta => (typeof v === 'string' && LANG_ID.has(v) ? (v as UiLangMeta) : 'unknown');
export const normalizeCfCountry = (v: unknown): string => { const c = typeof v === 'string' ? v.trim().toUpperCase() : ''; return /^[A-Z]{2}$/.test(c) ? c : ''; };

export function parseOsFamily(userAgent: string | null | undefined): OsFamily {
  const ua = typeof userAgent === 'string' ? userAgent.trim() : '';
  if (!ua) return 'unknown';
  if (/\bipad\b/i.test(ua)) return 'ipados';
  if (/\b(?:iphone|ipod)\b/i.test(ua) || /\b(?:cpu\s+iphone\s+os|cpu\s+os)\b/i.test(ua)) return 'ios';
  if (/\bandroid\b/i.test(ua)) return 'android';
  if (/\bcros\b/i.test(ua)) return 'chromeos';
  if (/\b(?:windows|win32|win64|wow64)\b/i.test(ua)) return 'windows';
  if (/\b(?:macintosh|mac\s+os\s+x|mac_powerpc)\b/i.test(ua)) return 'macos';
  return /\b(?:linux|x11|ubuntu|fedora|debian|freebsd)\b/i.test(ua) ? 'linux' : 'unknown';
}

export function parseUiLangFromHeaders(cookieHeader: string | null | undefined, acceptLanguage: string | null | undefined): UiLangMeta {
  const cm = typeof cookieHeader === 'string' ? /(?:^|;\s*)ss_lang=([^;]+)/.exec(cookieHeader) : null;
  if (cm?.[1]) { try { const d = decodeURIComponent(cm[1].trim()); if (LANG_ID.has(d) && d !== 'unknown') return d as UiLangMeta; } catch { /* ignore */ } }
  if (typeof acceptLanguage === 'string' && acceptLanguage) {
    for (const part of acceptLanguage.split(',')) {
      const low = (part.split(';')[0] || '').trim().toLowerCase();
      if (low.startsWith('ja')) return 'ja';
      if (low.startsWith('ko')) return 'ko';
      if (low.startsWith('yue')) return 'zh-HK';
      if (low.startsWith('zh')) {
        if (low.includes('-hk') || low.includes('-mo') || low.includes('yue')) return 'zh-HK';
        return (low.includes('hant') || low.includes('-tw')) ? 'zh-TW' : 'zh-CN';
      }
      if (low.startsWith('en')) return 'en';
    }
  }
  return 'unknown';
}

export function computeRawBbox(strokes: ReadonlyArray<Stroke> | null | undefined): RawBbox | null {
  if (!Array.isArray(strokes) || strokes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, found = false;
  for (const s of strokes) if (Array.isArray(s)) for (const pt of s) {
    if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
    found = true;
    if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
  }
  return found ? [fromQ10(q10(minX)), fromQ10(q10(minY)), fromQ10(q10(maxX)), fromQ10(q10(maxY))] : null;
}

export function invertFitBox(normalizedStrokes: ReadonlyArray<Stroke>, rawBbox: RawBbox): Stroke[] {
  const [minX, minY, maxX, maxY] = rawBbox;
  const invScale = Math.max(Math.max(1, maxX - minX), Math.max(1, maxY - minY), 260) / 740, cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return normalizedStrokes.map((s) => s.map(([nx, ny]): Point => [fromQ10(q10(cx + (nx - 500) * invScale)), fromQ10(q10(cy + (ny - 500) * invScale))]));
}

export function hasNonTrivialPressure(pressures: ReadonlyArray<ReadonlyArray<number> | undefined>): boolean {
  let first: number | null = null;
  for (const arr of pressures) if (arr) for (const v of arr) {
    if (v !== 0 && v !== 500 && v !== 1000) return true;
    if (first === null) first = v; else if (v !== first) return true;
  }
  return false;
}

export const hasNonZeroTilt = (txs: ReadonlyArray<ReadonlyArray<number> | undefined>, tys: ReadonlyArray<ReadonlyArray<number> | undefined>): boolean =>
  txs.some((tx, s) => Boolean(tx?.some((v) => v !== 0) || tys[s]?.some((v) => v !== 0)));
export const isDrawingMetaBlob = (raw: unknown): boolean => { const b = toByteArray(raw); return Boolean(b && b.length >= 5 && b[0] === DRAWING_META_MAGIC_0 && b[1] === DRAWING_META_MAGIC_1); };
export function writeBitMask(w: ByteWriter, flags: ReadonlyArray<boolean>): void {
  for (let b = 0; b < (flags.length + 7) >> 3; b++) { let m = 0; for (let bit = 0; bit < 8; bit++) if ((b << 3) + bit < flags.length && flags[(b << 3) + bit]) m |= 1 << bit; w.byte(m); }
}

export function encodeDrawingMeta(meta: DrawingMeta): Uint8Array {
  const timing = Array.isArray(meta.strokesTiming) ? meta.strokesTiming : [];
  const hasBbox = Boolean(meta.rawBbox?.length === 4 && meta.rawBbox.every((n) => typeof n === 'number' && Number.isFinite(n)));
  const cssW = clampInt(meta.canvasCssW, 0, 65_535), dpr10 = clampInt(meta.dpr10, 0, 255);
  const dur = clampInt(meta.drawDurationMs, 0, MAX_DUR), undo = clampInt(meta.undoCount, 0, 255), clear = clampInt(meta.clearCount, 0, 255);
  const country = normalizeCfCountry(meta.cfCountry);
  const pMask = timing.map((st) => Boolean(st?.dt?.length && st.pressure?.length === st.dt.length));
  const tMask = timing.map((st) => Boolean(st?.dt?.length && st.tiltX?.length === st.dt.length && st.tiltY?.length === st.dt.length));
  const hasP = pMask.some(Boolean), hasT = tMask.some(Boolean);
  const flags = (hasBbox ? FLAG_RAW_BBOX : 0) | (cssW > 0 || dpr10 > 0 ? FLAG_CANVAS : 0) | (dur > 0 ? FLAG_DURATION : 0) |
    (country ? FLAG_COUNTRY : 0) | (timing.length > 0 ? FLAG_TIMING : 0) | (hasP ? FLAG_PRESSURE : 0) | (hasT ? FLAG_TILT : 0) | (undo > 0 || clear > 0 ? FLAG_EDITS : 0);
  const w = new ByteWriter(32 + timing.reduce((s, st) => s + 4 + (st?.dt?.length || 0) * (1 + (hasP ? 1 : 0) + (hasT ? 1 : 0)), 0));
  w.byte(DRAWING_META_MAGIC_0); w.byte(DRAWING_META_MAGIC_1); w.byte(flags);
  w.byte(((POINTER_ID.get(meta.pointerType) ?? 0) & 3) | (((SURFACE_ID.get(meta.surface) ?? 0) & 3) << 2) | (((LANG_ID.get(meta.uiLang) ?? 0) & 15) << 4));
  w.byte((OS_ID.get(meta.osFamily) ?? 0) & 15);
  if (hasBbox && meta.rawBbox) {
    const qx0 = q10(Math.min(meta.rawBbox[0], meta.rawBbox[2])), qy0 = q10(Math.min(meta.rawBbox[1], meta.rawBbox[3]));
    w.varSint(qx0); w.varSint(qy0); w.varUint(q10(Math.max(meta.rawBbox[0], meta.rawBbox[2])) - qx0); w.varUint(q10(Math.max(meta.rawBbox[1], meta.rawBbox[3])) - qy0);
  }
  if (flags & FLAG_CANVAS) { w.uint16LE(cssW); w.byte(dpr10); }
  if (flags & FLAG_DURATION) w.varUint(dur);
  if (flags & FLAG_EDITS) { w.varUint(undo); w.varUint(clear); }
  if (flags & FLAG_COUNTRY) { w.byte(country.charCodeAt(0)); w.byte(country.charCodeAt(1)); }
  if (flags & FLAG_TIMING) {
    w.varUint(timing.length);
    for (const st of timing) { const dt = Array.isArray(st?.dt) ? st.dt : []; w.varUint(clampInt(st?.gapMs, 0, MAX_DUR)); w.varUint(dt.length); for (let i = 1; i < dt.length; i++) w.varUint(clampInt(dt[i], 0, MAX_DT)); }
    if (hasP) { writeBitMask(w, pMask); for (let s = 0; s < timing.length; s++) if (pMask[s]) writeDelta2Rle(w, timing[s].pressure!.map((v) => clampInt(v, 0, 1000))); }
    if (hasT) { writeBitMask(w, tMask); for (let s = 0; s < timing.length; s++) if (tMask[s]) { writeDelta1Rle(w, timing[s].tiltX!.map((v) => clampInt(v, -90, 90))); writeDelta1Rle(w, timing[s].tiltY!.map((v) => clampInt(v, -90, 90))); } }
  }
  return w.finish();
}

export function decodeDrawingMeta(raw: unknown): DrawingMeta | null {
  const bytes = toByteArray(raw);
  if (!bytes || bytes.length < 5 || bytes[0] !== DRAWING_META_MAGIC_0 || bytes[1] !== DRAWING_META_MAGIC_1) return null;
  try {
    const r: ByteReader = { bytes, pos: 2 }, flags = readByte(r), p0 = readByte(r), p1 = readByte(r);
    let rawBbox: RawBbox | null = null;
    if (flags & FLAG_RAW_BBOX) { const x0 = readVarSint(r), y0 = readVarSint(r), dx = readVarUint(r), dy = readVarUint(r); rawBbox = [fromQ10(x0), fromQ10(y0), fromQ10(x0 + dx), fromQ10(y0 + dy)]; }
    const canvasCssW = (flags & FLAG_CANVAS) ? readUint16LE(r) : 0, dpr10 = (flags & FLAG_CANVAS) ? readByte(r) : 0;
    const drawDurationMs = (flags & FLAG_DURATION) ? readVarUint(r) : 0;
    const undoCount = (flags & FLAG_EDITS) ? readVarUint(r) : 0, clearCount = (flags & FLAG_EDITS) ? readVarUint(r) : 0;
    let cfCountry = '';
    if (flags & FLAG_COUNTRY) { const c0 = readByte(r), c1 = readByte(r); if (c0 >= 65 && c0 <= 90 && c1 >= 65 && c1 <= 90) cfCountry = String.fromCharCode(c0, c1); }
    const strokesTiming: StrokeTimingMeta[] = [];
    if (flags & FLAG_TIMING) {
      const sc = readVarUint(r);
      if (sc > MAX_STROKES_DEC) throw new Error('Stroke count limit');
      const ptCounts = new Array<number>(sc);
      let total = 0;
      for (let s = 0; s < sc; s++) {
        const gapMs = readVarUint(r), n = readVarUint(r);
        if (n > MAX_PTS_DEC || (total += n) > MAX_TOTAL_DEC) throw new Error('Point limit');
        ptCounts[s] = n; const dt = n > 0 ? [0] : []; for (let i = 1; i < n; i++) dt.push(readVarUint(r));
        strokesTiming.push({ gapMs, dt });
      }
      const readMask = () => { const m = new Uint8Array((sc + 7) >> 3); for (let b = 0; b < m.length; b++) m[b] = readByte(r); return m; };
      if (flags & FLAG_PRESSURE) { const m = readMask(); for (let s = 0; s < sc; s++) if ((m[s >> 3] & (1 << (s & 7))) && ptCounts[s] > 0) strokesTiming[s].pressure = readDelta2Rle(r, ptCounts[s]); }
      if (flags & FLAG_TILT) { const m = readMask(); for (let s = 0; s < sc; s++) if ((m[s >> 3] & (1 << (s & 7))) && ptCounts[s] > 0) { strokesTiming[s].tiltX = readDelta1Rle(r, ptCounts[s]); strokesTiming[s].tiltY = readDelta1Rle(r, ptCounts[s]); } }
    }
    return {
      pointerType: POINTERS[p0 & 3] ?? 'unknown', surface: SURFACES[(p0 >>> 2) & 3] ?? 'unknown', rawBbox, canvasCssW, dpr10,
      drawDurationMs, undoCount, clearCount, cfCountry, uiLang: LANGS[(p0 >>> 4) & 15] ?? 'unknown', osFamily: OS_LIST[p1 & 15] ?? 'unknown', strokesTiming,
    };
  } catch { return null; }
}

export function sanitizeDrawingMeta(rawMeta: unknown, rawStrokes: ReadonlyArray<Stroke>, ctx: ServerMetaContext = {}): DrawingMeta {
  const obj = rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? (rawMeta as Record<string, unknown>) : null;
  const pointerType = normalizePointerType(obj?.pointerType), payloadLang = normalizeUiLang(obj?.uiLang);
  const dpr10 = typeof obj?.dpr10 === 'number' && Number.isFinite(obj.dpr10) ? clampInt(obj.dpr10, 0, 255) : typeof obj?.dpr === 'number' && Number.isFinite(obj.dpr) ? clampInt(obj.dpr * 10, 0, 255) : 0;
  let strokesTiming: StrokeTimingMeta[] = [];
  if (Array.isArray(obj?.strokesTiming) && obj.strokesTiming.length === rawStrokes.length && rawStrokes.length > 0) {
    const parsed: StrokeTimingMeta[] = [], candP: Array<number[] | undefined> = [], candTx: Array<number[] | undefined> = [], candTy: Array<number[] | undefined> = [];
    let ok = true;
    for (let s = 0; s < rawStrokes.length; s++) {
      const n = Array.isArray(rawStrokes[s]) ? rawStrokes[s].length : 0, item = obj.strokesTiming[s];
      if (!item || typeof item !== 'object' || Array.isArray(item)) { ok = false; break; }
      const rec = item as Record<string, unknown>;
      if (!Array.isArray(rec.dt) || rec.dt.length !== n) { ok = false; break; }
      parsed.push({ gapMs: s === 0 ? 0 : clampInt(rec.gapMs ?? rec.g, 0, MAX_DUR), dt: n > 0 ? [0, ...rec.dt.slice(1).map((v) => clampInt(v, 0, MAX_DT))] : [] });
      const rp = rec.pressure ?? rec.p, rtx = rec.tiltX ?? rec.tx, rty = rec.tiltY ?? rec.ty;
      candP.push(Array.isArray(rp) && rp.length === n && n > 0 ? rp.map((v) => clampInt(v, 0, 1000)) : undefined);
      const hasT = Array.isArray(rtx) && Array.isArray(rty) && rtx.length === n && rty.length === n && n > 0;
      candTx.push(hasT ? rtx.map((v) => clampInt(v, -90, 90)) : undefined); candTy.push(hasT ? rty.map((v) => clampInt(v, -90, 90)) : undefined);
    }
    if (ok) {
      const keepP = pointerType === 'pen' || hasNonTrivialPressure(candP), keepT = hasNonZeroTilt(candTx, candTy);
      for (let s = 0; s < parsed.length; s++) { if (keepP && candP[s]) parsed[s].pressure = candP[s]; if (keepT && candTx[s] && candTy[s]) { parsed[s].tiltX = candTx[s]; parsed[s].tiltY = candTy[s]; } }
      strokesTiming = parsed;
    }
  }
  return {
    pointerType, surface: normalizeDrawingSurface(obj?.surface), rawBbox: computeRawBbox(rawStrokes),
    canvasCssW: clampInt(obj?.canvasCssW, 0, 65_535), dpr10, drawDurationMs: clampInt(obj?.drawDurationMs, 0, MAX_DUR),
    undoCount: clampInt(obj?.undoCount, 0, 255), clearCount: clampInt(obj?.clearCount, 0, 255), cfCountry: normalizeCfCountry(ctx.cfCountry),
    uiLang: payloadLang !== 'unknown' ? payloadLang : parseUiLangFromHeaders(ctx.cookieHeader, ctx.acceptLanguage), osFamily: parseOsFamily(ctx.userAgent), strokesTiming,
  };
}

export const buildDrawingMetaBlob = (rawMeta: unknown, rawStrokes: ReadonlyArray<Stroke>, ctx: ServerMetaContext = {}): Uint8Array | null => {
  try { return encodeDrawingMeta(sanitizeDrawingMeta(rawMeta, rawStrokes, ctx)); }
  catch { try { return encodeDrawingMeta(sanitizeDrawingMeta(null, rawStrokes, ctx)); } catch { return null; } }
};
