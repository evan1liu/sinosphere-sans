import type { Point, Stroke } from '$lib/types';
import { POINTS, inkShareDiff, isClosed, smoothCloseLoop, strokeTangentStats } from './strokeGeometry';
import { BAND, REV_OPEN_BIAS, REV_OPEN_MULT, type LineUpResult } from './averagingTypes';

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

function readings(line: Stroke, closed: boolean): Array<{ line: Stroke; reversed: boolean }> {
  const back = [...line].reverse();
  if (!closed) return [{ line, reversed: false }, { line: back, reversed: true }];
  const out: Array<{ line: Stroke; reversed: boolean }> = [];
  const ring = smoothCloseLoop(line).slice(0, -1);
  const dirs = [{ arr: ring, reversed: false }, { arr: [...ring].reverse(), reversed: true }];
  for (const { arr, reversed } of dirs) {
    for (let s = 0; s < arr.length; s += 2) {
      const turned = [...arr.slice(s), ...arr.slice(0, s)];
      out.push({ line: [...turned, turned[0]], reversed });
    }
  }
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
  const closedLines = !asDrawn ? lines.map((l) => isClosed(l)) : null;
  const closedReadings = closedLines ? lines.map((l, i) => (closedLines[i] ? readings(l, true) : null)) : null;
  const best = to.map((target) => {
    const closedT = !asDrawn && isClosed(target);
    return lines.map((line, li) => {
      const candReadings = closedT ? closedReadings?.[li] : null;
      if (!candReadings) {
        const fwd = pointGap(line, target);
        const rev = pointGapReversed(line, target);
        const revCost = rev * REV_OPEN_MULT + REV_OPEN_BIAS * line.length;
        if (revCost < fwd) return { line: null as Stroke | null, cost: revCost, reversed: true };
        return { line, cost: fwd, reversed: false };
      }
      let pick = line, least = Infinity, reversed = false;
      for (const r of candReadings) {
        const g = pointGap(r.line, target);
        if (g < least) { least = g; pick = r.line; reversed = r.reversed; }
      }
      return { line: pick as Stroke | null, cost: least, reversed };
    });
  });

  const canonicalToDrawn = hungarianMatch(best.map((row) => row.map((cell) => cell.cost)));
  const drawnOrderOfCanonical = new Array<number>(k);
  const reversedFlags = new Array<boolean>(k);
  const unwarped = new Array<Stroke>(k);
  let sumCost = 0, maxCost = 0;

  const aligned = canonicalToDrawn.map((drawnIdx, canonicalIdx) => {
    drawnOrderOfCanonical[drawnIdx] = canonicalIdx;
    const cell = best[canonicalIdx][drawnIdx];
    reversedFlags[canonicalIdx] = cell.reversed;
    sumCost += cell.cost;
    if (cell.cost > maxCost) maxCost = cell.cost;
    const matchedLine = cell.line || [...lines[drawnIdx]].reverse();
    unwarped[canonicalIdx] = matchedLine;
    return asDrawn || skipWarp ? matchedLine : warp(matchedLine, to[canonicalIdx]);
  });

  return {
    aligned, unwarped, drawnOrderOfCanonical, canonicalToDrawn, reversedFlags,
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
