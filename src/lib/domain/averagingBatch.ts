import type { Point, Stroke } from '$lib/types';
import {
  POINTS, buildInkGridUnit, fitBox, gridDot, isClosed, isScribbleGeometry, normalizedStrokeSignature,
  resample, smoothCloseLoop, validateAndNormalizeStrokes,
} from './strokeGeometry';
import { warp } from './averagingAlign';
import {
  advanceOrderState, extractMeanStrokes, orderKeyFromArray, parseOrderKey, simplifySumToStrokes,
} from './averagingGroups';
import {
  evaluateCandidateBucket, selectWinningBucket, type EvaluatedBucket, type ValidBucketItem,
} from './averagingMedoid';
import {
  ALGO_VERSION, BATCH_OUTLIER_DIST_FLOOR, BATCH_OUTLIER_MAX_STROKE, MAX_GROUP_WEIGHT,
  MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE, MIN_STROKE_TANGENT_COS, OUTLIER_SKIP_FAR,
  OUTLIER_SKIP_MAX_STROKE_FAR, PULL, SMALL_RECOVERY_HIGH_COS, SMALL_RECOVERY_MAX_SCRIBBLE,
  SMALL_RECOVERY_MAX_SHARE_DIFF, SMALL_RECOVERY_MIN_COS, SMALL_RECOVERY_SIM,
  VALID_ORDER_REGIONS, huberWeight, tenth,
  type OrderTimelineRecord, type OrderVariantRecord, type RawDrawingRecord,
  type RecomputedGlyphState, type StrokeGroup,
} from './averagingTypes';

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

  const valid: ValidBucketItem[] = [];
  const seenOwnerStrokes = new Set<string>(), seenOwnerSession = new Set<string>();
  let duplicatesRemoved = 0, latestIso: string | null = null;
  for (let idx = 0; idx < rawList.length; idx++) {
    const rec = rawList[idx];
    if (!rec) continue;
    let strokes: unknown = rec.strokes;
    if (!strokes && typeof (rec.strokesJson ?? rec.strokes_json) === 'string') {
      try { strokes = JSON.parse(rec.strokesJson ?? rec.strokes_json ?? ''); } catch { strokes = null; }
    }
    const createdAt = rec.createdAt || rec.created_at || null;
    if (createdAt && (!latestIso || String(createdAt) > String(latestIso))) latestIso = String(createdAt);
    const checked = validateAndNormalizeStrokes(strokes);
    if (!checked.ok) continue;
    const { normalized, geom } = checked;
    const ownerId = String(rec.ownerId || rec.owner_id || '').trim(), sessionId = String(rec.sessionId || rec.session_id || '').trim();
    if (ownerId) {
      const sigKey = `${ownerId}|${normalizedStrokeSignature(normalized)}`, sessKey = sessionId ? `${ownerId}|${sessionId}` : null;
      if (seenOwnerStrokes.has(sigKey) || (sessKey && seenOwnerSession.has(sessKey))) { duplicatesRemoved++; continue; }
      seenOwnerStrokes.add(sigKey);
      if (sessKey) seenOwnerSession.add(sessKey);
    }
    const resampled = normalized.map((s) => resample(s, POINTS)), grid = buildInkGridUnit(resampled, true);
    valid.push({ idx, normalized, resampled, grid, strokeCount: resampled.length, scribbleScore: geom.scribbleScore, maxSharp: geom.maxSharp, refSim: refGrid ? gridDot(grid, refGrid) : null, region: rec.region && VALID_ORDER_REGIONS.has(rec.region) ? rec.region : 'other', createdAt: createdAt ? String(createdAt) : null, isScribble: isScribbleGeometry(geom, resampled.length) });
  }

  const preservedCount = hasExplicitCount ? opts.drawingCount! : Math.max(0, rawList.length - duplicatesRemoved);
  const fallbackNow = latestIso || new Date().toISOString();
  if (valid.length === 0) {
    return {
      glyphId, char, drawingCount: preservedCount, strokeCount: 0, dominantGroupKey: '0', groups: {}, meanStrokes: [], consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [], algoVersion: ALGO_VERSION, updatedAt: fallbackNow,
      recomputeStats: { totalRaw: rawList.length, validCount: 0, duplicatesRemoved, winningStrokeCount: 0, bucketSize: 0, inlierCount: 0, outliersRemoved: 0, bucketOutliersRemoved: 0, otherStrokeCountDropped: 0, medianDist: 0, mad: 0, meanCoherence: 0, medoidIndex: -1 },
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
  let maxTightSize = 0;
  for (const [strokeCount, items] of sortedBuckets) {
    const minNeeded = maxTightSize <= 4 ? 1 : maxTightSize;
    if (maxTightSize > 1 && items.length < minNeeded) continue;
    const cand = evaluateCandidateBucket(strokeCount, items);
    evaluated.push(cand);
    if (cand.tightSize > maxTightSize) maxTightSize = cand.tightSize;
  }

  const { m, strokeCount: winningStrokeCount, medoidIdx, medoid, alignedEntries, medianDist, mad, distCutoff, batchMaxStroke, tightInliers } = selectWinningBucket(evaluated, maxTightSize, refStrokeCount);

  let selectedInliers = tightInliers;
  if (selectedInliers.length === 1 && m >= 2) {
    if (m >= 4) {
      const batchKept = alignedEntries.filter((e) => e.sim >= MIN_SHAPE_SIM_BATCH && e.dist <= distCutoff && e.maxStrokeDist <= batchMaxStroke && e.minCos >= MIN_STROKE_TANGENT_COS);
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
  const medoidTargets = medoid.resampled.map((line) => (isClosed(line) ? smoothCloseLoop(line) : line));
  const inliers = selectedInliers.map((e) => ({ ...e, aligned: e.item === medoid ? medoidTargets : e.unwarped.map((line, s) => warp(line, medoidTargets[s])) }));

  const orderTallies = new Map<string, number>();
  for (const e of inliers) { const k = orderKeyFromArray(e.drawnOrderOfCanonical); orderTallies.set(k, (orderTallies.get(k) || 0) + 1); }
  const canonicalPerm = parseOrderKey([...orderTallies.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  const invPerm = new Array<number>(winningStrokeCount);
  canonicalPerm.forEach((oldIdx, newIdx) => { invPerm[oldIdx] = newIdx; });

  const canonicalInliers = inliers.map((e) => ({
    ...e,
    aligned: canonicalPerm.map((oldIdx) => e.aligned[oldIdx]),
    canonicalToDrawn: canonicalPerm.map((oldIdx) => e.canonicalToDrawn[oldIdx]),
    reversedFlags: canonicalPerm.map((oldIdx) => e.reversedFlags[oldIdx]),
    drawnOrderOfCanonical: e.drawnOrderOfCanonical.map((oldIdx) => invPerm[oldIdx]),
    // In a 2-hand cluster, both peers are symmetric (d(A,B) === d(B,A)), so avoid biasing 3:1 toward the arbitrary medoid
    weight: inliers.length <= 2 ? 1 : huberWeight(e.dist),
  }));

  for (let s = 0; s < winningStrokeCount; s++) {
    let fwdW = 0, revW = 0;
    for (const e of canonicalInliers) { if (e.reversedFlags[s]) revW += e.weight; else fwdW += e.weight; }
    if (revW > fwdW) for (const e of canonicalInliers) e.aligned[s] = [...e.aligned[s]].reverse();
    if (isClosed(medoid.resampled[canonicalPerm[s]])) {
      for (const e of canonicalInliers) e.aligned[s] = smoothCloseLoop(e.aligned[s]);
      const totalW = fwdW + revW || 1, ringLen = POINTS - 1;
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

  const domKey = String(winningStrokeCount);
  const finalSum: Stroke[] = Array.from({ length: winningStrokeCount }, () => Array.from({ length: POINTS }, (): Point => [0, 0]));
  let finalN = 0;
  for (const entry of canonicalInliers) {
    const w = entry.weight;
    for (let s = 0; s < winningStrokeCount; s++) {
      for (let p = 0; p < POINTS; p++) {
        finalSum[s][p][0] += entry.aligned[s][p][0] * w;
        finalSum[s][p][1] += entry.aligned[s][p][1] * w;
      }
    }
    finalN = Math.round((finalN + w) * 10000) / 10000;
  }

  let storedN = finalN;
  let storedSum: Stroke[] = finalSum.map((line) => line.map(([x, y]): Point => [tenth(x), tenth(y)]));
  if (storedN > MAX_GROUP_WEIGHT) {
    const scale = MAX_GROUP_WEIGHT / storedN;
    storedSum = storedSum.map((line) => line.map(([x, y]): Point => [tenth(x * scale), tenth(y * scale)]));
    storedN = MAX_GROUP_WEIGHT;
  }

  const groups: Record<string, StrokeGroup> = { [domKey]: { n: storedN, count: canonicalInliers.length, sum: storedSum } };
  const { strokes: meanStrokes } = extractMeanStrokes(groups);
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

  const runningSum: Stroke[] = Array.from({ length: winningStrokeCount }, () => Array.from({ length: POINTS }, (): Point => [0, 0]));
  let runningN = 0;
  let orderVariants: Record<string, OrderVariantRecord> = {};
  const orderTimeline: OrderTimelineRecord[] = [];
  let lastOrderSummary = { prunedVariants: {} as Record<string, OrderVariantRecord>, consensusOrder: canonicalPerm.map((_, i) => i), dominantShare: 100 };

  const timelineMax = hasExplicitCount ? preservedCount : valid.length;
  for (let i = 0; i < orderEntries.length; i++) {
    const entry = orderEntries[i];
    if (entry.inlier) {
      const w = entry.inlier.weight;
      for (let s = 0; s < winningStrokeCount; s++) {
        for (let p = 0; p < POINTS; p++) {
          runningSum[s][p][0] += entry.inlier.aligned[s][p][0] * w;
          runningSum[s][p][1] += entry.inlier.aligned[s][p][1] * w;
        }
      }
      runningN = Math.round((runningN + w) * 10000) / 10000;
    }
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
      strokes: () => (runningN > 0 ? simplifySumToStrokes(runningSum, runningN) : meanStrokes),
      forceSnapshot: isLast,
    });
    orderVariants = lastOrderSummary.prunedVariants;
  }

  return {
    glyphId, char, drawingCount: preservedCount, strokeCount: winningStrokeCount, dominantGroupKey: domKey,
    groups, meanStrokes, consensusOrder: lastOrderSummary.consensusOrder, dominantShare: lastOrderSummary.dominantShare,
    orderVariants, orderTimeline, algoVersion: ALGO_VERSION, updatedAt: fallbackNow,
    recomputeStats: {
      totalRaw: rawList.length, validCount: valid.length, duplicatesRemoved, winningStrokeCount, bucketSize: m,
      inlierCount: canonicalInliers.length, orderTalliedCount: orderEntries.length,
      outliersRemoved: valid.length - canonicalInliers.length,
      bucketOutliersRemoved: m - canonicalInliers.length, otherStrokeCountDropped: valid.length - m,
      medianDist: Math.round(medianDist * 10) / 10, mad: Math.round(mad * 10) / 10,
      meanCoherence: Math.round(meanCoherence * 1000) / 1000, medoidIndex: medoidIdx,
    },
  };
}
