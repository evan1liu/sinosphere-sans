/**
 * Generalized Optical Framing & Density Estimation for Ghost Guides & Drawn Cards (`[R268]`, `[R325]`).
 * Single cached offscreen canvas probe measures both true ink bbox (uniform optical auto-fit)
 * and H/V scanline ink-run crossings (Stroke-1 density estimation across all 134,697 Unicode 18.0 chars).
 */

import type { Stroke } from '$lib/types';

export const GHOST_BASE_FONT_RATIO = 0.78;
export const GHOST_TARGET_INK_RATIO = 0.78;
export const GHOST_MIN_SCALE = 0.55;
export const GHOST_MAX_SCALE = 1.5;
export const GHOST_MIN_UPSCALE_EXTENT = 0.35;
export const GHOST_FALLBACK_DRAW_Y_RATIO = 0.515;

export const CARD_DEFAULT_VIEWBOX_SIZE = 840;
export const CARD_MIN_VIEWBOX_SIZE = 720;
export const CARD_MAX_VIEWBOX_SIZE = 1120;
export const CARD_TARGET_FILL_RATIO = 0.92;
export const CARD_MIN_TIGHTEN_SPAN = 360;

const CJK_STACK = '"PingFang TC", "Hiragino Sans", "PingFang SC", "Apple SD Gothic Neo", "Microsoft JhengHei", "Malgun Gothic"';
const BMP_GHOST_FONT = `${CJK_STACK}, "SinosphereExt", sans-serif`;
const EXT_GHOST_FONT = `"SinosphereExt", ${CJK_STACK}, sans-serif`;

export const GHOST_PROBE_SIZE = 256;
const PROBE_SIZE = GHOST_PROBE_SIZE, PROBE_EM = 128, PROBE_ORIGIN_X = 128, PROBE_ORIGIN_Y = 178;
const PROBE_ALPHA_THRESHOLD = 12, PROBE_CROSS_THRESHOLD = 128, CACHE_LIMIT = 1000;

export interface InkBounds { minX: number; minY: number; maxX: number; maxY: number; }
export interface CrossingStats { meanH: number; p90H: number; meanV: number; p90V: number; }
export interface ProbeMetrics { ink: InkBounds; probeEm: number; originX: number; originY: number; crossings?: CrossingStats | null; }
export interface GhostOpticalOptions { baseFontRatio?: number; targetInkRatio?: number; minScale?: number; maxScale?: number; minUpscaleExtent?: number; }
export interface GhostOpticalTransform {
  fontSizeRatio: number; scale: number; drawXRatio: number; drawYRatio: number;
  estimatedStrokeCount: number; measured: boolean;
}
export interface CardViewBoxFrame { x: number; y: number; size: number; viewBox: string; }

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const r1 = (n: number): number => Math.round(n * 10) / 10;

export function resolveGhostFontFamily(char: string): string {
  return (char ? (char.codePointAt(0) ?? 0) : 0) > 0xffff ? EXT_GHOST_FONT : BMP_GHOST_FONT;
}

export function estimateStrokeCountFromCrossings(stats: CrossingStats | null | undefined): number {
  if (!stats) return 0;
  const { meanH, p90H, meanV, p90V } = stats;
  if (![meanH, p90H, meanV, p90V].every((v) => Number.isFinite(v) && v >= 0)) return 0;
  const areaDensity = 0.65 * (meanH * meanV) + 0.35 * (p90H * p90V);
  if (areaDensity <= 0) return 0;
  return Math.round(clamp(0.96 * areaDensity, 1, 72));
}

export function computeGhostOpticalFit(probe: ProbeMetrics | null, opts: GhostOpticalOptions = {}): GhostOpticalTransform {
  const baseFontRatio = opts.baseFontRatio ?? GHOST_BASE_FONT_RATIO;
  const targetInkRatio = opts.targetInkRatio ?? GHOST_TARGET_INK_RATIO;
  const minScale = opts.minScale ?? GHOST_MIN_SCALE;
  const maxScale = opts.maxScale ?? GHOST_MAX_SCALE;
  const minUpscaleExtent = opts.minUpscaleExtent ?? GHOST_MIN_UPSCALE_EXTENT;
  const fallback: GhostOpticalTransform = {
    fontSizeRatio: baseFontRatio, scale: 1, drawXRatio: 0.5, drawYRatio: GHOST_FALLBACK_DRAW_Y_RATIO,
    estimatedStrokeCount: 0, measured: false,
  };
  if (!probe || !Number.isFinite(probe.probeEm) || probe.probeEm <= 0) return fallback;
  const { ink, probeEm, originX, originY, crossings } = probe;
  const inkW = ink.maxX - ink.minX, inkH = ink.maxY - ink.minY;
  if (!Number.isFinite(inkW) || !Number.isFinite(inkH) || inkW <= 0 || inkH <= 0) return fallback;

  const maxExtent = Math.max(inkW / probeEm, inkH / probeEm);
  if (!Number.isFinite(maxExtent) || maxExtent <= 0) return fallback;

  const scale = maxExtent >= minUpscaleExtent ? clamp(targetInkRatio / maxExtent / baseFontRatio, minScale, maxScale) : 1;
  const fontSizeRatio = baseFontRatio * scale;
  const offsetX = ((ink.minX + ink.maxX) * 0.5 - originX) / probeEm;
  const offsetY = ((ink.minY + ink.maxY) * 0.5 - originY) / probeEm;
  return {
    fontSizeRatio, scale,
    drawXRatio: clamp(0.5 - offsetX * fontSizeRatio, -0.25, 1.25),
    drawYRatio: clamp(0.5 - offsetY * fontSizeRatio, -0.5, 1.8),
    estimatedStrokeCount: estimateStrokeCountFromCrossings(crossings),
    measured: true,
  };
}

function summarizeRuns(arr: number[]): { mean: number; p90: number } {
  arr.sort((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) sum += arr[i];
  return { mean: sum / arr.length, p90: arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * 0.9))] };
}

function countAxisCrossings(rgba: ArrayLike<number>, width: number, ink: InkBounds, threshold: number): CrossingStats | null {
  const hRuns: number[] = [], vRuns: number[] = [];
  for (let y = ink.minY; y < ink.maxY; y++) {
    const row = y * width * 4;
    let runs = 0, inRun = false;
    for (let x = ink.minX; x < ink.maxX; x++) {
      const solid = (rgba[row + x * 4 + 3] ?? 0) >= threshold;
      if (solid && !inRun) { runs++; inRun = true; } else if (!solid) inRun = false;
    }
    if (runs > 0) hRuns.push(runs);
  }
  for (let x = ink.minX; x < ink.maxX; x++) {
    let runs = 0, inRun = false;
    for (let y = ink.minY; y < ink.maxY; y++) {
      const solid = (rgba[(y * width + x) * 4 + 3] ?? 0) >= threshold;
      if (solid && !inRun) { runs++; inRun = true; } else if (!solid) inRun = false;
    }
    if (runs > 0) vRuns.push(runs);
  }
  if (!hRuns.length || !vRuns.length) return null;
  const h = summarizeRuns(hRuns), v = summarizeRuns(vRuns);
  return { meanH: h.mean, p90H: h.p90, meanV: v.mean, p90V: v.p90 };
}

export function scanInkMetricsFromRgba(
  rgba: ArrayLike<number>, width: number, height: number,
  alphaThreshold = PROBE_ALPHA_THRESHOLD, crossThreshold = PROBE_CROSS_THRESHOLD
): { ink: InkBounds; crossings: CrossingStats | null } | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if ((rgba[row + x * 4 + 3] ?? 0) >= alphaThreshold) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const ink: InkBounds = { minX, minY, maxX: maxX + 1, maxY: maxY + 1 };
  const crossings = countAxisCrossings(rgba, width, ink, crossThreshold) ?? countAxisCrossings(rgba, width, ink, alphaThreshold);
  return { ink, crossings };
}

const probeCache = new Map<string, GhostOpticalTransform>();
let sharedProbeCtx: CanvasRenderingContext2D | null = null;
let probeInitFailed = false;

function getProbeCtx(): CanvasRenderingContext2D | null {
  if (probeInitFailed) return null;
  if (sharedProbeCtx) return sharedProbeCtx;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = PROBE_SIZE; canvas.height = PROBE_SIZE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx || typeof ctx.getImageData !== 'function') { probeInitFailed = true; return null; }
    sharedProbeCtx = ctx;
    return ctx;
  } catch { probeInitFailed = true; return null; }
}

export function measureGhostOpticalFit(
  char: string, fontFamily = resolveGhostFontFamily(char), opts?: GhostOpticalOptions
): GhostOpticalTransform {
  if (!char) return computeGhostOpticalFit(null, opts);
  const cacheKey = opts && Object.keys(opts).length > 0 ? '' : `${fontFamily}\0${char}`;
  if (cacheKey) { const cached = probeCache.get(cacheKey); if (cached) return cached; }
  const ctx = getProbeCtx();
  if (!ctx) return computeGhostOpticalFit(null, opts);
  try {
    ctx.clearRect(0, 0, PROBE_SIZE, PROBE_SIZE);
    ctx.fillStyle = '#000000';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = `400 ${PROBE_EM}px ${fontFamily}`;
    ctx.fillText(char, PROBE_ORIGIN_X, PROBE_ORIGIN_Y);
    const scanned = scanInkMetricsFromRgba(ctx.getImageData(0, 0, PROBE_SIZE, PROBE_SIZE).data, PROBE_SIZE, PROBE_SIZE);
    if (!scanned) return computeGhostOpticalFit(null, opts);
    const fit = computeGhostOpticalFit(
      { ink: scanned.ink, crossings: scanned.crossings, probeEm: PROBE_EM, originX: PROBE_ORIGIN_X, originY: PROBE_ORIGIN_Y }, opts
    );
    if (cacheKey && fit.measured) {
      if (probeCache.size >= CACHE_LIMIT) {
        const first = probeCache.keys().next().value;
        if (first !== undefined) probeCache.delete(first);
      }
      probeCache.set(cacheKey, fit);
    }
    return fit;
  } catch { return computeGhostOpticalFit(null, opts); }
}

export function invalidateGhostOpticalCache(char?: string): void {
  if (!char) { probeCache.clear(); return; }
  const suffix = `\0${char}`;
  for (const key of probeCache.keys()) if (key.endsWith(suffix)) probeCache.delete(key);
}

export function resetGhostOpticalCacheForTest(): void {
  probeCache.clear(); sharedProbeCtx = null; probeInitFailed = false;
}

export function computeStrokeCardFrame(strokes: ReadonlyArray<Stroke> | null | undefined, effectiveStrokeWidth = 41): CardViewBoxFrame {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  if (Array.isArray(strokes)) {
    for (const s of strokes) {
      if (!Array.isArray(s)) continue;
      for (const pt of s) {
        if (!pt || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) continue;
        if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
      }
    }
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, size: 1000, viewBox: '0 0 1000 1000' };

  const halfW = Math.max(0, Number.isFinite(effectiveStrokeWidth) ? effectiveStrokeWidth : 41) * 0.5;
  const inkMinX = minX - halfW, inkMaxX = maxX + halfW, inkMinY = minY - halfW, inkMaxY = maxY + halfW;
  const inkSpan = Math.max(inkMaxX - inkMinX, inkMaxY - inkMinY);
  const inkCx = (inkMinX + inkMaxX) * 0.5, inkCy = (inkMinY + inkMaxY) * 0.5;

  if (inkSpan < CARD_MIN_TIGHTEN_SPAN) {
    const defOff = (1000 - CARD_DEFAULT_VIEWBOX_SIZE) * 0.5;
    const fitsDefault = inkMinX >= defOff && inkMaxX <= 1000 - defOff && inkMinY >= defOff && inkMaxY <= 1000 - defOff;
    const x = fitsDefault ? defOff : r1(clamp(inkCx, CARD_DEFAULT_VIEWBOX_SIZE * 0.5 - 80, 1000 - CARD_DEFAULT_VIEWBOX_SIZE * 0.5 + 80) - CARD_DEFAULT_VIEWBOX_SIZE * 0.5);
    const y = fitsDefault ? defOff : r1(clamp(inkCy, CARD_DEFAULT_VIEWBOX_SIZE * 0.5 - 80, 1000 - CARD_DEFAULT_VIEWBOX_SIZE * 0.5 + 80) - CARD_DEFAULT_VIEWBOX_SIZE * 0.5);
    return { x, y, size: CARD_DEFAULT_VIEWBOX_SIZE, viewBox: `${x} ${y} ${CARD_DEFAULT_VIEWBOX_SIZE} ${CARD_DEFAULT_VIEWBOX_SIZE}` };
  }

  const size = r1(clamp(inkSpan / CARD_TARGET_FILL_RATIO, CARD_MIN_VIEWBOX_SIZE, CARD_MAX_VIEWBOX_SIZE));
  const x = r1(inkCx - size * 0.5), y = r1(inkCy - size * 0.5);
  return { x, y, size, viewBox: `${x} ${y} ${size} ${size}` };
}

export function computeStrokeCardViewBox(strokes: ReadonlyArray<Stroke> | null | undefined, effectiveStrokeWidth = 41): string {
  return computeStrokeCardFrame(strokes, effectiveStrokeWidth).viewBox;
}
