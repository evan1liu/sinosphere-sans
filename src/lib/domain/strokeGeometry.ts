/**
 * Pure Stroke Geometry, Validation, Resampling & Shape Similarity Helpers.
 */
import type { Point, Stroke } from '$lib/types';

export const BOX_SIZE = 1000;
export const POINTS = 48;
export const DOT_LEN = 26;
export const MAX_STROKES = 96;
export const MAX_STROKE_POINTS = 4096;
export const MAX_TOTAL_POINTS = 24000;
export const MAX_TOTAL_INK = 160000;
const MIN_TANGENT_LEN = 95, SHORT_STROKE_TANGENT_MAX_LEN = 225, GRID_SIZE = 16, GRID_MIN = 110, GRID_SPAN = 780;
const GEOM_STEP = 24, SHARP_TURN_RAD = 1.75;
const SCRIBBLE_MAX_SHARP = 5, SCRIBBLE_COMBO_DEG = 1150, SCRIBBLE_COMBO_SHARP = 3, SCRIBBLE_MAX_DEG = 1450;
const SCRIBBLE_MULTI_MIN_STROKES = 4, SCRIBBLE_MULTI_AVG_DEG = 360, SCRIBBLE_MULTI_TOTAL_SHARP = 6;
const SCRIBBLE_MULTI_STROKE_MIN_K = 3, SCRIBBLE_MULTI_STROKE_SHARP = 4, SCRIBBLE_MULTI_STROKE_DEG = 820;

export function isScribbleGeometry(geom: NormalizedGeometrySummary, strokeCount: number): boolean {
  if (strokeCount >= SCRIBBLE_MULTI_MIN_STROKES && geom.avgDeg > SCRIBBLE_MULTI_AVG_DEG && geom.totalSharp >= SCRIBBLE_MULTI_TOTAL_SHARP) {
    return true;
  }
  for (const { turnDeg, sharpTurns } of geom.perStroke) {
    if (
      sharpTurns >= SCRIBBLE_MAX_SHARP ||
      (turnDeg > SCRIBBLE_COMBO_DEG && sharpTurns >= SCRIBBLE_COMBO_SHARP) ||
      turnDeg > SCRIBBLE_MAX_DEG ||
      (strokeCount >= SCRIBBLE_MULTI_STROKE_MIN_K && sharpTurns >= SCRIBBLE_MULTI_STROKE_SHARP && turnDeg > SCRIBBLE_MULTI_STROKE_DEG)
    ) {
      return true;
    }
  }
  return false;
}

export interface PerStrokeGeometry { len: number; turnDeg: number; sharpTurns: number; }
export interface StrokeGeometrySummary { maxLen: number; maxDeg: number; maxSharp: number; avgDeg: number; scribbleScore: number; }
export interface NormalizedGeometrySummary extends StrokeGeometrySummary { totalSharp: number; perStroke: PerStrokeGeometry[]; }
export type ValidationResult = { ok: true; normalized: Stroke[]; geom: NormalizedGeometrySummary } | { ok: false; reason: string };

export function strokeLength(line: ReadonlyArray<Point>): number {
  let d = 0;
  for (let i = 1; i < line.length; i++) d += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]);
  return d;
}

function measureNormalizedStroke(stroke: ReadonlyArray<Point>): PerStrokeGeometry {
  if (!Array.isArray(stroke) || stroke.length < 2) return { len: 0, turnDeg: 0, sharpTurns: 0 };
  const len = strokeLength(stroke);
  const pts: Point[] = [stroke[0]];
  for (let i = 1; i < stroke.length; i++) {
    const prev = pts[pts.length - 1];
    if (Math.hypot(stroke[i][0] - prev[0], stroke[i][1] - prev[1]) >= GEOM_STEP) pts.push(stroke[i]);
  }
  let turnRad = 0, sharpTurns = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const ax = pts[i][0] - pts[i - 1][0], ay = pts[i][1] - pts[i - 1][1];
    const bx = pts[i + 1][0] - pts[i][0], by = pts[i + 1][1] - pts[i][1];
    const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
    if (la < 1e-6 || lb < 1e-6) continue;
    const angle = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    turnRad += angle;
    if (angle > SHARP_TURN_RAD) sharpTurns++;
  }
  return { len, turnDeg: (turnRad * 180) / Math.PI, sharpTurns };
}

export function analyzeNormalizedGeometry(normalized: ReadonlyArray<Stroke>): NormalizedGeometrySummary {
  if (!Array.isArray(normalized) || normalized.length === 0) {
    return { maxLen: 0, maxDeg: 0, maxSharp: 0, totalSharp: 0, avgDeg: 0, scribbleScore: 0, perStroke: [] };
  }
  let maxLen = 0, maxDeg = 0, maxSharp = 0, totalSharp = 0, sumDeg = 0;
  const perStroke = normalized.map((s) => {
    const m = measureNormalizedStroke(s);
    if (m.len > maxLen) maxLen = m.len;
    if (m.turnDeg > maxDeg) maxDeg = m.turnDeg;
    if (m.sharpTurns > maxSharp) maxSharp = m.sharpTurns;
    totalSharp += m.sharpTurns;
    sumDeg += m.turnDeg;
    return m;
  });
  const avgDeg = sumDeg / normalized.length;
  return { maxLen, maxDeg, maxSharp, totalSharp, avgDeg, scribbleScore: avgDeg + maxDeg * 0.5 + maxSharp * 90, perStroke };
}

export function analyzeStrokeGeometry(strokes: ReadonlyArray<Stroke> | null | undefined): StrokeGeometrySummary {
  const valid = Array.isArray(strokes) ? strokes.filter((s) => Array.isArray(s) && s.length > 0) : [];
  if (valid.length === 0) return { maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0 };
  const { maxLen, maxDeg, maxSharp, avgDeg, scribbleScore } = analyzeNormalizedGeometry(fitBox(valid));
  return { maxLen, maxDeg, maxSharp, avgDeg, scribbleScore };
}

export function validateAndNormalizeStrokes(strokes: unknown): ValidationResult {
  if (!Array.isArray(strokes) || strokes.length < 1 || strokes.length > MAX_STROKES) {
    return { ok: false, reason: `Draw between 1 and ${MAX_STROKES} strokes.` };
  }
  let totalPoints = 0, totalInk = 0;
  const typed: Stroke[] = [];
  for (const s of strokes) {
    if (!Array.isArray(s) || s.length < 1 || s.length > MAX_STROKE_POINTS) return { ok: false, reason: 'Invalid stroke geometry.' };
    totalPoints += s.length;
    if (totalPoints > MAX_TOTAL_POINTS) return { ok: false, reason: 'Too many stroke points.' };
    const pts: Stroke = [];
    for (const pt of s) {
      if (!Array.isArray(pt) || pt.length < 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]) ||
        pt[0] < -50 || pt[0] > BOX_SIZE + 50 || pt[1] < -50 || pt[1] > BOX_SIZE + 50) {
        return { ok: false, reason: 'Stroke point out of drawing bounds.' };
      }
      pts.push([Number(pt[0]), Number(pt[1])]);
    }
    typed.push(pts);
    totalInk += Math.max(DOT_LEN * 0.5, strokeLength(pts));
  }
  if (totalInk < 35) return { ok: false, reason: 'Drawing is too small — draw clearly inside the square.' };
  if (totalInk > MAX_TOTAL_INK) return { ok: false, reason: 'Too much ink — please draw just the requested character.' };

  const normalized = fitBox(typed), geom = analyzeNormalizedGeometry(normalized);
  return { ok: true, normalized, geom };
}

export function validateStrokes(strokes: unknown): { ok: true } | { ok: false; reason: string } {
  const res = validateAndNormalizeStrokes(strokes);
  return res.ok ? { ok: true } : { ok: false, reason: res.reason };
}

export function fitBox(strokes: ReadonlyArray<Stroke>, minSpan = 260): Stroke[] {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const s of strokes) for (const [x, y] of s) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  if (!Number.isFinite(minX)) return [];
  const floor = Math.max(1, Number.isFinite(minSpan) ? minSpan : 260);
  const scale = 740 / Math.max(Math.max(1, maxX - minX), Math.max(1, maxY - minY), floor);
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  return strokes.map((s) => s.map(([x, y]): Point => [Math.round((500 + (x - cx) * scale) * 10) / 10, Math.round((500 + (y - cy) * scale) * 10) / 10]));
}

export function resample(line: ReadonlyArray<Point>, count = POINTS): Stroke {
  const total = strokeLength(line);
  if (line.length < 2 || total < 1) return Array.from({ length: count }, (): Point => [line[0][0], line[0][1]]);
  const out: Stroke = new Array(count);
  let i = 1, walked = 0, dx = line[1][0] - line[0][0], dy = line[1][1] - line[0][1], seg = Math.hypot(dx, dy);
  const invDenom = total / (count - 1);
  for (let k = 0; k < count; k++) {
    const want = invDenom * k;
    while (i < line.length - 1 && walked + seg < want) {
      walked += seg; i++;
      dx = line[i][0] - line[i - 1][0]; dy = line[i][1] - line[i - 1][1]; seg = Math.hypot(dx, dy);
    }
    const t = seg > 0 ? Math.min(1, Math.max(0, (want - walked) / seg)) : 0;
    out[k] = [line[i - 1][0] + dx * t, line[i - 1][1] + dy * t];
  }
  return out;
}

export function strokeTangentStats(
  a: ReadonlyArray<Stroke>,
  b: ReadonlyArray<Stroke>
): { minCos: number; measuredCount: number } {
  let minCos = 1;
  let measuredCount = 0;
  for (let i = 0; i < a.length; i++) {
    const la = strokeLength(a[i]), lb = strokeLength(b[i]);
    if (Math.min(la, lb) < MIN_TANGENT_LEN || Math.max(la, lb) < SHORT_STROKE_TANGENT_MAX_LEN) continue;
    let dot = 0, na = 0, nb = 0;
    for (let p = 1; p < a[i].length; p++) {
      const ax = a[i][p][0] - a[i][p - 1][0], ay = a[i][p][1] - a[i][p - 1][1];
      const bx = b[i][p][0] - b[i][p - 1][0], by = b[i][p][1] - b[i][p - 1][1];
      dot += ax * bx + ay * by; na += ax * ax + ay * ay; nb += bx * bx + by * by;
    }
    if (na > 1 && nb > 1) {
      measuredCount++;
      const c = dot / Math.sqrt(na * nb);
      if (c < minCos) minCos = c;
    }
  }
  return { minCos, measuredCount };
}

export function minStrokeTangentCos(a: ReadonlyArray<Stroke>, b: ReadonlyArray<Stroke>): number {
  return strokeTangentStats(a, b).minCos;
}

export function inkShareDiff(a: ReadonlyArray<Stroke>, b: ReadonlyArray<Stroke>): number {
  const shares = (lines: ReadonlyArray<Stroke>): number[] => {
    const lens = lines.map((l) => Math.max(DOT_LEN, strokeLength(l)));
    const total = lens.reduce((s, v) => s + v, 0) || 1;
    return lens.map((v) => v / total);
  };
  const sa = shares(a), sb = shares(b);
  let worst = 0;
  for (let i = 0; i < sa.length; i++) worst = Math.max(worst, Math.abs(sa[i] - sb[i]));
  return worst;
}

export function buildInkGridUnit(normalizedStrokes: ReadonlyArray<Stroke> | null | undefined, alreadyResampled = false): Float32Array | null {
  if (!Array.isArray(normalizedStrokes) || normalizedStrokes.length === 0) return null;
  const N = GRID_SIZE, raw = new Float32Array(N * N);
  for (const s of normalizedStrokes) {
    if (!Array.isArray(s) || s.length === 0) continue;
    const len = strokeLength(s);
    const pts = alreadyResampled ? s : resample(s, Math.max(8, Math.min(64, Math.ceil(len / 20))));
    const w = Math.max(DOT_LEN, len) / pts.length;
    for (let i = 0; i < pts.length; i++) {
      const gx = Math.max(0, Math.min(N - 1, Math.floor(((pts[i][0] - GRID_MIN) / GRID_SPAN) * N)));
      const gy = Math.max(0, Math.min(N - 1, Math.floor(((pts[i][1] - GRID_MIN) / GRID_SPAN) * N)));
      raw[gy * N + gx] += w;
    }
  }
  const tmp = new Float32Array(N * N), out = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    const row = y * N;
    for (let x = 0; x < N; x++) tmp[row + x] = (x > 0 ? raw[row + x - 1] : 0) + 2 * raw[row + x] + (x < N - 1 ? raw[row + x + 1] : 0);
  }
  let normSq = 0;
  for (let y = 0; y < N; y++) {
    const row = y * N;
    for (let x = 0; x < N; x++) {
      const v = (y > 0 ? tmp[row - N + x] : 0) + 2 * tmp[row + x] + (y < N - 1 ? tmp[row + N + x] : 0);
      out[row + x] = v; normSq += v * v;
    }
  }
  if (normSq <= 0) return null;
  const inv = 1 / Math.sqrt(normSq);
  for (let i = 0; i < out.length; i++) out[i] *= inv;
  return out;
}

export function gridDot(a: Float32Array | null | undefined, b: Float32Array | null | undefined): number {
  if (!a || !b) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return Math.max(0, Math.min(1, dot));
}

export function shapeSimilarity(strokesA: ReadonlyArray<Stroke> | null | undefined, strokesB: ReadonlyArray<Stroke> | null | undefined): number {
  if (!Array.isArray(strokesA) || !Array.isArray(strokesB) || !strokesA.length || !strokesB.length) return 0;
  return gridDot(buildInkGridUnit(fitBox(strokesA)), buildInkGridUnit(fitBox(strokesB)));
}

export function simplify(points: ReadonlyArray<Point>, tolerance = 1.6): Stroke {
  const n = points.length;
  if (n < 3) return points.map(([x, y]): Point => [x, y]);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: number[] = [0, n - 1];
  while (stack.length > 0) {
    const end = stack.pop()!;
    const start = stack.pop()!;
    if (end - start < 2) continue;
    const [ax, ay] = points[start], [bx, by] = points[end], len = Math.hypot(bx - ax, by - ay);
    let worst = 0, index = start;
    for (let i = start + 1; i < end; i++) {
      const [px, py] = points[i];
      const d = len ? Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len : Math.hypot(px - ax, py - ay);
      if (d > worst) { worst = d; index = i; }
    }
    if (worst > tolerance) {
      keep[index] = 1;
      stack.push(index, end, start, index);
    }
  }
  const out: Stroke = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push([points[i][0], points[i][1]]);
  return out;
}

export function normalizedStrokeSignature(normalized: ReadonlyArray<Stroke>): string {
  return normalized.map((s) => s.map(([x, y]) => `${Math.round(x)},${Math.round(y)}`).join(';')).join('|');
}
