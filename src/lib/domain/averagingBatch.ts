import type { Point, Stroke } from '$lib/types';
import {
  POINTS, buildInkGridUnit, fitBox, gridDot, isScribbleGeometry,
  resample, validateAndNormalizeStrokes, type NormalizedGeometrySummary,
} from './strokeGeometry';
import { decodeStrokesPayload } from './strokeCodec';
import { warp } from './averagingAlign';
import {
  alignCrossStrokeDrawingToCanonical, prepareCrossTargets, reconcilePeriodicSeamCross,
} from './averagingCursive';
import {
  advanceOrderState, dominantGroupKey, meanOfGroup, orderKeyFromArray, parseOrderKey, simplifySumToStrokes,
} from './averagingGroups';
import {
  bucketCoherentSupport, evaluateCandidateBucket, selectWinningBucket,
  type AlignedBucketEntry, type EvaluatedBucket, type ValidBucketItem,
} from './averagingMedoid';
import {
  ALGO_VERSION, ALT_GROUP_MIN_SHARE, BATCH_OUTLIER_DIST_FLOOR, BATCH_OUTLIER_MAX_STROKE,
  MAX_ALT_STROKE_GROUPS, MAX_GROUP_WEIGHT, MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE,
  MIN_STROKE_TANGENT_COS, OUTLIER_SKIP_FAR, OUTLIER_SKIP_MAX_STROKE_FAR, PULL,
  SMALL_RECOVERY_HIGH_COS, SMALL_RECOVERY_MAX_SCRIBBLE, SMALL_RECOVERY_MAX_SHARE_DIFF,
  SMALL_RECOVERY_MIN_COS, SMALL_RECOVERY_SIM, VALID_ORDER_REGIONS, huberWeight, tenth,
  type OrderTimelineRecord, type OrderVariantRecord, type RawDrawingRecord,
  type RecomputedGlyphState, type StrokeGroup,
} from './averagingTypes';

interface CanonicalInlier extends AlignedBucketEntry {
  aligned: Stroke[];
  weight: number;
}

interface BuiltCanonicalGroup {
  group: StrokeGroup;
  rawSum: Stroke[];
  rawN: number;
  isCyclicCanonical: boolean[];
  canonicalInliers: CanonicalInlier[];
  canonicalPerm: number[];
  invPerm: number[];
  meanStrokes: Stroke[];
}

function reconcilePeriodicSeam(line: ReadonlyArray<Point>): Stroke {
  const n = line.length;
  if (n < 3) return line.map(([x, y]): Point => [x, y]);
  const dx = line[0][0] - line[n - 1][0], dy = line[0][1] - line[n - 1][1], inv = 1 / (n - 1);
  const out: Stroke = Array.from({ length: n }, (_, i): Point => [
    line[i][0] + dx * (i * inv - 0.5),
    line[i][1] + dy * (i * inv - 0.5),
  ]);
  out[n - 1] = [out[0][0], out[0][1]];
  return out;
}

function buildCanonicalGroupFromBucket(bucket: EvaluatedBucket): BuiltCanonicalGroup {
  const { m, strokeCount, medoid, alignedEntries, distCutoff, batchMaxStroke, tightInliers } = bucket;
  let selectedInliers = tightInliers;
  if (selectedInliers.length === 1 && m >= 2) {
    if (m >= 4) {
      const batchKept = alignedEntries.filter(
        (e) =>
          e.sim >= MIN_SHAPE_SIM_BATCH &&
          e.dist <= distCutoff &&
          e.maxStrokeDist <= batchMaxStroke &&
          e.minCos >= MIN_STROKE_TANGENT_COS
      );
      if (batchKept.length >= 2) selectedInliers = batchKept;
    } else if (medoid.scribbleScore <= SMALL_RECOVERY_MAX_SCRIBBLE && (medoid.maxSharp || 0) <= 1) {
      const smallKept = alignedEntries.filter((e) => {
        if (e.item === medoid) return true;
        if (
          e.dist > BATCH_OUTLIER_DIST_FLOOR ||
          e.maxStrokeDist > BATCH_OUTLIER_MAX_STROKE ||
          e.item.scribbleScore > SMALL_RECOVERY_MAX_SCRIBBLE ||
          (e.item.maxSharp || 0) > 1
        ) return false;
        const denseAgree = e.sim >= SMALL_RECOVERY_SIM && e.minCos >= SMALL_RECOVERY_MIN_COS;
        const structuralAgree =
          e.sim >= MIN_SHAPE_SIM_LIVE &&
          e.measuredTangentCount >= 1 &&
          e.minCos >= SMALL_RECOVERY_HIGH_COS &&
          e.shareDiff <= SMALL_RECOVERY_MAX_SHARE_DIFF;
        return denseAgree || structuralAgree;
      });
      if (smallKept.length >= 2) selectedInliers = smallKept;
    }
  }

  // Detect which strokes actually engaged cyclic phase alignment across the selected inliers
  // (purely data-driven from continuous alignment — zero binary shape classifier)
  const rawWeights = selectedInliers.map((e) => (selectedInliers.length <= 2 ? 1 : huberWeight(e.dist)));
  const totalRawW = rawWeights.reduce((a, b) => a + b, 0) || 1;
  const cyclicOldStroke = Array.from({ length: strokeCount }, (_, s) => {
    let cycW = 0;
    for (let i = 0; i < selectedInliers.length; i++) {
      if (selectedInliers[i].cyclicFlags[s]) cycW += rawWeights[i];
    }
    return cycW >= totalRawW * 0.15;
  });

  // For strokes that aligned cyclically, build a seam-reconciled, uniformly-spaced periodic target
  // so open-end DTW does not drag every inlier into the medoid's accidental start/end gap or overshoot
  const warpTargets = medoid.resampled.map((line, s) => {
    if (!cyclicOldStroke[s]) return line;
    const periodic = resample(reconcilePeriodicSeam(line), POINTS);
    periodic[POINTS - 1] = [periodic[0][0], periodic[0][1]];
    return periodic;
  });

  const inliers = selectedInliers.map((e, i) => ({
    ...e,
    aligned: e.item === medoid ? warpTargets : e.unwarped.map((line, s) => warp(line, warpTargets[s])),
    weight: rawWeights[i],
  }));

  const orderTallies = new Map<string, number>();
  for (const e of inliers) {
    const k = orderKeyFromArray(e.drawnOrderOfCanonical);
    orderTallies.set(k, (orderTallies.get(k) || 0) + 1);
  }
  const canonicalPerm = parseOrderKey([...orderTallies.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  const invPerm = new Array<number>(strokeCount);
  canonicalPerm.forEach((oldIdx, newIdx) => { invPerm[oldIdx] = newIdx; });

  const canonicalInliers: CanonicalInlier[] = inliers.map((e) => ({
    ...e,
    aligned: canonicalPerm.map((oldIdx) => e.aligned[oldIdx]),
    canonicalToDrawn: canonicalPerm.map((oldIdx) => e.canonicalToDrawn[oldIdx]),
    reversedFlags: canonicalPerm.map((oldIdx) => e.reversedFlags[oldIdx]),
    cyclicFlags: canonicalPerm.map((oldIdx) => e.cyclicFlags[oldIdx]),
    drawnOrderOfCanonical: e.drawnOrderOfCanonical.map((oldIdx) => invPerm[oldIdx]),
  }));

  const isCyclicCanonical = new Array<boolean>(strokeCount).fill(false);
  for (let s = 0; s < strokeCount; s++) {
    let fwdW = 0, revW = 0, cycW = 0;
    for (const e of canonicalInliers) {
      if (e.reversedFlags[s]) revW += e.weight; else fwdW += e.weight;
      if (e.cyclicFlags[s]) cycW += e.weight;
    }
    if (revW > fwdW) for (const e of canonicalInliers) e.aligned[s] = [...e.aligned[s]].reverse();
    const totalW = fwdW + revW || 1;
    // Reconcile branch-cut jump before rotating to crowd's circular mean start point so
    // rotating by shift never splices an open endpoint discontinuity into the interior
    if (cycW >= totalW * 0.15) {
      isCyclicCanonical[s] = true;
      for (const e of canonicalInliers) e.aligned[s] = reconcilePeriodicSeam(e.aligned[s]);
      const ringLen = POINTS - 1;
      const refLoop: Point[] = Array.from({ length: ringLen }, (_, p) => {
        let sx = 0, sy = 0;
        for (const e of canonicalInliers) { sx += e.aligned[s][p][0] * e.weight; sy += e.aligned[s][p][1] * e.weight; }
        return [sx / totalW, sy / totalW];
      });
      let sumCos = 0, sumSin = 0;
      for (const e of canonicalInliers) {
        const rawStart = e.item.resampled[e.canonicalToDrawn[s]][0];
        let bestP = 0, bestD2 = Infinity;
        for (let p = 0; p < ringLen; p++) {
          const dx = refLoop[p][0] - rawStart[0], dy = refLoop[p][1] - rawStart[1], d2 = dx * dx + dy * dy;
          if (d2 < bestD2) { bestD2 = d2; bestP = p; }
        }
        const angle = (2 * Math.PI * bestP) / ringLen;
        sumCos += e.weight * Math.cos(angle); sumSin += e.weight * Math.sin(angle);
      }
      if (Math.hypot(sumCos, sumSin) > totalW * 0.1) {
        const shift = Math.round(((Math.atan2(sumSin, sumCos) / (2 * Math.PI) + 1) % 1) * ringLen) % ringLen;
        if (shift > 0) for (const e of canonicalInliers) { const ring = e.aligned[s].slice(0, ringLen), rot = [...ring.slice(shift), ...ring.slice(0, shift)]; e.aligned[s] = [...rot, rot[0]]; }
      }
    }
  }

  const finalSum: Stroke[] = Array.from({ length: strokeCount }, () => Array.from({ length: POINTS }, (): Point => [0, 0]));
  let finalN = 0;
  for (const entry of canonicalInliers) {
    const w = entry.weight;
    for (let s = 0; s < strokeCount; s++) {
      for (let p = 0; p < POINTS; p++) {
        finalSum[s][p][0] += entry.aligned[s][p][0] * w;
        finalSum[s][p][1] += entry.aligned[s][p][1] * w;
      }
    }
    finalN = Math.round((finalN + w) * 10000) / 10000;
  }

  // Reparameterize periodic strokes uniformly by arc length after weighted averaging
  // so no uneven step bunching survives around the rotated branch cut
  if (finalN > 0) {
    for (let s = 0; s < strokeCount; s++) {
      if (!isCyclicCanonical[s]) continue;
      const meanLine: Stroke = finalSum[s].map(([x, y]): Point => [x / finalN, y / finalN]);
      const uniform = resample(meanLine, POINTS);
      uniform[POINTS - 1] = [uniform[0][0], uniform[0][1]];
      for (let p = 0; p < POINTS; p++) {
        finalSum[s][p][0] = uniform[p][0] * finalN;
        finalSum[s][p][1] = uniform[p][1] * finalN;
      }
    }
  }

  let storedN = finalN;
  let storedSum: Stroke[] = finalSum.map((line) => line.map(([x, y]): Point => [tenth(x), tenth(y)]));
  if (storedN > MAX_GROUP_WEIGHT) {
    const scale = MAX_GROUP_WEIGHT / storedN;
    storedSum = storedSum.map((line) => line.map(([x, y]): Point => [tenth(x * scale), tenth(y * scale)]));
    storedN = MAX_GROUP_WEIGHT;
  }

  const group: StrokeGroup = {
    n: storedN,
    count: Math.max(canonicalInliers.length, bucketCoherentSupport(bucket)),
    sum: storedSum,
  };
  return {
    group, rawSum: finalSum, rawN: finalN, isCyclicCanonical,
    canonicalInliers, canonicalPerm, invPerm, meanStrokes: simplifySumToStrokes(storedSum, storedN),
  };
}

function collectAltOrderVariants(
  bucket: EvaluatedBucket,
  built: BuiltCanonicalGroup,
  fallbackNow: string
): Array<[string, OrderVariantRecord]> {
  const inlierItems = new Set(built.canonicalInliers.map((e) => e.item));
  const tallies = new Map<string, OrderVariantRecord>();
  for (const e of bucket.alignedEntries) {
    const validForOrder =
      inlierItems.has(e.item) ||
      (!e.item.isScribble &&
        e.sim >= MIN_SHAPE_SIM_LIVE &&
        e.dist <= OUTLIER_SKIP_FAR &&
        e.maxStrokeDist <= OUTLIER_SKIP_MAX_STROKE_FAR);
    if (!validForOrder) continue;
    const key = orderKeyFromArray(e.drawnOrderOfCanonical.map((oldIdx) => built.invPerm[oldIdx]));
    const ts = e.item.createdAt || fallbackNow;
    const existing = tallies.get(key) || {
      count: 0,
      weight: 0,
      regions: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
      firstSeenAt: ts,
      lastSeenAt: ts,
    };
    existing.count += 1;
    existing.weight = Math.round((existing.weight + 1) * 1000) / 1000;
    const regKey = VALID_ORDER_REGIONS.has(e.item.region) ? e.item.region : 'other';
    existing.regions[regKey] = (existing.regions[regKey] || 0) + 1;
    if (ts < (existing.firstSeenAt || ts)) existing.firstSeenAt = ts;
    if (ts > (existing.lastSeenAt || ts)) existing.lastSeenAt = ts;
    tallies.set(key, existing);
  }
  return Array.from(tallies.entries()).sort((a, b) => (b[1].count - a[1].count) || (b[1].weight - a[1].weight));
}

export function recomputeGlyphFromDrawings(
  meta: { id?: string; glyphId?: string; char?: string } | null | undefined,
  rawDrawings: ReadonlyArray<RawDrawingRecord> | null | undefined,
  opts: { pull?: number; drawingCount?: number; referenceStrokes?: Stroke[]; referenceCount?: number } = {}
): RecomputedGlyphState {
  const glyphId = meta?.id || meta?.glyphId || '', char = meta?.char || '';
  const pull = typeof opts.pull === 'number' ? opts.pull : PULL;
  const rawList = Array.isArray(rawDrawings) ? rawDrawings : [];
  const hasExplicitCount = typeof opts.drawingCount === 'number' && opts.drawingCount >= 0;
  const refStrokes = Array.isArray(opts.referenceStrokes) && opts.referenceStrokes.length > 0 && (Number(opts.referenceCount) || 0) >= 4 ? opts.referenceStrokes : null;
  const refGrid = refStrokes ? buildInkGridUnit(fitBox(refStrokes)) : null;
  const refStrokeCount = refStrokes ? refStrokes.length : 0;

  interface CandidateDrawing {
    idx: number;
    normalized: Stroke[];
    geom: NormalizedGeometrySummary;
    region: string;
    createdAt: string | null;
  }
  const isNewerCandidate = (a: CandidateDrawing, b: CandidateDrawing): boolean => {
    if (a.createdAt && b.createdAt && a.createdAt !== b.createdAt) return a.createdAt > b.createdAt;
    if (a.createdAt && !b.createdAt) return true;
    if (!a.createdAt && b.createdAt) return false;
    return a.idx > b.idx;
  };

  const unowned: CandidateDrawing[] = [];
  const newestByOwner = new Map<string, CandidateDrawing>();
  let duplicatesRemoved = 0, latestIso: string | null = null;
  for (let idx = 0; idx < rawList.length; idx++) {
    const rec = rawList[idx];
    if (!rec) continue;
    let strokes: unknown = rec.strokes;
    const rawPayload = rec.strokesJson ?? rec.strokes_json;
    if (!strokes && rawPayload != null) {
      strokes = decodeStrokesPayload(rawPayload);
    }
    const createdAtRaw = rec.createdAt || rec.created_at || null;
    const createdAt = createdAtRaw ? String(createdAtRaw) : null;
    if (createdAt && (!latestIso || createdAt > latestIso)) latestIso = createdAt;
    const checked = validateAndNormalizeStrokes(strokes);
    if (!checked.ok) continue;
    const { normalized, geom } = checked;
    const ownerId = String(rec.ownerId || rec.owner_id || '').trim();
    const cand: CandidateDrawing = {
      idx,
      normalized,
      geom,
      region: rec.region && VALID_ORDER_REGIONS.has(rec.region) ? rec.region : 'other',
      createdAt,
    };
    if (ownerId && ownerId !== 'migrated') {
      const prev = newestByOwner.get(ownerId);
      if (prev) {
        duplicatesRemoved++;
        if (isNewerCandidate(cand, prev)) newestByOwner.set(ownerId, cand);
      } else {
        newestByOwner.set(ownerId, cand);
      }
    } else {
      unowned.push(cand);
    }
  }

  const surviving = [...unowned, ...newestByOwner.values()];
  const valid: ValidBucketItem[] = surviving.map((c) => {
    const resampled = c.normalized.map((s) => resample(s, POINTS));
    const grid = buildInkGridUnit(resampled, true);
    return {
      idx: c.idx,
      normalized: c.normalized,
      resampled,
      grid,
      strokeCount: resampled.length,
      scribbleScore: c.geom.scribbleScore,
      maxSharp: c.geom.maxSharp,
      refSim: refGrid ? gridDot(grid, refGrid) : null,
      region: c.region,
      createdAt: c.createdAt,
      isScribble: isScribbleGeometry(c.geom, resampled.length),
    };
  });

  const preservedCount = hasExplicitCount ? opts.drawingCount! : valid.length;
  const fallbackNow = latestIso || new Date().toISOString();
  if (valid.length === 0) {
    return {
      glyphId, char, drawingCount: preservedCount, strokeCount: 0, dominantGroupKey: '0', groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: fallbackNow,
      recomputeStats: { totalRaw: rawList.length, validCount: 0, duplicatesRemoved, winningStrokeCount: 0, bucketSize: 0, inlierCount: 0, crossStrokeFusedCount: 0, outliersRemoved: 0, bucketOutliersRemoved: 0, otherStrokeCountDropped: 0, medianDist: 0, mad: 0, meanCoherence: 0, medoidIndex: -1 },
    };
  }

  valid.sort((a, b) => (a.createdAt && b.createdAt && a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? -1 : 1) : a.idx - b.idx));
  let poolValid: ValidBucketItem[] = valid;
  const nonScribble = valid.filter((item) => !item.isScribble);
  if (nonScribble.length > 0) poolValid = nonScribble;
  if (refGrid) { const onChar = poolValid.filter((item) => (item.refSim ?? 0) >= MIN_SHAPE_SIM_BATCH); if (onChar.length > 0) poolValid = onChar; }

  const buckets = new Map<number, ValidBucketItem[]>();
  for (const item of poolValid) { const list = buckets.get(item.strokeCount) || []; list.push(item); buckets.set(item.strokeCount, list); }
  const sortedBuckets = Array.from(buckets.entries()).sort((a, b) => b[1].length - a[1].length || b[0] - a[0]);
  const evaluated: EvaluatedBucket[] = [];
  const evaluatedBySc = new Map<number, EvaluatedBucket>();
  let maxCoherentSupport = 0;
  for (const [strokeCount, items] of sortedBuckets) {
    const minNeeded = maxCoherentSupport <= 4 ? 1 : maxCoherentSupport;
    if (maxCoherentSupport > 1 && items.length < minNeeded) continue;
    const cand = evaluateCandidateBucket(strokeCount, items);
    evaluated.push(cand);
    evaluatedBySc.set(strokeCount, cand);
    const support = bucketCoherentSupport(cand);
    if (support > maxCoherentSupport) maxCoherentSupport = support;
  }

  const winningBucket = selectWinningBucket(evaluated, maxCoherentSupport, refStrokeCount);
  const { m, strokeCount: winningStrokeCount, medoidIdx, alignedEntries, medianDist, mad } = winningBucket;
  const winBuilt = buildCanonicalGroupFromBucket(winningBucket);
  const { canonicalInliers, canonicalPerm, invPerm } = winBuilt;
  let meanStrokes = winBuilt.meanStrokes;
  let winGroup: StrokeGroup = winBuilt.group;

  // Continuous stroke-count-agnostic fusion: let valid cursive-merged & split-stroke drawings
  // (strokeCount !== winningStrokeCount) that agree visually with the canonical glyph pull
  // individual canonical strokes with their true democratic human weights.
  const hasCrossCandidates =
    winningStrokeCount > 0 &&
    winBuilt.rawN > 0 &&
    poolValid.some((item) => item.strokeCount !== winningStrokeCount && !item.isScribble);
  let crossStrokeFusedCount = 0;
  if (hasCrossCandidates) {
    const baseMeanGrid = buildInkGridUnit(fitBox(meanStrokes));
    if (baseMeanGrid) {
    const canonicalFull = meanOfGroup(winGroup);
    const crossTargets = prepareCrossTargets(canonicalFull, winBuilt.isCyclicCanonical);
    const crossSum: Stroke[] = Array.from({ length: winningStrokeCount }, () =>
      Array.from({ length: POINTS }, (): Point => [0, 0])
    );
    const crossWeight = new Float64Array(winningStrokeCount);

    for (const item of poolValid) {
      if (item.strokeCount === winningStrokeCount || item.isScribble) continue;
      if (gridDot(item.grid, baseMeanGrid) < MIN_SHAPE_SIM_BATCH) continue;
      const aligned = alignCrossStrokeDrawingToCanonical(item.normalized, crossTargets);
      if (!aligned.accepted) continue;
      crossStrokeFusedCount++;
      for (let s = 0; s < winningStrokeCount; s++) {
        const match = aligned.matches[s];
        if (!match) continue;
        const w = match.weight;
        crossWeight[s] += w;
        for (let p = 0; p < POINTS; p++) {
          crossSum[s][p][0] += match.aligned[p][0] * w;
          crossSum[s][p][1] += match.aligned[p][1] * w;
        }
      }
    }

    if (crossStrokeFusedCount > 0) {
      let totalCrossW = 0;
      for (let s = 0; s < winningStrokeCount; s++) totalCrossW += crossWeight[s];
      const avgCrossW = totalCrossW / winningStrokeCount;
      const blendedN = Math.round((winBuilt.rawN + avgCrossW) * 10000) / 10000;
      const storedN = blendedN > MAX_GROUP_WEIGHT ? MAX_GROUP_WEIGHT : blendedN;
      const storedSum: Stroke[] = Array.from({ length: winningStrokeCount }, (_, s) => {
        const denom = winBuilt.rawN + crossWeight[s];
        let meanLine: Stroke = Array.from({ length: POINTS }, (_, p): Point => [
          (winBuilt.rawSum[s][p][0] + crossSum[s][p][0]) / denom,
          (winBuilt.rawSum[s][p][1] + crossSum[s][p][1]) / denom,
        ]);
        if (winBuilt.isCyclicCanonical[s]) {
          meanLine = resample(reconcilePeriodicSeamCross(meanLine), POINTS);
          meanLine[POINTS - 1] = [meanLine[0][0], meanLine[0][1]];
        }
        return meanLine.map(([x, y]): Point => [tenth(x * storedN), tenth(y * storedN)]);
      });
      winGroup = { n: storedN, count: winGroup.count, sum: storedSum };
      meanStrokes = simplifySumToStrokes(storedSum, storedN);
    }
    }
  }

  const domKey = String(winningStrokeCount);
  const groups: Record<string, StrokeGroup> = { [domKey]: winGroup };

  // Preserve top coherent alternative stroke-count groups (up to MAX_ALT_STROKE_GROUPS = 4,
  // with count >= 2 or >= 5% of valid drawings) so alternative stroke counts keep crisp crowd means.
  const altCandidates: Array<{ bucket: EvaluatedBucket; built: BuiltCanonicalGroup; support: number }> = [];
  let altEvaluatedCount = 0;
  for (const [strokeCount, items] of sortedBuckets) {
    if (strokeCount === winningStrokeCount) continue;
    if (items.length < 2 && items.length < valid.length * ALT_GROUP_MIN_SHARE) continue;
    if (altEvaluatedCount >= MAX_ALT_STROKE_GROUPS * 2) break;
    altEvaluatedCount++;
    const altBucket = evaluatedBySc.get(strokeCount) ?? evaluateCandidateBucket(strokeCount, items);
    const altBuilt = buildCanonicalGroupFromBucket(altBucket);
    const isCoherentAlt =
      altBucket.m >= 2
        ? altBuilt.canonicalInliers.length >= 2
        : altBucket.m >= valid.length * ALT_GROUP_MIN_SHARE &&
          !altBucket.medoid.isScribble &&
          altBucket.medoid.scribbleScore <= SMALL_RECOVERY_MAX_SCRIBBLE &&
          (altBucket.medoid.maxSharp || 0) <= 1;
    if (!isCoherentAlt) continue;
    altCandidates.push({
      bucket: altBucket,
      built: altBuilt,
      support: Math.max(altBuilt.canonicalInliers.length, bucketCoherentSupport(altBucket)),
    });
  }
  altCandidates.sort((a, b) => b.support - a.support || b.bucket.m - a.bucket.m || b.bucket.strokeCount - a.bucket.strokeCount);

  const preservedAlts = altCandidates.slice(0, MAX_ALT_STROKE_GROUPS);
  const altSideOrders: Array<[string, OrderVariantRecord]> = [];
  const winGroupCount = winGroup.count ?? canonicalInliers.length;
  for (const alt of preservedAlts) {
    const altKey = String(alt.bucket.strokeCount);
    const altGroup: StrokeGroup = { ...alt.built.group };
    if (dominantGroupKey({ ...groups, [altKey]: altGroup }) !== domKey) {
      if (winGroupCount <= 1) continue;
      altGroup.count = Math.max(1, winGroupCount - 1);
      if (dominantGroupKey({ ...groups, [altKey]: altGroup }) !== domKey) continue;
    }
    groups[altKey] = altGroup;
    const altOrders = collectAltOrderVariants(alt.bucket, alt.built, fallbackNow);
    if (altOrders.length > 0) altSideOrders.push(...altOrders.slice(0, 5));
  }

  const meanGrid = buildInkGridUnit(fitBox(meanStrokes));
  const meanCoherence = canonicalInliers.reduce((acc, e) => acc + gridDot(e.item.grid, meanGrid), 0) / canonicalInliers.length;

  // Separate mean-outline purity (strict canonicalInliers above) from stroke-order tallying:
  // replay ALL non-scribble drawings matching winningStrokeCount that pass basic shape similarity
  // and non-extreme stroke alignment so valid human hands aren't dropped from order tallies.
  const inlierByItem = new Map(canonicalInliers.map((e) => [e.item, e]));
  const orderEntries = alignedEntries
    .filter(
      (e) =>
        inlierByItem.has(e.item) ||
        (!e.item.isScribble &&
          e.sim >= MIN_SHAPE_SIM_LIVE &&
          e.dist <= OUTLIER_SKIP_FAR &&
          e.maxStrokeDist <= OUTLIER_SKIP_MAX_STROKE_FAR)
    )
    .map((e) => ({
      inlier: inlierByItem.get(e.item) ?? null,
      item: e.item,
      drawnOrderOfCanonical: e.drawnOrderOfCanonical.map((oldIdx) => invPerm[oldIdx]),
    }));

  let orderVariants: Record<string, OrderVariantRecord> = {};
  const orderTimeline: OrderTimelineRecord[] = [];
  let lastOrderSummary = { prunedVariants: {} as Record<string, OrderVariantRecord>, consensusOrder: canonicalPerm.map((_, i) => i), dominantShare: 100 };

  const timelineMax = hasExplicitCount ? preservedCount : valid.length;
  for (let i = 0; i < orderEntries.length; i++) {
    const entry = orderEntries[i];
    const isLast = i === orderEntries.length - 1;
    const stepCount = isLast ? timelineMax : Math.max(i + 1, Math.round(((i + 1) / orderEntries.length) * timelineMax));
    lastOrderSummary = advanceOrderState(orderVariants, orderTimeline, {
      domStrokeCount: winningStrokeCount,
      orderKey: orderKeyFromArray(entry.drawnOrderOfCanonical),
      contributed: Boolean(entry.inlier),
      recordOrder: true,
      region: entry.item.region,
      nowIso: entry.item.createdAt || fallbackNow,
      pull,
      drawingCount: stepCount,
      forceSnapshot: isLast,
    });
    orderVariants = lastOrderSummary.prunedVariants;
  }

  for (const [altOrderKey, altOrderRec] of altSideOrders.slice(0, 24)) {
    if (!orderVariants[altOrderKey]) orderVariants[altOrderKey] = altOrderRec;
  }

  return {
    glyphId, char, drawingCount: preservedCount, strokeCount: winningStrokeCount, dominantGroupKey: domKey,
    groups, meanStrokes, consensusOrder: lastOrderSummary.consensusOrder, dominantShare: lastOrderSummary.dominantShare,
    orderVariants, orderTimeline, algoVersion: ALGO_VERSION, updatedAt: fallbackNow,
    recomputeStats: {
      totalRaw: rawList.length, validCount: valid.length, duplicatesRemoved, winningStrokeCount, bucketSize: m,
      inlierCount: canonicalInliers.length, crossStrokeFusedCount, orderTalliedCount: orderEntries.length,
      outliersRemoved: valid.length - canonicalInliers.length - crossStrokeFusedCount,
      bucketOutliersRemoved: m - canonicalInliers.length,
      otherStrokeCountDropped: valid.length - m - crossStrokeFusedCount,
      medianDist: Math.round(medianDist * 10) / 10, mad: Math.round(mad * 10) / 10,
      meanCoherence: Math.round(meanCoherence * 1000) / 1000, medoidIndex: medoidIdx,
    },
  };
}
