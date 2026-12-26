import type { Point, Stroke } from '$lib/types';
import { POINTS, inkShareDiff, strokeLength, strokeTangentStats } from './strokeGeometry';
import { BAND, CYCLIC_SEAM_SCALE, REV_OPEN_BIAS, REV_OPEN_MULT, type LineUpResult } from './averagingTypes';

export function pointGap(a: ReadonlyArray<Point>, b: ReadonlyArray<Point>): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    const dx = a[i][0] - b[i][0], dy = a[i][1] - b[i][1];
    s += Math.sqrt(dx * dx + dy * dy);
  }
  return s;
}

export function pointGapReversed(a: ReadonlyArray<Point>, b: ReadonlyArray<Point>): number {
  let s = 0;
  const last = a.length - 1;
  for (let i = 0; i < a.length; i++) {
    const dx = a[last - i][0] - b[i][0], dy = a[last - i][1] - b[i][1];
    s += Math.sqrt(dx * dx + dy * dy);
  }
  return s;
}

interface StrokeRingInfo {
  openRatio: number;
  ringSumX: number;
  ringSumY: number;
  sumX: number;
  sumY: number;
  cx: number;
  cy: number;
  maxR: number;
}

function strokeRingInfo(line: ReadonlyArray<Point>): StrokeRingInfo {
  const n = line.length;
  const ringLen = Math.max(1, n - 1);
  const len = strokeLength(line);
  const gap = n >= 2 ? Math.hypot(line[0][0] - line[n - 1][0], line[0][1] - line[n - 1][1]) : 0;
  let ringSumX = 0, ringSumY = 0;
  for (let i = 0; i < ringLen; i++) {
    ringSumX += line[i][0];
    ringSumY += line[i][1];
  }
  const cx = ringSumX / ringLen;
  const cy = ringSumY / ringLen;
  let maxR = 0;
  for (let i = 0; i < ringLen; i++) {
    const r = Math.hypot(line[i][0] - cx, line[i][1] - cy);
    if (r > maxR) maxR = r;
  }
  return {
    openRatio: len > 1 ? gap / len : 1,
    ringSumX,
    ringSumY,
    sumX: n >= 2 ? ringSumX + line[ringLen][0] : ringSumX,
    sumY: n >= 2 ? ringSumY + line[ringLen][1] : ringSumY,
    cx,
    cy,
    maxR,
  };
}

function cyclicGapForward(line: ReadonlyArray<Point>, target: ReadonlyArray<Point>, shift: number, limit: number): number {
  const ringLen = line.length - 1;
  const dx0 = line[shift][0] - target[ringLen][0], dy0 = line[shift][1] - target[ringLen][1];
  let s = Math.sqrt(dx0 * dx0 + dy0 * dy0);
  if (s >= limit) return s;
  for (let i = 0; i < ringLen; i++) {
    let idx = i + shift;
    if (idx >= ringLen) idx -= ringLen;
    const dx = line[idx][0] - target[i][0], dy = line[idx][1] - target[i][1];
    s += Math.sqrt(dx * dx + dy * dy);
    if (s >= limit) return s;
  }
  return s;
}

function cyclicGapReversed(line: ReadonlyArray<Point>, target: ReadonlyArray<Point>, shift: number, limit: number): number {
  const ringLen = line.length - 1;
  const startIdx = ringLen - 1 - shift;
  const dx0 = line[startIdx][0] - target[ringLen][0], dy0 = line[startIdx][1] - target[ringLen][1];
  let s = Math.sqrt(dx0 * dx0 + dy0 * dy0);
  if (s >= limit) return s;
  for (let i = 0; i < ringLen; i++) {
    let k = i + shift;
    if (k >= ringLen) k -= ringLen;
    const idx = ringLen - 1 - k;
    const dx = line[idx][0] - target[i][0], dy = line[idx][1] - target[i][1];
    s += Math.sqrt(dx * dx + dy * dy);
    if (s >= limit) return s;
  }
  return s;
}

function materializeCyclicShift(line: ReadonlyArray<Point>, shift: number, reversed: boolean): Stroke {
  const ringLen = line.length - 1;
  const out: Stroke = new Array(line.length);
  if (!reversed) {
    for (let i = 0; i < ringLen; i++) {
      let idx = i + shift;
      if (idx >= ringLen) idx -= ringLen;
      out[i] = line[idx];
    }
  } else {
    for (let i = 0; i < ringLen; i++) {
      let k = i + shift;
      if (k >= ringLen) k -= ringLen;
      out[i] = line[ringLen - 1 - k];
    }
  }
  out[ringLen] = out[0];
  return out;
}

export function hungarianMatch(costMatrix: ReadonlyArray<ReadonlyArray<number>>): number[] {
  const n = costMatrix.length;
  if (n === 0) return [];
  const u = new Float64Array(n + 1), v = new Float64Array(n + 1);
  const p = new Int32Array(n + 1), way = new Int32Array(n + 1);

  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(n + 1).fill(Infinity);
    const used = new Uint8Array(n + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = Infinity, j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (!used[j]) {
          const cur = costMatrix[i0 - 1][j - 1] - u[i0] - v[j];
          if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
          if (minv[j] < delta) { delta = minv[j]; j1 = j; }
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) { u[p[j]] += delta; v[j] -= delta; }
        else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const assign = new Array<number>(n);
  for (let j = 1; j <= n; j++) if (p[j] > 0) assign[p[j] - 1] = j - 1;
  return assign;
}

const WARP_COST_BUF = new Float64Array(POINTS * POINTS);
const WARP_FROM_BUF = new Int8Array(POINTS * POINTS);
const WARP_SX_BUF = new Float64Array(POINTS);
const WARP_SY_BUF = new Float64Array(POINTS);
const WARP_SC_BUF = new Uint16Array(POINTS);

export function warp(line: ReadonlyArray<Point>, to: ReadonlyArray<Point>): Stroke {
  const n = to.length, reuse = n <= POINTS;
  const cost = reuse ? WARP_COST_BUF : new Float64Array(n * n);
  const from = reuse ? WARP_FROM_BUF : new Int8Array(n * n);

  for (let i = 0; i < n; i++) {
    const row = i * n, prevRow = row - n;
    const jStart = Math.max(0, i - BAND), jEnd = Math.min(n - 1, i + BAND);
    const lx = line[i][0], ly = line[i][1];
    for (let j = jStart; j <= jEnd; j++) {
      const dx = lx - to[j][0], dy = ly - to[j][1], dist = Math.sqrt(dx * dx + dy * dy);
      if (i === 0 && j === 0) { cost[0] = dist; continue; }
      const diag = i && j ? cost[prevRow + j - 1] : Infinity;
      const up = i && j <= i - 1 + BAND ? cost[prevRow + j] : Infinity;
      const left = j && j - 1 >= i - BAND ? cost[row + j - 1] : Infinity;
      let k = 0, best = diag;
      if (up < best) { best = up; k = 1; }
      if (left < best) { best = left; k = 2; }
      cost[row + j] = best + dist;
      from[row + j] = k;
    }
  }

  const sx = reuse ? WARP_SX_BUF : new Float64Array(n);
  const sy = reuse ? WARP_SY_BUF : new Float64Array(n);
  const sc = reuse ? WARP_SC_BUF : new Uint16Array(n);
  if (reuse) { sx.fill(0, 0, n); sy.fill(0, 0, n); sc.fill(0, 0, n); }
  let i = n - 1, j = n - 1;
  while (true) {
    sx[j] += line[i][0]; sy[j] += line[i][1]; sc[j] += 1;
    if (i === 0 && j === 0) break;
    const k = from[i * n + j];
    if (k === 0) { i--; j--; } else if (k === 1) i--; else j--;
  }
  const out: Stroke = new Array(n);
  for (let p = 0; p < n; p++) out[p] = [sx[p] / sc[p], sy[p] / sc[p]];
  return out;
}

export function lineUpWithOrder(
  lines: ReadonlyArray<Stroke>,
  to: ReadonlyArray<Stroke>,
  asDrawn = false,
  skipWarp = false
): LineUpResult {
  const k = lines.length;
  const lineInfos = !asDrawn ? lines.map(strokeRingInfo) : null;
  const toInfos = !asDrawn ? to.map(strokeRingInfo) : null;
  const best = to.map((target, ti) => {
    const tInfo = toInfos ? toInfos[ti] : null;
    return lines.map((line, li) => {
      const n = line.length;
      const fwd = pointGap(line, target);
      const rev = pointGapReversed(line, target);
      const revOpenCost = rev * REV_OPEN_MULT + REV_OPEN_BIAS * n;
      let bestCost = fwd, bestShift = 0, bestRev = false, bestCyclic = false;
      if (revOpenCost < bestCost) {
        bestCost = revOpenCost;
        bestRev = true;
      }
      if (!asDrawn && tInfo && lineInfos && n >= 4 && target.length === n) {
        const lInfo = lineInfos[li];
        const rMax = Math.max(lInfo.openRatio, tInfo.openRatio);
        const seamCost = n * CYCLIC_SEAM_SCALE * rMax * rMax;
        if (seamCost < bestCost) {
          // Continuous s = 0 reversal: smoothly removes open-stroke reversal bias as endpoint gaps -> 0
          const revContinuousCost = rev + seamCost;
          if (revContinuousCost < bestCost) {
            bestCost = revContinuousCost;
            bestShift = 0;
            bestRev = true;
            bestCyclic = false;
          }
          // Exact triangle-inequality branch-and-bound lower bound for all cyclic shifts s > 0:
          // sum_i ||cand[i] - target[i]|| >= ||(S_ring + c_L - S_T) + (cand[last] - c_L)|| >= ||S_ring + c_L - S_T|| - maxR
          const dSum = Math.hypot(lInfo.ringSumX + lInfo.cx - tInfo.sumX, lInfo.ringSumY + lInfo.cy - tInfo.sumY);
          const cyclicLowerBound = seamCost + Math.max(0, dSum - lInfo.maxR);
          if (cyclicLowerBound < bestCost) {
            const ringLen = n - 1;
            for (let s = 2; s < ringLen; s += 2) {
              const limit = bestCost - seamCost;
              const cf = cyclicGapForward(line, target, s, limit) + seamCost;
              if (cf < bestCost) {
                bestCost = cf;
                bestShift = s;
                bestRev = false;
                bestCyclic = true;
              }
              const limitRev = bestCost - seamCost;
              const cr = cyclicGapReversed(line, target, s, limitRev) + seamCost;
              if (cr < bestCost) {
                bestCost = cr;
                bestShift = s;
                bestRev = true;
                bestCyclic = true;
              }
            }
          }
        }
      }
      return { cost: bestCost, shift: bestShift, reversed: bestRev, cyclic: bestCyclic };
    });
  });

  const canonicalToDrawn = hungarianMatch(best.map((row) => row.map((cell) => cell.cost)));
  const drawnOrderOfCanonical = new Array<number>(k);
  const reversedFlags = new Array<boolean>(k);
  const cyclicFlags = new Array<boolean>(k);
  const unwarped = new Array<Stroke>(k);
  let sumCost = 0, maxCost = 0;

  const aligned = canonicalToDrawn.map((drawnIdx, canonicalIdx) => {
    drawnOrderOfCanonical[drawnIdx] = canonicalIdx;
    const cell = best[canonicalIdx][drawnIdx];
    reversedFlags[canonicalIdx] = cell.reversed;
    cyclicFlags[canonicalIdx] = cell.cyclic;
    sumCost += cell.cost;
    if (cell.cost > maxCost) maxCost = cell.cost;
    const matchedLine = cell.cyclic
      ? materializeCyclicShift(lines[drawnIdx], cell.shift, cell.reversed)
      : cell.reversed
        ? [...lines[drawnIdx]].reverse()
        : lines[drawnIdx];
    unwarped[canonicalIdx] = matchedLine;
    return asDrawn || skipWarp ? matchedLine : warp(matchedLine, to[canonicalIdx]);
  });

  return {
    aligned, unwarped, drawnOrderOfCanonical, canonicalToDrawn, reversedFlags, cyclicFlags,
    costDist: k > 0 ? sumCost / (k * POINTS) : 0,
    maxStrokeCost: maxCost / POINTS,
  };
}

export function alignedPairMetrics(
  linesA: ReadonlyArray<Stroke>,
  linesB: ReadonlyArray<Stroke>
): { dist: number; maxStrokeDist: number; minCos: number; measuredTangentCount: number; shareDiff: number } {
  if (linesA.length === 0) return { dist: 0, maxStrokeDist: 0, minCos: 1, measuredTangentCount: 0, shareDiff: 0 };
  const match = lineUpWithOrder(linesA, linesB, false, true);
  const { minCos, measuredCount } = strokeTangentStats(match.unwarped, linesB);
  return {
    dist: match.costDist,
    maxStrokeDist: match.maxStrokeCost,
    minCos,
    measuredTangentCount: measuredCount,
    shareDiff: inkShareDiff(match.unwarped, linesB),
  };
}
