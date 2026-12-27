import type { Stroke } from '$lib/types';

export const SKEL_MAGIC = 'SSSKEL04';
export const NUM_POINTS = 16;
export const MAX_STROKES = 48;

export interface PackedSkeleton {
  codepoint: number;
  scriptId: number;
  numStrokes: number;
  /** Compact uint8 [numStrokes * 16 * 2] normalized coords in 0..255 */
  coordsU8: Uint8Array;
}

/** Parse compact SSSKEL04 binary pack into Map<codepoint, PackedSkeleton>. */
export function parseSkeletonPack(buffer: ArrayBuffer): Map<number, PackedSkeleton> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.byteLength < 12) throw new Error('Skeleton pack truncated');
  let magic = '';
  for (let i = 0; i < 8; i++) magic += String.fromCharCode(bytes[i]);
  if (magic !== SKEL_MAGIC) throw new Error(`Invalid skeleton pack header: ${magic}`);

  const count = view.getUint32(8, true);
  const out = new Map<number, PackedSkeleton>();
  let offset = 12;
  for (let i = 0; i < count && offset + 6 <= bytes.byteLength; i++) {
    const codepoint = view.getUint32(offset, true);
    const scriptId = bytes[offset + 4];
    const numStrokes = bytes[offset + 5];
    offset += 6;
    const byteLen = numStrokes * NUM_POINTS * 2;
    if (offset + byteLen > bytes.byteLength) break;
    const coordsU8 = bytes.subarray(offset, offset + byteLen);
    offset += byteLen;
    if (numStrokes > 0) {
      out.set(codepoint, { codepoint, scriptId, numStrokes, coordsU8 });
    }
  }
  return out;
}

/** Decode PackedSkeleton uint8 bytes into normalized Float32Array [numStrokes * 16 * 2] in [0, 1]. */
export function decodePackedSkeletonFloat(
  sk: PackedSkeleton,
  maxStrokes = MAX_STROKES
): { data: Float32Array; numStrokes: number } {
  const numStrokes = Math.min(maxStrokes, sk.numStrokes);
  const len = numStrokes * NUM_POINTS * 2;
  const data = new Float32Array(len);
  const inv255 = 1 / 255;
  for (let i = 0; i < len; i++) data[i] = sk.coordsU8[i] * inv255;
  return { data, numStrokes };
}

/**
 * Exact parity with sinosphere-font-ml/export/stroke_codec.py:
 * normalize 0..1000 canvas strokes to [0, 1] (clipped to [-0.1, 1.1]) and uniformly arc-length resample to 16 points.
 */
export function resampleCanvasStrokes(
  rawStrokes: ReadonlyArray<Stroke>,
  numPoints = NUM_POINTS,
  boxSize = 1000,
  clipMin = -0.1,
  clipMax = 1.1
): { data: Float32Array; numStrokes: number } {
  const valid: Float32Array[] = [];
  const invBox = 1 / boxSize;
  const invM1 = 1 / (numPoints - 1);

  for (const stroke of rawStrokes) {
    if (valid.length >= MAX_STROKES) break;
    if (!Array.isArray(stroke) || stroke.length < 2) continue;
    const xs: number[] = [];
    const ys: number[] = [];
    const cum: number[] = [0];
    let total = 0;
    let ok = true;
    let px = 0;
    let py = 0;

    for (let i = 0; i < stroke.length; i++) {
      const pt = stroke[i];
      if (!Array.isArray(pt) || pt.length < 2) {
        ok = false;
        break;
      }
      let x = Number(pt[0]) * invBox;
      let y = Number(pt[1]) * invBox;
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        ok = false;
        break;
      }
      if (x < clipMin) x = clipMin;
      else if (x > clipMax) x = clipMax;
      if (y < clipMin) y = clipMin;
      else if (y > clipMax) y = clipMax;

      if (i === 0) {
        xs.push(x);
        ys.push(y);
        px = x;
        py = y;
      } else {
        const d = Math.hypot(x - px, y - py);
        if (d > 1e-9) {
          total += d;
          xs.push(x);
          ys.push(y);
          cum.push(total);
          px = x;
          py = y;
        }
      }
    }
    if (!ok || total <= 1e-6 || xs.length < 2) continue;

    const res = new Float32Array(numPoints * 2);
    res[0] = xs[0];
    res[1] = ys[0];
    let seg = 0;
    const lastSeg = xs.length - 2;
    const step = total * invM1;
    for (let k = 1; k < numPoints - 1; k++) {
      const target = k * step;
      while (seg < lastSeg && cum[seg + 1] < target) seg++;
      const c0 = cum[seg];
      const c1 = cum[seg + 1];
      const alpha = c1 > c0 ? (target - c0) / (c1 - c0) : 0;
      res[k * 2] = xs[seg] + alpha * (xs[seg + 1] - xs[seg]);
      res[k * 2 + 1] = ys[seg] + alpha * (ys[seg + 1] - ys[seg]);
    }
    res[(numPoints - 1) * 2] = xs[xs.length - 1];
    res[(numPoints - 1) * 2 + 1] = ys[ys.length - 1];
    valid.push(res);
  }

  const n = valid.length;
  const flat = new Float32Array(n * numPoints * 2);
  for (let i = 0; i < n; i++) flat.set(valid[i], i * numPoints * 2);
  return { data: flat, numStrokes: n };
}

/** Exact O(n^3) Hungarian algorithm (Kuhn-Munkres potential form) returning colOfRow[r] = c. */
function solveHungarian(cost: Float64Array, n: number): Int32Array {
  const u = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1);
  const way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1);
    minv.fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity;
      let j1 = 0;
      const rowOff = (i0 - 1) * n;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const cur = cost[rowOff + (j - 1)] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const colOfRow = new Int32Array(n);
  for (let j = 1; j <= n; j++) {
    if (p[j] > 0) colOfRow[p[j] - 1] = j - 1;
  }
  return colOfRow;
}

/**
 * Exact parity with sinosphere-font-ml/model/geometry.py:align_target_strokes:
 * Hungarian-align writer strokes to canonical strokes (stroke order + forward/reverse direction)
 * when both have the exact same stroke count `numStrokes`.
 */
export function alignTargetStrokes(
  canonicalData: Float32Array,
  targetData: Float32Array,
  numStrokes: number,
  numPoints = NUM_POINTS
): Float32Array {
  const n = numStrokes;
  const stride = numPoints * 2;
  if (n <= 0 || canonicalData.length < n * stride || targetData.length < n * stride) {
    return targetData.slice(0, Math.max(0, n) * stride);
  }

  const mid = Math.floor(numPoints / 2);
  const revMid = numPoints - 1 - mid;
  const last = numPoints - 1;
  const invP = 1 / numPoints;
  const bestCost = new Float64Array(n * n);
  const revBetter = new Uint8Array(n * n);

  for (let r = 0; r < n; r++) {
    const aBase = r * stride;
    const ax0 = canonicalData[aBase];
    const ay0 = canonicalData[aBase + 1];
    const axLast = canonicalData[aBase + last * 2];
    const ayLast = canonicalData[aBase + last * 2 + 1];
    const axMid = canonicalData[aBase + mid * 2];
    const ayMid = canonicalData[aBase + mid * 2 + 1];

    for (let c = 0; c < n; c++) {
      const bBase = c * stride;
      const bx0 = targetData[bBase];
      const by0 = targetData[bBase + 1];
      const bxLast = targetData[bBase + last * 2];
      const byLast = targetData[bBase + last * 2 + 1];
      const bxMid = targetData[bBase + mid * 2];
      const byMid = targetData[bBase + mid * 2 + 1];
      const bxRevMid = targetData[bBase + revMid * 2];
      const byRevMid = targetData[bBase + revMid * 2 + 1];

      let sumFwd = 0;
      let sumRev = 0;
      for (let p = 0; p < numPoints; p++) {
        const ax = canonicalData[aBase + p * 2];
        const ay = canonicalData[aBase + p * 2 + 1];
        const fp = bBase + p * 2;
        const rp = bBase + (last - p) * 2;
        sumFwd += Math.hypot(ax - targetData[fp], ay - targetData[fp + 1]);
        sumRev += Math.hypot(ax - targetData[rp], ay - targetData[rp + 1]);
      }

      const cFwd =
        0.3 * Math.hypot(ax0 - bx0, ay0 - by0) +
        0.3 * Math.hypot(axLast - bxLast, ayLast - byLast) +
        0.2 * Math.hypot(axMid - bxMid, ayMid - byMid) +
        0.2 * (sumFwd * invP);

      const cRev =
        0.3 * Math.hypot(ax0 - bxLast, ay0 - byLast) +
        0.3 * Math.hypot(axLast - bx0, ayLast - by0) +
        0.2 * Math.hypot(axMid - bxRevMid, ayMid - byRevMid) +
        0.2 * (sumRev * invP);

      const idx = r * n + c;
      if (cRev < cFwd - 1e-4) {
        revBetter[idx] = 1;
        bestCost[idx] = cRev;
      } else {
        bestCost[idx] = cFwd;
      }
    }
  }

  const colOfRow = n === 1 ? new Int32Array([0]) : solveHungarian(bestCost, n);
  const aligned = new Float32Array(n * stride);
  for (let r = 0; r < n; r++) {
    const c = colOfRow[r];
    const flip = revBetter[r * n + c] === 1;
    const dstBase = r * stride;
    const srcBase = c * stride;
    if (!flip) {
      aligned.set(targetData.subarray(srcBase, srcBase + stride), dstBase);
    } else {
      for (let p = 0; p < numPoints; p++) {
        const sp = srcBase + (last - p) * 2;
        aligned[dstBase + p * 2] = targetData[sp];
        aligned[dstBase + p * 2 + 1] = targetData[sp + 1];
      }
    }
  }
  return aligned;
}

/** Decode PackedSkeleton uint8 bytes into canvas-space Stroke[] (0..1000). */
export function packedSkeletonToCanvasStrokes(sk: PackedSkeleton): Stroke[] {
  const strokes: Stroke[] = [];
  const scale = 1000 / 255;
  for (let s = 0; s < sk.numStrokes; s++) {
    const pts: Stroke = [];
    const base = s * NUM_POINTS * 2;
    for (let p = 0; p < NUM_POINTS; p++) {
      const x = Math.round(sk.coordsU8[base + p * 2] * scale * 10) / 10;
      const y = Math.round(sk.coordsU8[base + p * 2 + 1] * scale * 10) / 10;
      pts.push([x, y]);
    }
    strokes.push(pts);
  }
  return strokes;
}

/** Convert ONNX Float32Array [B, S, 16, 2] slice for one glyph to 0..1000 Stroke[]. */
export function predTensorToCanvasStrokes(
  pred: Float32Array,
  batchIdx: number,
  maxS: number,
  validStrokes: number
): Stroke[] {
  const strokes: Stroke[] = [];
  const glyphStride = maxS * NUM_POINTS * 2;
  const glyphBase = batchIdx * glyphStride;
  for (let s = 0; s < validStrokes; s++) {
    const pts: Stroke = [];
    const sBase = glyphBase + s * NUM_POINTS * 2;
    for (let p = 0; p < NUM_POINTS; p++) {
      const rx = pred[sBase + p * 2] * 1000;
      const ry = pred[sBase + p * 2 + 1] * 1000;
      const x = Math.round(Math.max(0, Math.min(1000, Number.isFinite(rx) ? rx : 500)) * 10) / 10;
      const y = Math.round(Math.max(0, Math.min(1000, Number.isFinite(ry) ? ry : 500)) * 10) / 10;
      pts.push([x, y]);
    }
    strokes.push(pts);
  }
  return strokes;
}

/** Pack a batch of PackedSkeleton entries into [B, S, 16, 2] Float32 + [B, S] Uint8(bool) for decoder_int8.onnx. */
export function packDecoderBatch(batch: ReadonlyArray<PackedSkeleton>): {
  tgtX: Float32Array;
  tgtXMask: Uint8Array;
  B: number;
  S: number;
} {
  const B = batch.length;
  let S = 1;
  for (const sk of batch) {
    const c = Math.min(MAX_STROKES, sk.numStrokes);
    if (c > S) S = c;
  }
  const tgtX = new Float32Array(B * S * NUM_POINTS * 2);
  const tgtXMask = new Uint8Array(B * S);
  const inv255 = 1 / 255;

  for (let b = 0; b < B; b++) {
    const sk = batch[b];
    const sc = Math.min(MAX_STROKES, sk.numStrokes);
    const dstBase = b * S * NUM_POINTS * 2;
    const maskBase = b * S;
    for (let s = 0; s < sc; s++) {
      tgtXMask[maskBase + s] = 1;
      const srcOff = s * NUM_POINTS * 2;
      const dstOff = dstBase + srcOff;
      for (let k = 0; k < NUM_POINTS * 2; k++) {
        tgtX[dstOff + k] = sk.coordsU8[srcOff + k] * inv255;
      }
    }
  }
  return { tgtX, tgtXMask, B, S };
}
