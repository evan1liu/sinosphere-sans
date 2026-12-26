import type { Stroke } from '$lib/types';
import { gridDot, inkShareDiff, strokeTangentStats } from './strokeGeometry';
import { alignedPairMetrics, lineUpWithOrder } from './averagingAlign';
import {
  CONSISTENT_CURSIVE_DIST_RATIO, CONSISTENT_CURSIVE_MAX_SHARP, CONSISTENT_CURSIVE_MIN_TIGHT,
  MAX_SUB_CLUSTERS, MEDOID_CAND_CAP, MEDOID_FULL_MAX, MEDOID_PEER_CAP, MEDOID_REF_SIM_WEIGHT,
  MEDOID_SCRIBBLE_WEIGHT, MEDOID_SIM_PEER_CAP, MIN_SHAPE_SIM_BATCH, SCRIBBLE_TIE_GAP,
  TIGHT_DIST_TIE_GAP, batchDistFloorFor, batchMaxStrokeFor, farDistFor, isTightStrokeMatch,
  maxStrokeFarFor, median,
} from './averagingTypes';

export interface ValidBucketItem {
  idx: number; normalized: Stroke[]; resampled: Stroke[]; grid: Float32Array | null;
  strokeCount: number; scribbleScore: number; maxSharp: number; isScribble?: boolean; refSim: number | null;
  region: string; createdAt: string | null;
}

export interface AlignedBucketEntry {
  item: ValidBucketItem; unwarped: Stroke[]; drawnOrderOfCanonical: number[];
  canonicalToDrawn: number[]; reversedFlags: boolean[]; cyclicFlags: boolean[]; dist: number;
  maxStrokeDist: number; minCos: number; measuredTangentCount: number; shareDiff: number; sim: number;
}

export interface EvaluatedSubCluster {
  medoidIdx: number;
  medoid: ValidBucketItem;
  tightInliers: AlignedBucketEntry[];
  tightSize: number;
  tightMedianDist: number;
  tightScribble: number;
  tightMaxSharp: number;
  tightScribbleCount: number;
  tightRefSim: number | null;
}

export interface EvaluatedBucket {
  strokeCount: number; items: ValidBucketItem[]; m: number; medoidIdx: number; medoid: ValidBucketItem;
  alignedEntries: AlignedBucketEntry[]; medianDist: number; mad: number; distCutoff: number;
  batchMaxStroke: number; tightInliers: AlignedBucketEntry[]; tightSize: number;
  tightMedianDist: number; tightScribble: number; tightMaxSharp: number; tightScribbleCount: number;
  tightRefSim: number | null;
  coherentSupport?: number;
  subClusters?: EvaluatedSubCluster[];
}

export function bucketCoherentSupport(b: EvaluatedBucket): number {
  return typeof b.coherentSupport === 'number' && Number.isFinite(b.coherentSupport)
    ? b.coherentSupport
    : b.tightSize;
}

function strideIndices(total: number, limit: number): number[] {
  if (total <= limit) return Array.from({ length: total }, (_, i) => i);
  return Array.from({ length: limit }, (_, k) => Math.floor((k * (total - 1)) / (limit - 1)));
}

export function findBucketMedoid(bucket: ValidBucketItem[]): number {
  const m = bucket.length;
  if (m < 2) return 0;
  const strokeCount = bucket[0].strokeCount, farGate = farDistFor(strokeCount), maxStrokeGate = maxStrokeFarFor(strokeCount);
  const simPeers = strideIndices(m, MEDOID_SIM_PEER_CAP), medSims = new Float64Array(m);
  for (let i = 0; i < m; i++) {
    const sims: number[] = [];
    for (const j of simPeers) if (i !== j) sims.push(gridDot(bucket[i].grid, bucket[j].grid));
    medSims[i] = median(sims);
  }
  const allFull = m <= MEDOID_FULL_MAX;
  const peers = allFull ? Array.from({ length: m }, (_, i) => i) : strideIndices(m, MEDOID_PEER_CAP);
  const cands = allFull ? peers : Array.from({ length: m }, (_, i) => i)
    .sort((a, b) => (medSims[b] - 0.00015 * bucket[b].scribbleScore) - (medSims[a] - 0.00015 * bucket[a].scribbleScore))
    .slice(0, MEDOID_CAND_CAP);

  const cache = new Map<number, { dist: number; maxStrokeDist: number; minCos: number; measuredTangentCount: number; shareDiff: number; sim: number }>();
  const pairMetrics = (a: number, b: number) => {
    const key = a < b ? a * m + b : b * m + a;
    let hit = cache.get(key);
    if (!hit) {
      const pm = alignedPairMetrics(bucket[a].resampled, bucket[b].resampled);
      hit = { ...pm, sim: gridDot(bucket[a].grid, bucket[b].grid) };
      cache.set(key, hit);
    }
    return hit;
  };

  let medoidIdx = cands[0], bestScore = Infinity, bestSim = -1, bestScribble = Infinity;
  for (const i of cands) {
    let costSum = 0, peerCount = 0;
    for (const j of peers) {
      if (i === j) continue;
      const { dist, maxStrokeDist, minCos, measuredTangentCount, shareDiff, sim } = pairMetrics(i, j);
      const isTight = isTightStrokeMatch(dist, maxStrokeDist, minCos, sim, farGate, maxStrokeGate, measuredTangentCount, shareDiff);
      costSum += isTight ? dist : farGate * 1.35 + Math.min(farGate, Math.max(0, dist - farGate) * 0.25 + Math.max(0, maxStrokeDist - maxStrokeGate) * 0.15);
      peerCount++;
    }
    const meanCost = peerCount > 0 ? costSum / peerCount : 0;
    const refBonus = typeof bucket[i].refSim === 'number' ? MEDOID_REF_SIM_WEIGHT * bucket[i].refSim! : 0;
    const score = meanCost + MEDOID_SCRIBBLE_WEIGHT * bucket[i].scribbleScore - refBonus;
    if (score < bestScore - 1e-6 || (Math.abs(score - bestScore) <= 1e-6 && (medSims[i] > bestSim + 1e-6 || (Math.abs(medSims[i] - bestSim) <= 1e-6 && bucket[i].scribbleScore < bestScribble)))) {
      bestScore = score; bestSim = medSims[i]; bestScribble = bucket[i].scribbleScore; medoidIdx = i;
    }
  }
  return medoidIdx;
}

interface ClusterEvaluation {
  medoidLocalIdx: number;
  medoid: ValidBucketItem;
  alignedEntries: AlignedBucketEntry[];
  medianDist: number;
  mad: number;
  distCutoff: number;
  batchMaxStroke: number;
  tightInliers: AlignedBucketEntry[];
  tightSize: number;
  tightMedianDist: number;
  tightScribble: number;
  tightMaxSharp: number;
  tightScribbleCount: number;
  tightRefSim: number | null;
}

function evaluateClusterAgainstMedoid(
  strokeCount: number,
  pool: ValidBucketItem[],
  medoidLocalIdx: number
): ClusterEvaluation {
  const m = pool.length, medoid = pool[medoidLocalIdx];
  const alignedEntries: AlignedBucketEntry[] = pool.map((item, i) => {
    if (i === medoidLocalIdx) {
      return { item, unwarped: medoid.resampled, drawnOrderOfCanonical: medoid.resampled.map((_, k) => k), canonicalToDrawn: medoid.resampled.map((_, k) => k), reversedFlags: medoid.resampled.map(() => false), cyclicFlags: medoid.resampled.map(() => false), dist: 0, maxStrokeDist: 0, minCos: 1, measuredTangentCount: medoid.resampled.length, shareDiff: 0, sim: 1 };
    }
    const match = lineUpWithOrder(item.resampled, medoid.resampled, false, true);
    const { minCos, measuredCount } = strokeTangentStats(match.unwarped, medoid.resampled);
    return { item, unwarped: match.unwarped, drawnOrderOfCanonical: match.drawnOrderOfCanonical, canonicalToDrawn: match.canonicalToDrawn, reversedFlags: match.reversedFlags, cyclicFlags: match.cyclicFlags, dist: match.costDist, maxStrokeDist: match.maxStrokeCost, minCos, measuredTangentCount: measuredCount, shareDiff: inkShareDiff(match.unwarped, medoid.resampled), sim: gridDot(item.grid, medoid.grid) };
  });
  const allDists = alignedEntries.map((e) => e.dist), medianDist = median(allDists), mad = median(allDists.map((d) => Math.abs(d - medianDist)));
  const farGate = farDistFor(strokeCount), maxStrokeGate = maxStrokeFarFor(strokeCount), batchMaxStroke = batchMaxStrokeFor(strokeCount);
  const distCutoff = m >= 4 ? Math.max(batchDistFloorFor(strokeCount), medianDist + 2.0 * Math.max(12, mad)) : Infinity;
  const tightInliers = alignedEntries.filter((e) => e.dist <= distCutoff && isTightStrokeMatch(e.dist, e.maxStrokeDist, e.minCos, e.sim, farGate, maxStrokeGate, e.measuredTangentCount, e.shareDiff));
  const peerDists = tightInliers.filter((e) => e.item !== medoid).map((e) => e.dist);
  const refSims = tightInliers.map((e) => e.item.refSim).filter((v): v is number => typeof v === 'number');
  const tightScribbleCount = tightInliers.reduce((acc, e) => acc + (e.item.isScribble ? 1 : 0), 0);
  return {
    medoidLocalIdx, medoid, alignedEntries, medianDist, mad, distCutoff, batchMaxStroke,
    tightInliers, tightSize: tightInliers.length,
    tightMedianDist: peerDists.length > 0 ? median(peerDists) : Infinity,
    tightScribble: median(tightInliers.map((e) => e.item.scribbleScore)),
    tightMaxSharp: median(tightInliers.map((e) => e.item.maxSharp || 0)),
    tightScribbleCount, tightRefSim: refSims.length > 0 ? median(refSims) : null,
  };
}

function comparePrimaryClusters(
  a: { order: number; eval: ClusterEvaluation },
  b: { order: number; eval: ClusterEvaluation }
): number {
  if (b.eval.tightSize !== a.eval.tightSize) return b.eval.tightSize - a.eval.tightSize;
  if (Math.abs(a.eval.tightScribble - b.eval.tightScribble) > SCRIBBLE_TIE_GAP) {
    return a.eval.tightScribble - b.eval.tightScribble;
  }
  if (
    Number.isFinite(a.eval.tightMedianDist) &&
    Number.isFinite(b.eval.tightMedianDist) &&
    Math.abs(a.eval.tightMedianDist - b.eval.tightMedianDist) > TIGHT_DIST_TIE_GAP
  ) {
    return a.eval.tightMedianDist - b.eval.tightMedianDist;
  }
  if (
    typeof a.eval.tightRefSim === 'number' &&
    typeof b.eval.tightRefSim === 'number' &&
    Math.abs(a.eval.tightRefSim - b.eval.tightRefSim) > 0.08
  ) {
    return b.eval.tightRefSim - a.eval.tightRefSim;
  }
  if (a.eval.tightMedianDist !== b.eval.tightMedianDist) return a.eval.tightMedianDist - b.eval.tightMedianDist;
  if (a.eval.tightScribble !== b.eval.tightScribble) return a.eval.tightScribble - b.eval.tightScribble;
  return a.order - b.order;
}

/**
 * Evaluates a stroke-count bucket via iterative coherent sub-cluster peeling (up to MAX_SUB_CLUSTERS):
 * scores total coherent support across disjoint tight clusters (preventing bimodal allographs from
 * losing to smaller unimodal stroke counts) while choosing the single largest tight cluster as the
 * primary medoid so the averaged meanStrokes stays crisp and never smears incompatible allographs.
 */
export function evaluateCandidateBucket(strokeCount: number, items: ValidBucketItem[]): EvaluatedBucket {
  const m = items.length;
  const firstMedoidIdx = findBucketMedoid(items);
  const firstEval = evaluateClusterAgainstMedoid(strokeCount, items, firstMedoidIdx);
  const peeled: Array<{ order: number; eval: ClusterEvaluation }> = [{ order: 0, eval: firstEval }];

  if (firstEval.tightSize >= 2) {
    let remaining = items;
    let prev = firstEval;
    for (let round = 1; round < MAX_SUB_CLUSTERS; round++) {
      const matched = new Set(prev.tightInliers.map((e) => e.item));
      remaining = remaining.filter((item) => !matched.has(item) && !item.isScribble);
      if (remaining.length < 2) break;
      const subMedoidIdx = findBucketMedoid(remaining);
      const subEval = evaluateClusterAgainstMedoid(strokeCount, remaining, subMedoidIdx);
      if (subEval.tightSize < 2) break;
      peeled.push({ order: round, eval: subEval });
      prev = subEval;
    }
  }

  const primary = [...peeled].sort(comparePrimaryClusters)[0];
  const peeledSupport = peeled.reduce((sum, c) => sum + c.eval.tightSize, 0);
  const primaryGlobalIdx = primary.order === 0 ? firstMedoidIdx : Math.max(0, items.indexOf(primary.eval.medoid));
  const primaryEval = primary.order === 0 ? firstEval : evaluateClusterAgainstMedoid(strokeCount, items, primaryGlobalIdx);
  const coherentSupport = Math.min(m, Math.max(primaryEval.tightSize, peeledSupport));

  const subClusters: EvaluatedSubCluster[] = peeled.map((c) => ({
    medoidIdx: Math.max(0, items.indexOf(c.eval.medoid)),
    medoid: c.eval.medoid,
    tightInliers: c.eval.tightInliers,
    tightSize: c.eval.tightSize,
    tightMedianDist: c.eval.tightMedianDist,
    tightScribble: c.eval.tightScribble,
    tightMaxSharp: c.eval.tightMaxSharp,
    tightScribbleCount: c.eval.tightScribbleCount,
    tightRefSim: c.eval.tightRefSim,
  }));

  return {
    strokeCount, items, m, medoidIdx: primaryGlobalIdx, medoid: primaryEval.medoid,
    alignedEntries: primaryEval.alignedEntries, medianDist: primaryEval.medianDist,
    mad: primaryEval.mad, distCutoff: primaryEval.distCutoff, batchMaxStroke: primaryEval.batchMaxStroke,
    tightInliers: primaryEval.tightInliers, tightSize: primaryEval.tightSize,
    tightMedianDist: primaryEval.tightMedianDist, tightScribble: primaryEval.tightScribble,
    tightMaxSharp: primaryEval.tightMaxSharp, tightScribbleCount: primaryEval.tightScribbleCount,
    tightRefSim: primaryEval.tightRefSim, coherentSupport, subClusters,
  };
}

/**
 * Language-agnostic inter-human consistency test:
 * Authentic cursive (Korean, Chinese, Japanese, etc.) exhibits tight agreement across >= 3
 * independent hands without extreme zigzag chaos, whereas noisy scribbles diverge or trip chaos bounds.
 */
export function hasStrongInterHumanConsistency(b: EvaluatedBucket): boolean {
  if (b.tightSize < CONSISTENT_CURSIVE_MIN_TIGHT) return false;
  if (!Number.isFinite(b.tightMedianDist)) return false;
  if (b.tightMedianDist > farDistFor(b.strokeCount) * CONSISTENT_CURSIVE_DIST_RATIO) return false;
  if (b.tightMaxSharp > CONSISTENT_CURSIVE_MAX_SHARP) return false;
  if (b.tightSize - b.tightScribbleCount < CONSISTENT_CURSIVE_MIN_TIGHT) return false;
  if (typeof b.tightRefSim === 'number' && b.tightRefSim < MIN_SHAPE_SIM_BATCH) return false;
  return true;
}

function pickBestBucketFromPool(pool: EvaluatedBucket[], refStrokeCount = 0): EvaluatedBucket {
  const consistentPool = pool.filter(hasStrongInterHumanConsistency);
  const basePool = consistentPool.length > 0 ? consistentPool : pool;
  const minScribble = Math.min(...basePool.map((b) => b.tightScribble));
  const cleanPool = basePool.filter((b) => b.tightScribble <= minScribble + SCRIBBLE_TIE_GAP);
  const minDist = Math.min(...cleanPool.map((b) => b.tightMedianDist));
  const tightPool = Number.isFinite(minDist) ? cleanPool.filter((b) => b.tightMedianDist <= minDist + TIGHT_DIST_TIE_GAP) : cleanPool;
  return tightPool.sort((a, b) => {
    if (typeof a.tightRefSim === 'number' && typeof b.tightRefSim === 'number' && Math.abs(a.tightRefSim - b.tightRefSim) > 0.08) return b.tightRefSim - a.tightRefSim;
    if (refStrokeCount > 0) { const da = Math.abs(a.strokeCount - refStrokeCount), db = Math.abs(b.strokeCount - refStrokeCount); if (da !== db) return da - db; }
    return b.strokeCount - a.strokeCount || b.tightSize - a.tightSize || a.tightMedianDist - b.tightMedianDist || a.tightScribble - b.tightScribble || b.m - a.m;
  })[0];
}

export function selectWinningBucket(evaluated: EvaluatedBucket[], maxSupport: number, refStrokeCount: number): EvaluatedBucket {
  let winner = pickBestBucketFromPool(evaluated.filter((b) => bucketCoherentSupport(b) === maxSupport), refStrokeCount);
  if (maxSupport === 3 && !hasStrongInterHumanConsistency(winner)) {
    const runners = evaluated.filter((b) => bucketCoherentSupport(b) === maxSupport - 1 && (
      (b.tightScribble + SCRIBBLE_TIE_GAP * 2 <= winner.tightScribble && b.tightMedianDist <= winner.tightMedianDist) ||
      (b.tightMedianDist <= winner.tightMedianDist * 0.72 && b.tightScribble <= winner.tightScribble + SCRIBBLE_TIE_GAP)
    ));
    if (runners.length > 0) winner = pickBestBucketFromPool(runners, refStrokeCount);
  }
  const winnerSupport = bucketCoherentSupport(winner);
  const winnerIsCursive = winner.tightMaxSharp >= 3 || winner.tightScribble > 650 || (refStrokeCount > 0 && winner.strokeCount <= refStrokeCount - 3 && winner.tightScribble > 480);
  const winnerIsMergedMessy = !winnerIsCursive && winner.tightSize <= 3 && (winner.tightScribble > 360 || winner.tightMaxSharp >= 1);
  if (maxSupport <= 4 && !hasStrongInterHumanConsistency(winner) && (winnerIsCursive || winnerIsMergedMessy)) {
    const cleanHigher = evaluated.filter((b) =>
      b !== winner && b.strokeCount >= winner.strokeCount + 1 && b.tightScribble <= 420 && b.tightMaxSharp <= 1 &&
      (winnerIsCursive ? b.tightScribble + 200 <= winner.tightScribble : b.tightScribble <= 360 && b.tightMaxSharp <= winner.tightMaxSharp && b.tightScribble + 120 <= winner.tightScribble && (bucketCoherentSupport(b) >= 2 || b.m >= winner.m))
    );
    const strongCleanHigher = cleanHigher.filter((b) => bucketCoherentSupport(b) >= 2);
    const cleanHigherTotal = cleanHigher.reduce((s, b) => s + b.m, 0);
    const severeCursive = winner.tightMaxSharp >= 3 || winner.tightScribble > 900;
    if (strongCleanHigher.length > 0) {
      const maxCleanSupport = Math.max(...strongCleanHigher.map(bucketCoherentSupport));
      winner = pickBestBucketFromPool(strongCleanHigher.filter((b) => bucketCoherentSupport(b) === maxCleanSupport), refStrokeCount);
    } else if (winnerIsCursive && cleanHigher.length > 0 && (cleanHigherTotal >= winnerSupport || (severeCursive && cleanHigherTotal >= 1))) {
      const maxCleanM = Math.max(...cleanHigher.map((b) => b.m));
      winner = pickBestBucketFromPool(cleanHigher.filter((b) => b.m === maxCleanM), refStrokeCount);
    } else if (winnerIsMergedMessy && winnerSupport <= 2) {
      const equalSupportClean = cleanHigher.filter((b) => b.m >= winner.m && b.tightScribble + 140 <= winner.tightScribble);
      if (equalSupportClean.length > 0) {
        const maxCleanM = Math.max(...equalSupportClean.map((b) => b.m));
        winner = pickBestBucketFromPool(equalSupportClean.filter((b) => b.m === maxCleanM), refStrokeCount);
      }
    }
  }
  return winner;
}
