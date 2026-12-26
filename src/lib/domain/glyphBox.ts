/**
 * Data-driven OpenType Reference Em-Box Prior -> Smooth Bayesian Blend into Live 'K1' Crowd rawBbox ([R268]).
 * Zero hardcoded character lists: all proportions come from refEmBoxData.json (extracted automatically from
 * real OpenType geometry) and smoothly converge to empirical crowd rawBbox as 'K1' telemetry accumulates.
 */
import type { Point, Stroke } from '$lib/types';
import refEmBoxRaw from './refEmBoxData.json';

export type EmBox = readonly [number, number, number, number];

export const DEFAULT_EM_BOX: EmBox = Object.freeze([130, 130, 870, 870]);
export const DEFAULT_PRIOR_WEIGHT = 5;

const BOX_PAD = 36;
const BOX_MAX_SPAN = 1000 - BOX_PAD * 2;
const FITBOX_MIN_SPAN = 260;
const MAX_PROJECTION_SCALE = 1.15;
const LETTER_EM_MIN = 85;
const LETTER_EM_SPAN = 830;
const LETTER_EM_MAX = LETTER_EM_MIN + LETTER_EM_SPAN;

const REF_EM_BOXES = refEmBoxRaw as unknown as Record<string, EmBox>;
const GLYPH_ID_RE = /^U\+[0-9A-F]{4,6}$/;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const r1 = (v: number): number => Math.round(v * 10) / 10;

export function isValidEmBox(box: unknown): box is EmBox {
  if (!Array.isArray(box) || box.length !== 4) return false;
  const [x0, y0, x1, y1] = box;
  return (
    Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1) &&
    x1 >= x0 && y1 >= y0 && x0 >= -200 && x1 <= 1200 && y0 >= -200 && y1 <= 1200
  );
}

export function normalizeGlyphKey(glyphIdOrChar: string | number | null | undefined): string | null {
  if (typeof glyphIdOrChar === 'number') {
    if (!Number.isInteger(glyphIdOrChar) || glyphIdOrChar < 0 || glyphIdOrChar > 0x10ffff) return null;
    return `U+${glyphIdOrChar.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  if (typeof glyphIdOrChar !== 'string' || glyphIdOrChar.length === 0) return null;
  if (GLYPH_ID_RE.test(glyphIdOrChar)) return glyphIdOrChar;
  const cp = glyphIdOrChar.codePointAt(0);
  return cp === undefined ? null : `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
}

export function getRefEmBox(glyphIdOrChar: string | number | null | undefined): EmBox | null {
  const key = normalizeGlyphKey(glyphIdOrChar);
  if (!key) return null;
  const box = REF_EM_BOXES[key];
  return isValidEmBox(box) ? box : null;
}

/**
 * Smooth Bayesian posterior blend between the OpenType reference em-box prior and
 * the empirical median 'K1' crowd rawBbox:
 *   w_crowd = k1Count / (k1Count + priorWeight)
 * - k1Count === 0: returns refBox (or null when full-frame default applies).
 * - k1Count > 0 with valid crowdRawBbox: blends prior (refBox ?? DEFAULT_EM_BOX) toward crowdRawBbox.
 */
export function blendEmBox(
  refBox: EmBox | null | undefined,
  crowdRawBbox: EmBox | null | undefined,
  k1Count = 0,
  priorWeight = DEFAULT_PRIOR_WEIGHT
): EmBox | null {
  const validRef = isValidEmBox(refBox) ? refBox : null;
  const validCrowd = isValidEmBox(crowdRawBbox) ? crowdRawBbox : null;
  const n = typeof k1Count === 'number' && Number.isFinite(k1Count) && k1Count > 0 ? k1Count : 0;
  if (n <= 0 || !validCrowd) return validRef;

  const prior = validRef ?? DEFAULT_EM_BOX;
  const pw = typeof priorWeight === 'number' && Number.isFinite(priorWeight) && priorWeight > 0 ? priorWeight : DEFAULT_PRIOR_WEIGHT;
  const wCrowd = n / (n + pw);
  const wPrior = 1 - wCrowd;
  return [
    r1(prior[0] * wPrior + validCrowd[0] * wCrowd),
    r1(prior[1] * wPrior + validCrowd[1] * wCrowd),
    r1(prior[2] * wPrior + validCrowd[2] * wCrowd),
    r1(prior[3] * wPrior + validCrowd[3] * wCrowd),
  ];
}

export function resolveGlyphEmBox(
  glyphIdOrChar: string | number | null | undefined,
  crowdRawBbox?: EmBox | null,
  k1Count = 0,
  priorWeight = DEFAULT_PRIOR_WEIGHT
): EmBox | null {
  return blendEmBox(getRefEmBox(glyphIdOrChar), crowdRawBbox, k1Count, priorWeight);
}

/**
 * Aspect-preserving isotropic projection of normalized strokes onto an em-box [xMin, yMin, xMax, yMax].
 * Uses fitBox's major-axis span floor (260) so single horizontal/vertical strokes (一, 丨, ！) never collapse
 * and dots never explode, then centers on targetBox while clamping safely inside the 0..1000 em-box.
 */
export function projectStrokesToEmBox(
  strokes: ReadonlyArray<Stroke>,
  targetOrGlyph: EmBox | string | number | null | undefined,
  crowdRawBbox?: EmBox | null,
  k1Count = 0
): Stroke[] {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  const targetBox: EmBox | null = isValidEmBox(targetOrGlyph)
    ? targetOrGlyph
    : typeof targetOrGlyph === 'string' || typeof targetOrGlyph === 'number'
      ? resolveGlyphEmBox(targetOrGlyph, crowdRawBbox, k1Count)
      : null;
  if (!targetBox) return strokes as Stroke[];

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let s = 0; s < strokes.length; s++) {
    const st = strokes[s];
    if (!Array.isArray(st)) continue;
    for (let i = 0; i < st.length; i++) {
      const [x, y] = st[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!Number.isFinite(minX)) return strokes as Stroke[];

  const srcW = Math.max(0, maxX - minX);
  const srcH = Math.max(0, maxY - minY);
  const srcCx = (minX + maxX) * 0.5;
  const srcCy = (minY + maxY) * 0.5;

  const targetW = Math.max(1, targetBox[2] - targetBox[0]);
  const targetH = Math.max(1, targetBox[3] - targetBox[1]);
  const targetCx = (targetBox[0] + targetBox[2]) * 0.5;
  const targetCy = (targetBox[1] + targetBox[3]) * 0.5;

  const srcMajor = Math.max(srcW, srcH, FITBOX_MIN_SPAN);
  const targetMajor = Math.max(targetW, targetH, 1);
  let scale = Math.min(MAX_PROJECTION_SCALE, targetMajor / srcMajor);

  if (srcW * scale > BOX_MAX_SPAN) scale = Math.min(scale, BOX_MAX_SPAN / Math.max(srcW, 1));
  if (srcH * scale > BOX_MAX_SPAN) scale = Math.min(scale, BOX_MAX_SPAN / Math.max(srcH, 1));

  const halfW = srcW * scale * 0.5;
  const halfH = srcH * scale * 0.5;
  const cx = clamp(targetCx, BOX_PAD + halfW, 1000 - BOX_PAD - halfW);
  const cy = clamp(targetCy, BOX_PAD + halfH, 1000 - BOX_PAD - halfH);

  return strokes.map((st) =>
    st.map((pt: Point): Point => [r1(cx + (pt[0] - srcCx) * scale), r1(cy + (pt[1] - srcCy) * scale)])
  );
}

/**
 * Gentle optical stroke-weight taper for compact projected glyphs (e.g. 。, “, ”, ˊ) so tiny counters
 * remain crisp and open without turning into solid blobs or hairlines. Returns 1.0 for normal/kana sizes.
 */
export function emBoxOpticalStrokeScale(targetBox: EmBox | null | undefined): number {
  if (!isValidEmBox(targetBox)) return 1;
  const major = Math.max(targetBox[2] - targetBox[0], targetBox[3] - targetBox[1]);
  if (major >= 320) return 1;
  return clamp(0.76 + 0.24 * (major / 320), 0.76, 1);
}

export interface LetterBoxLayout {
  viewBox: string;
  advance: number;
  proportional: boolean;
}

const DEFAULT_LETTER_LAYOUT: LetterBoxLayout = Object.freeze({
  viewBox: `${LETTER_EM_MIN} ${LETTER_EM_MIN} ${LETTER_EM_SPAN} ${LETTER_EM_SPAN}`,
  advance: 1,
  proportional: false,
});

/**
 * Derives proportional horizontal prose framing directly from targetBox geometry (zero character lists),
 * keeping the exact shared vertical em-window [85..915] so baselines never float.
 */
export function computeLetterBoxLayout(targetBox: EmBox | null | undefined): LetterBoxLayout {
  if (!isValidEmBox(targetBox)) return DEFAULT_LETTER_LAYOUT;
  const [x0, , x1] = targetBox;
  const boxW = x1 - x0;
  if (boxW >= 420) return DEFAULT_LETTER_LAYOUT;

  let vx: number;
  let vw: number;
  if (x0 < 280 && x1 < 560) {
    vx = LETTER_EM_MIN;
    const right = clamp(Math.round(Math.max(x1 + 115, LETTER_EM_MIN + 370)), LETTER_EM_MIN + 340, LETTER_EM_MAX);
    vw = right - vx;
  } else if (x1 > 720 && x0 > 440) {
    vx = clamp(Math.round(Math.min(x0 - 115, LETTER_EM_MAX - 370)), LETTER_EM_MIN, LETTER_EM_MAX - 340);
    vw = LETTER_EM_MAX - vx;
  } else {
    vw = clamp(Math.round(boxW + 170), 320, 520);
    vx = clamp(Math.round((x0 + x1) * 0.5 - vw * 0.5), LETTER_EM_MIN, LETTER_EM_MAX - vw);
  }
  const advance = Math.round((vw / LETTER_EM_SPAN) * 1000) / 1000;
  return { viewBox: `${vx} ${LETTER_EM_MIN} ${vw} ${LETTER_EM_SPAN}`, advance, proportional: vw < 800 };
}
