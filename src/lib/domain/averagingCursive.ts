/**
 * Stroke-Count-Agnostic Continuous Cursive & Split-Stroke Alignment (Bitter Lesson [R268]).
 * Aligns drawings with K !== S strokes (cursive-merged, 1-stroke full-char, or split-stroke)
 * onto canonical strokes via oriented Subsequence DTW + adjacent stroke chaining.
 */
import type { Point, Stroke } from '$lib/types';
import { POINTS, resample, strokeLength, strokeTangentStats } from './strokeGeometry';
import { pointGap, warp } from './averagingAlign';
import {
  CROSS_CAND_MAX_PTS, CROSS_CAND_MIN_PTS, CROSS_JOIN_MAX_GAP, CROSS_JOIN_MAX_GAP_SUM,
  CROSS_LEFT_WEIGHT, CROSS_MAX_INK_RATIO, CROSS_MAX_LEN_RATIO, CROSS_MAX_PAIR_EVALS,
  CROSS_MAX_POINT_FLOOR, CROSS_MAX_POINT_MULT, CROSS_MAX_TRIPLE_EVALS, CROSS_MIN_COVERAGE,
  CROSS_MIN_INK_RATIO, CROSS_MIN_LEN_RATIO, CROSS_MIN_TANGENT_COS, CROSS_OVERLAP_MAX,
  CROSS_QUERY_PTS, CROSS_REV_OPEN_BIAS, CROSS_SINGLE_STROKE_MAX_PTS, CROSS_SPLIT_MAX_CANDS,
  CROSS_TAN_WEIGHT, CROSS_UP_PENALTY, farDistFor, huberWeight, median,
} from './averagingTypes';

type BBox = [number, number, number, number];
export interface PreparedCrossTarget { full: Stroke; query: Stroke; tan: Stroke; len: number; box: BBox; isCyclic: boolean; }
export interface PreparedCrossTargets { targets: PreparedCrossTarget[]; totalInk: number; targetStep: number; farGate: number; maxPointGate: number; }
interface PreparedCand { idx: number; pts: Stroke; tan: Stroke; len: number; box: BBox; openRatio: number; }
export interface CrossStrokeMatch {
  canonicalIdx: number; aligned: Stroke; dist: number; maxPointDist: number; weight: number;
  claims: Array<{ candIdx: number; u0: number; u1: number }>; rankScore: number;
}
export interface CrossDrawingAlignment { accepted: boolean; matchedCount: number; meanDist: number; matches: Array<CrossStrokeMatch | null>; }

const SUBSEQ_DP = new Float64Array(CROSS_QUERY_PTS * (CROSS_SINGLE_STROKE_MAX_PTS * 2 + 2));
const SUBSEQ_FROM = new Uint8Array(CROSS_QUERY_PTS * (CROSS_SINGLE_STROKE_MAX_PTS * 2 + 2));

const dist2 = (ax: number, ay: number, bx: number, by: number): number => { const dx = ax - bx, dy = ay - by; return dx * dx + dy * dy; };
const bboxOf = (pts: ReadonlyArray<Point>): BBox => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i++) { const x = pts[i][0], y = pts[i][1]; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
};
const boxHit = (a: BBox, b: BBox, m: number): boolean => a[0] - m <= b[2] && a[2] + m >= b[0] && a[1] - m <= b[3] && a[3] + m >= b[1];

const unitTangents = (pts: ReadonlyArray<Point>): Stroke => pts.map((_, i): Point => {
  const a = pts[i > 0 ? i - 1 : 0], b = pts[i + 1 < pts.length ? i + 1 : pts.length - 1];
  const dx = b[0] - a[0], dy = b[1] - a[1], n = Math.sqrt(dx * dx + dy * dy);
  return n > 1e-6 ? [dx / n, dy / n] : [0, 0];
});

export function reconcilePeriodicSeamCross(line: ReadonlyArray<Point>): Stroke {
  const n = line.length;
  if (n < 3) return line.map(([x, y]): Point => [x, y]);
  const dx = line[0][0] - line[n - 1][0], dy = line[0][1] - line[n - 1][1], inv = 1 / (n - 1);
  const out: Stroke = Array.from({ length: n }, (_, i): Point => [line[i][0] + dx * (i * inv - 0.5), line[i][1] + dy * (i * inv - 0.5)]);
  out[n - 1] = [out[0][0], out[0][1]];
  return out;
}

export function prepareCrossTargets(canonicalStrokes: ReadonlyArray<Stroke>, isCyclicFlags?: ReadonlyArray<boolean>): PreparedCrossTargets {
  const lens: number[] = [];
  let totalInk = 0;
  const targets = canonicalStrokes.map((stroke, s): PreparedCrossTarget => {
    const full = stroke.length === POINTS ? stroke : resample(stroke, POINTS);
    const len = strokeLength(full);
    lens.push(len);
    totalInk += Math.max(26, len);
    const gap = full.length >= 2 ? Math.sqrt(dist2(full[0][0], full[0][1], full[full.length - 1][0], full[full.length - 1][1])) : 0;
    const query = resample(full, CROSS_QUERY_PTS);
    return { full, query, tan: unitTangents(query), len, box: bboxOf(full), isCyclic: Boolean(isCyclicFlags?.[s]) || (len >= 120 && (len > 1 ? gap / len : 1) < 0.2) };
  });
  const medLen = Math.max(120, Math.min(600, median(lens) || 320));
  const farGate = farDistFor(canonicalStrokes.length);
  return { targets, totalInk, targetStep: Math.max(18, medLen / (CROSS_QUERY_PTS - 1)), farGate, maxPointGate: Math.max(CROSS_MAX_POINT_FLOOR, farGate * CROSS_MAX_POINT_MULT) };
}

function anchorsNearCand(t: PreparedCrossTarget, cPts: ReadonlyArray<Point>, limSq: number): boolean {
  const anchors = [t.full[0], t.full[POINTS >> 1], t.full[POINTS - 1]];
  const step = cPts.length > 48 ? 2 : 1;
  for (let a = 0; a < 3; a++) {
    const ax = anchors[a][0], ay = anchors[a][1];
    let ok = false;
    for (let j = 0; j < cPts.length; j += step) {
      if (dist2(ax, ay, cPts[j][0], cPts[j][1]) <= limSq) { ok = true; break; }
    }
    if (!ok && step > 1 && dist2(ax, ay, cPts[cPts.length - 1][0], cPts[cPts.length - 1][1]) <= limSq) ok = true;
    if (!ok) return false;
  }
  return true;
}

function runSubseqDtw(qPts: ReadonlyArray<Point>, qTan: ReadonlyArray<Point>, useTan: boolean, cPts: ReadonlyArray<Point>, cTan: ReadonlyArray<Point>, rev: boolean, revBias: number) {
  const q = qPts.length, m = cPts.length, need = q * m;
  const dp = need <= SUBSEQ_DP.length ? SUBSEQ_DP : new Float64Array(need);
  const from = need <= SUBSEQ_FROM.length ? SUBSEQ_FROM : new Uint8Array(need);
  const tanScale = useTan ? CROSS_TAN_WEIGHT : 0, tanSign = rev ? -1 : 1;
  for (let i = 0; i < q; i++) {
    const qx = qPts[i][0], qy = qPts[i][1], qtx = qTan[i][0], qty = qTan[i][1], row = i * m, prev = row - m;
    for (let j = 0; j < m; j++) {
      const cj = rev ? m - 1 - j : j;
      const dx = qx - cPts[cj][0], dy = qy - cPts[cj][1];
      let c = Math.sqrt(dx * dx + dy * dy) + revBias;
      if (tanScale > 0) { const dot = (qtx * cTan[cj][0] + qty * cTan[cj][1]) * tanSign; c += tanScale * (1 - (dot > 0 ? dot : 0)); }
      if (i === 0) { dp[j] = c; from[j] = 0; }
      else if (j === 0) { dp[row] = dp[prev] + c * CROSS_UP_PENALTY; from[row] = 1; }
      else {
        const d0 = dp[prev + j - 1] + c, d1 = dp[prev + j] + c * CROSS_UP_PENALTY, d2 = dp[row + j - 1] + c * CROSS_LEFT_WEIGHT;
        if (d0 <= d1 && d0 <= d2) { dp[row + j] = d0; from[row + j] = 0; }
        else if (d1 <= d2) { dp[row + j] = d1; from[row + j] = 1; }
        else { dp[row + j] = d2; from[row + j] = 2; }
      }
    }
  }
  const last = (q - 1) * m;
  let jEnd = 0, bestCost = dp[last];
  for (let j = 1; j < m; j++) if (dp[last + j] < bestCost) { bestCost = dp[last + j]; jEnd = j; }
  let i = q - 1, j = jEnd;
  while (i > 0) { const f = from[i * m + j]; if (f === 0) { i--; j--; } else if (f === 1) i--; else j--; }
  return { jStart: j, jEnd, cost: bestCost };
}

function projSeg(p: Point, a: Point, b: Point): { pt: Point; d2: number; t: number } {
  const vx = b[0] - a[0], vy = b[1] - a[1], l2 = vx * vx + vy * vy;
  const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / l2)) : 0;
  const qx = a[0] + vx * t, qy = a[1] + vy * t;
  return { pt: [qx, qy], d2: dist2(p[0], p[1], qx, qy), t };
}

function evalPolyline(t: PreparedCrossTarget, cPts: ReadonlyArray<Point>, cTan: ReadonlyArray<Point>, allowRev: boolean, farGate: number, maxPtGate: number) {
  const useTan = t.len >= 95, revBias = t.isCyclic ? 0 : CROSS_REV_OPEN_BIAS;
  let ch = runSubseqDtw(t.query, t.tan, useTan, cPts, cTan, false, 0), rev = false;
  if (allowRev) {
    const r = runSubseqDtw(t.query, t.tan, useTan, cPts, cTan, true, revBias);
    if (r.cost < ch.cost) { ch = r; rev = true; }
  }
  const m = cPts.length, at = (k: number): Point => cPts[rev ? m - 1 - k : k];
  let sub: Stroke, fracStart = ch.jStart, fracEnd = ch.jEnd;
  if (ch.jStart === ch.jEnd) {
    const p = at(ch.jStart); sub = [p, p];
  } else {
    let sPt = at(ch.jStart), inS = ch.jStart + 1, bd = Infinity;
    if (ch.jStart > 0) { const pr = projSeg(t.full[0], at(ch.jStart - 1), at(ch.jStart)); bd = pr.d2; sPt = pr.pt; fracStart = ch.jStart - 1 + pr.t; inS = ch.jStart; }
    const ps2 = projSeg(t.full[0], at(ch.jStart), at(ch.jStart + 1));
    if (ps2.d2 < bd) { sPt = ps2.pt; fracStart = ch.jStart + ps2.t; inS = ch.jStart + 1; }
    let ePt = at(ch.jEnd), inE = ch.jEnd - 1;
    const pe1 = projSeg(t.full[POINTS - 1], at(ch.jEnd - 1), at(ch.jEnd));
    bd = pe1.d2; ePt = pe1.pt; fracEnd = ch.jEnd - 1 + pe1.t; inE = ch.jEnd - 1;
    if (ch.jEnd + 1 < m) { const pe2 = projSeg(t.full[POINTS - 1], at(ch.jEnd), at(ch.jEnd + 1)); if (pe2.d2 < bd) { ePt = pe2.pt; fracEnd = ch.jEnd + pe2.t; inE = ch.jEnd; } }
    sub = [sPt]; for (let k = inS; k <= inE; k++) sub.push(at(k)); sub.push(ePt);
  }
  const subLen = strokeLength(sub);
  if (t.len >= 60 ? subLen / t.len < CROSS_MIN_LEN_RATIO || subLen / t.len > CROSS_MAX_LEN_RATIO : subLen > Math.max(120, t.len * 2.5)) return null;
  const sub48 = resample(sub, POINTS);
  const unwarpedDist = pointGap(sub48, t.full) / POINTS;
  if (unwarpedDist > farGate * 1.55) return null;
  if (useTan) { const st = strokeTangentStats([sub48], [t.full]); if (st.measuredCount >= 1 && st.minCos < CROSS_MIN_TANGENT_COS) return null; }
  const aligned = t.isCyclic ? reconcilePeriodicSeamCross(warp(sub48, t.full)) : warp(sub48, t.full);
  const dist = (pointGap(aligned, t.full) / POINTS) * 0.65 + unwarpedDist * 0.35;
  if (dist > farGate) return null;
  const limSq = maxPtGate * maxPtGate;
  let maxD2 = 0;
  for (let p = 0; p < POINTS; p++) { const d2 = dist2(aligned[p][0], aligned[p][1], t.full[p][0], t.full[p][1]); if (d2 > maxD2) maxD2 = d2; }
  return maxD2 > limSq ? null : { aligned, dist, maxPointDist: Math.sqrt(maxD2), fracStart, fracEnd, rev };
}

const orientPt = (c: PreparedCand, rev: boolean, end: boolean): Point => (rev ? !end : end) ? c.pts[c.pts.length - 1] : c.pts[0];
const chainOf = (sts: PreparedCand[], revs: boolean[], step: number) => {
  const raw: Stroke = [];
  for (let i = 0; i < sts.length; i++) {
    const p = sts[i].pts;
    if (!revs[i]) for (let k = 0; k < p.length; k++) raw.push(p[k]);
    else for (let k = p.length - 1; k >= 0; k--) raw.push(p[k]);
  }
  const pts = resample(raw, Math.max(CROSS_CAND_MIN_PTS, Math.min(CROSS_CAND_MAX_PTS, Math.round(strokeLength(raw) / step) + 1)));
  return { pts, tan: unitTangents(pts), claims: sts.map((s) => ({ candIdx: s.idx, u0: 0, u1: 1 })) };
};

export function alignCrossStrokeDrawingToCanonical(candNormalized: ReadonlyArray<Stroke>, prep: PreparedCrossTargets): CrossDrawingAlignment {
  const sc = prep.targets.length, kLen = candNormalized.length;
  const matches: Array<CrossStrokeMatch | null> = new Array(sc).fill(null);
  if (sc === 0 || kLen === 0 || kLen === sc || kLen > Math.max(24, sc * 2 + 6)) {
    return { accepted: false, matchedCount: 0, meanDist: Infinity, matches };
  }
  let candInk = 0;
  const rawLens = new Float64Array(kLen);
  for (let i = 0; i < kLen; i++) { const l = strokeLength(candNormalized[i]); rawLens[i] = l; candInk += Math.max(26, l); }
  if (prep.totalInk > 0 && (candInk < prep.totalInk * CROSS_MIN_INK_RATIO || candInk > prep.totalInk * CROSS_MAX_INK_RATIO)) {
    return { accepted: false, matchedCount: 0, meanDist: Infinity, matches };
  }
  const maxPts = kLen === 1 ? CROSS_SINGLE_STROKE_MAX_PTS : CROSS_CAND_MAX_PTS;
  const cands: PreparedCand[] = candNormalized.map((raw, idx) => {
    const pts = resample(raw, Math.max(CROSS_CAND_MIN_PTS, Math.min(maxPts, Math.round(rawLens[idx] / prep.targetStep) + 1)));
    const len = strokeLength(pts), gap = pts.length >= 2 ? Math.sqrt(dist2(pts[0][0], pts[0][1], pts[pts.length - 1][0], pts[pts.length - 1][1])) : 0;
    return { idx, pts, tan: unitTangents(pts), len, box: bboxOf(pts), openRatio: len > 1 ? gap / len : 1 };
  });
  const { farGate, maxPointGate, targetStep } = prep, margin = Math.max(150, farGate * 1.6);
  const anchorLimSq = (maxPointGate * 1.15) ** 2;
  const all: CrossStrokeMatch[] = [];

  for (let s = 0; s < sc; s++) {
    const t = prep.targets[s];
    let bestSingle = Infinity;
    for (const c of cands) {
      if (!boxHit(c.box, t.box, margin) || !anchorsNearCand(t, c.pts, anchorLimSq)) continue;
      const ringDbl = t.isCyclic && c.openRatio < 0.24 && c.pts.length >= 6;
      const ePts = ringDbl ? [...c.pts.slice(0, -1), ...c.pts] : c.pts;
      const eTan = ringDbl ? [...c.tan.slice(0, -1), ...c.tan] : c.tan;
      const r = evalPolyline(t, ePts, eTan, true, farGate, maxPointGate);
      if (!r) continue;
      if (r.dist < bestSingle) bestSingle = r.dist;
      const denom = Math.max(1, c.pts.length - 1);
      const a = ringDbl ? 0 : Math.max(0, Math.min(1, (r.rev ? ePts.length - 1 - r.fracEnd : r.fracStart) / denom));
      const b = ringDbl ? 1 : Math.max(0, Math.min(1, (r.rev ? ePts.length - 1 - r.fracStart : r.fracEnd) / denom));
      all.push({ canonicalIdx: s, aligned: r.aligned, dist: r.dist, maxPointDist: r.maxPointDist, weight: huberWeight(r.dist), claims: [{ candIdx: c.idx, u0: Math.min(a, b), u1: Math.max(a, b) }], rankScore: r.dist });
    }

    if (kLen >= 2 && kLen <= sc * 2 + 4 && t.len >= 100 && bestSingle > farGate * 0.9) {
      const nearSq = Math.max(155, farGate * 1.65) ** 2;
      const proj = (p: Point) => { let bi = 0, bd = Infinity; for (let i = 0; i < t.query.length; i++) { const d = dist2(p[0], p[1], t.query[i][0], t.query[i][1]); if (d < bd) { bd = d; bi = i; } } return bi; };
      const near = cands.filter((c) => boxHit(c.box, t.box, margin)).map((c) => {
        const st = Math.max(1, Math.floor(c.pts.length / 8)); let nc = 0, tot = 0, ds = 0;
        for (let j = 0; j < c.pts.length; j += st) {
          let bd = Infinity; for (let i = 0; i < t.query.length; i++) { const d = dist2(c.pts[j][0], c.pts[j][1], t.query[i][0], t.query[i][1]); if (d < bd) bd = d; }
          if (bd <= nearSq) nc++; ds += Math.sqrt(bd); tot++;
        }
        return tot && nc / tot >= 0.5 ? { c, md: ds / tot, sp: proj(c.pts[0]), ep: proj(c.pts[c.pts.length - 1]) } : null;
      }).filter((x): x is NonNullable<typeof x> => x !== null).sort((a, b) => a.md - b.md || a.c.idx - b.c.idx).slice(0, CROSS_SPLIT_MAX_CANDS);

      let bestPair = bestSingle;
      const sP = (n: (typeof near)[number], r: boolean) => (r ? n.ep : n.sp), eP = (n: (typeof near)[number], r: boolean) => (r ? n.sp : n.ep);
      const pairs: Array<[number, number, boolean, boolean, number, number]> = [];
      for (let i = 0; i < near.length; i++) for (let j = 0; j < near.length; j++) if (i !== j) {
        for (const rA of [false, true]) if (eP(near[i], rA) + 2 >= sP(near[i], rA)) {
          const pA0 = orientPt(near[i].c, rA, false), pA1 = orientPt(near[i].c, rA, true);
          for (const rB of [false, true]) if (eP(near[j], rB) + 2 >= sP(near[j], rB) && sP(near[j], rB) + 2 >= sP(near[i], rA)) {
            const pB0 = orientPt(near[j].c, rB, false), gap = Math.sqrt(dist2(pA1[0], pA1[1], pB0[0], pB0[1]));
            if (gap > CROSS_JOIN_MAX_GAP) continue;
            const pB1 = orientPt(near[j].c, rB, true);
            const score = gap + Math.abs(near[i].c.len + near[j].c.len - t.len) * 0.35
              + Math.sqrt(dist2(pA0[0], pA0[1], t.full[0][0], t.full[0][1])) * 0.35
              + Math.sqrt(dist2(pB1[0], pB1[1], t.full[POINTS - 1][0], t.full[POINTS - 1][1])) * 0.35;
            pairs.push([i, j, rA, rB, gap, score]);
          }
        }
      }
      pairs.sort((a, b) => a[5] - b[5]);
      for (const [i, j, rA, rB, gap] of pairs.slice(0, CROSS_MAX_PAIR_EVALS)) {
        const ch = chainOf([near[i].c, near[j].c], [rA, rB], targetStep);
        const r = evalPolyline(t, ch.pts, ch.tan, false, farGate, maxPointGate);
        if (r) { if (r.dist < bestPair) bestPair = r.dist; all.push({ canonicalIdx: s, aligned: r.aligned, dist: r.dist, maxPointDist: r.maxPointDist, weight: huberWeight(r.dist), claims: ch.claims, rankScore: r.dist + gap * 0.08 }); }
      }
      if (near.length >= 3 && t.len >= 380 && bestPair > farGate * 0.9) {
        const trips: Array<[number, number, number, boolean, boolean, boolean, number, number]> = [];
        for (let i = 0; i < near.length; i++) for (const rA of [false, true]) if (eP(near[i], rA) + 2 >= sP(near[i], rA)) {
          const eA = orientPt(near[i].c, rA, true);
          for (let j = 0; j < near.length; j++) if (j !== i) for (const rB of [false, true]) if (eP(near[j], rB) + 2 >= sP(near[j], rB) && sP(near[j], rB) + 2 >= sP(near[i], rA)) {
            const pB0 = orientPt(near[j].c, rB, false), g1 = Math.sqrt(dist2(eA[0], eA[1], pB0[0], pB0[1]));
            if (g1 > CROSS_JOIN_MAX_GAP) continue;
            const eB = orientPt(near[j].c, rB, true);
            for (let k = 0; k < near.length; k++) if (k !== i && k !== j) for (const rC of [false, true]) if (eP(near[k], rC) + 2 >= sP(near[k], rC) && sP(near[k], rC) + 2 >= sP(near[j], rB)) {
              const pC0 = orientPt(near[k].c, rC, false), g2 = Math.sqrt(dist2(eB[0], eB[1], pC0[0], pC0[1]));
              if (g2 <= CROSS_JOIN_MAX_GAP && g1 + g2 <= CROSS_JOIN_MAX_GAP_SUM) {
                const sc3 = g1 + g2 + Math.abs(near[i].c.len + near[j].c.len + near[k].c.len - t.len) * 0.35;
                trips.push([i, j, k, rA, rB, rC, g1 + g2, sc3]);
              }
            }
          }
        }
        trips.sort((a, b) => a[7] - b[7]);
        for (const [i, j, k, rA, rB, rC, g] of trips.slice(0, CROSS_MAX_TRIPLE_EVALS)) {
          const ch = chainOf([near[i].c, near[j].c, near[k].c], [rA, rB, rC], targetStep);
          const r = evalPolyline(t, ch.pts, ch.tan, false, farGate, maxPointGate);
          if (r) all.push({ canonicalIdx: s, aligned: r.aligned, dist: r.dist, maxPointDist: r.maxPointDist, weight: huberWeight(r.dist), claims: ch.claims, rankScore: r.dist + g * 0.08 });
        }
      }
    }
  }

  all.sort((a, b) => a.rankScore - b.rankScore || a.canonicalIdx - b.canonicalIdx);
  const claimed: Array<Array<[number, number]>> = Array.from({ length: kLen }, () => []);
  let matchedCount = 0, distSum = 0;
  for (const m of all) {
    if (matches[m.canonicalIdx]) continue;
    const hit = m.claims.some((cl) => claimed[cl.candIdx].some(([a, b]) => {
      const inter = Math.min(cl.u1, b) - Math.max(cl.u0, a);
      return inter > 0 && inter / Math.max(1e-4, Math.min(cl.u1 - cl.u0, b - a)) > CROSS_OVERLAP_MAX;
    }));
    if (hit) continue;
    matches[m.canonicalIdx] = m;
    for (const cl of m.claims) claimed[cl.candIdx].push([cl.u0, cl.u1]);
    matchedCount++; distSum += m.dist;
  }
  return { accepted: matchedCount >= (sc <= 2 ? 1 : Math.ceil(sc * CROSS_MIN_COVERAGE)), matchedCount, meanDist: matchedCount ? distSum / matchedCount : Infinity, matches };
}
