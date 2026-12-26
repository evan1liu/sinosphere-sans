import type { Point, Stroke } from '$lib/types';
import {
  POINTS, inkShareDiff, isScribbleGeometry, resample, shapeSimilarity, strokeTangentStats, validateAndNormalizeStrokes,
} from './strokeGeometry';
import { lineUpWithOrder } from './averagingAlign';
import { alignCrossStrokeDrawingToCanonical, prepareCrossTargets } from './averagingCursive';
import {
  addPartialToGroup, addToGroup, advanceOrderState, dominantGroupKey, extractMeanStrokes,
  groupSupport, meanOfGroup, mergeNearGroups, orderKeyFromArray, simplifySumToStrokes,
} from './averagingGroups';
import {
  ALGO_VERSION, FAR_DIST, HIGH_AGREE_MIN_COS, HIGH_AGREE_SIM, HIGH_TANGENT_COS,
  HIGH_TANGENT_FAR_DIST, HIGH_TANGENT_MAX_SHARE_DIFF, HIGH_TANGENT_MAX_STROKE,
  MAX_FORMS, MAX_STROKE_FAR, MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE,
  MIN_STROKE_TANGENT_COS, OUTLIER_SKIP_FAR, OUTLIER_SKIP_MAX_STROKE_FAR, PULL,
  SPLIT_SHARE, farDistFor, huberWeight, linesOf, maxStrokeFarFor, tenth,
  type GlyphState, type LineUpResult, type StrokeGroup,
} from './averagingTypes';

export interface ApplyDrawingSummary {
  matchedOrder: string;
  consensusOrder: string;
  matchedConsensus: boolean;
  orderSwitched: boolean;
  dominantShare: number;
  avgDistance: number;
  beforeStrokes: Stroke[];
  afterStrokes: Stroke[];
  drawnNormalized: Stroke[];
  groupSwitched: boolean;
  outlierSkippedFromMean: boolean;
}

export type ApplyDrawingResult =
  | { accepted: true; state: GlyphState; summary: ApplyDrawingSummary }
  | { accepted: false; reason: string; state: GlyphState };

export function applyDrawingToGlyph(
  state: GlyphState,
  rawStrokes: unknown,
  { region = 'other', nowIso = new Date().toISOString(), pull = PULL }: { region?: string; nowIso?: string; pull?: number } = {}
): ApplyDrawingResult {
  const check = validateAndNormalizeStrokes(rawStrokes);
  if (!check.ok) return { accepted: false, reason: check.reason, state };

  const normalized = check.normalized;
  const resampled = normalized.map((s) => resample(s, POINTS));
  const groups = structuredClone(state.groups || {});
  const orderVariants = structuredClone(state.orderVariants || {});
  const orderTimeline = Array.isArray(state.orderTimeline) ? structuredClone(state.orderTimeline) : [];

  const prevDomKey = dominantGroupKey(groups);
  const prevDomGroup = prevDomKey ? groups[prevDomKey] : null;
  const domCount = groupSupport(prevDomGroup);
  const prevStrokes = state.meanStrokes || [];
  const domMeanStrokes = prevDomGroup ? meanOfGroup(prevDomGroup) : prevStrokes;

  const strokeCount = resampled.length;
  const scribbleAgainstExisting = Boolean(prevDomGroup && isScribbleGeometry(check.geom, strokeCount));
  const lowShapeSim = Boolean(
    prevDomGroup && domCount >= 4 && shapeSimilarity(normalized, domMeanStrokes) < MIN_SHAPE_SIM_LIVE
  );
  const farGate = farDistFor(strokeCount);
  const maxStrokeGate = maxStrokeFarFor(strokeCount);
  const sameCountKeys = Object.keys(groups).filter((k) => linesOf(k) === strokeCount);
  let best: { key: string; group: StrokeGroup; match: LineUpResult; far: number; maxStrokeFar: number; alike: boolean } | null = null;
  let maxSameCountSupport = 0;

  for (const key of sameCountKeys) {
    const group = groups[key];
    maxSameCountSupport = Math.max(maxSameCountSupport, groupSupport(group));
    const mean = meanOfGroup(group);
    const match = lineUpWithOrder(resampled, mean, false);
    const far = match.costDist;
    const maxStrokeFar = match.maxStrokeCost;
    const { minCos, measuredCount } = strokeTangentStats(match.unwarped, mean);
    const shareDiff = inkShareDiff(match.unwarped, mean);
    const withinStandard = far <= farGate && maxStrokeFar <= maxStrokeGate && minCos >= MIN_STROKE_TANGENT_COS;
    let cachedSim: number | null = null;
    const getSim = () => (cachedSim === null ? (cachedSim = shapeSimilarity(normalized, mean)) : cachedSim);
    const withinHighAgree =
      !withinStandard &&
      far <= FAR_DIST &&
      maxStrokeFar <= MAX_STROKE_FAR &&
      minCos >= HIGH_AGREE_MIN_COS &&
      getSim() >= HIGH_AGREE_SIM;
    const withinHighTangent =
      !withinStandard &&
      !withinHighAgree &&
      measuredCount >= 1 &&
      minCos >= HIGH_TANGENT_COS &&
      shareDiff <= HIGH_TANGENT_MAX_SHARE_DIFF &&
      far <= HIGH_TANGENT_FAR_DIST &&
      maxStrokeFar <= HIGH_TANGENT_MAX_STROKE &&
      getSim() >= MIN_SHAPE_SIM_BATCH;
    const alike = shareDiff <= SPLIT_SHARE && (withinStandard || withinHighAgree || withinHighTangent);
    if (!best || (alike && !best.alike) || (alike === best.alike && far < best.far)) {
      best = { key, group, match, far, maxStrokeFar, alike };
    }
  }

  // Outlier protection is post-processing / mean-protection ONLY — never block a human submission!
  const isSameCountExtremeOutlier = Boolean(
    best &&
      !best.alike &&
      (Math.max(groupSupport(best.group), maxSameCountSupport) >= 3 || sameCountKeys.length >= MAX_FORMS) &&
      (best.far > OUTLIER_SKIP_FAR || best.maxStrokeFar > OUTLIER_SKIP_MAX_STROKE_FAR)
  );
  const isFormCapOverflow = Boolean(best && !best.alike && sameCountKeys.length >= MAX_FORMS);
  const outlierSkippedFromMean = scribbleAgainstExisting || lowShapeSim || isSameCountExtremeOutlier || isFormCapOverflow;

  let matchedGroupKey: string | null = null;
  let recordedOrder: number[];
  let avgDistance = 0;

  if (outlierSkippedFromMean) {
    recordedOrder = best ? best.match.drawnOrderOfCanonical : resampled.map((_, idx) => idx);
    avgDistance = best ? Math.round(best.far) : 0;
  } else if (best && best.alike) {
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
    addToGroup(best.group, best.match.aligned, huberWeight(best.far), 1);
    matchedGroupKey = mergeNearGroups(groups, best.key);
  } else {
    let key = String(resampled.length);
    for (let i = 1; key in groups; i++) key = `${resampled.length}.${i}`;
    matchedGroupKey = key;
    recordedOrder = resampled.map((_, idx) => idx);
    avgDistance = best ? Math.round(best.far) : 0;
    groups[key] = {
      n: 1,
      count: 1,
      sum: resampled.map((line) => line.map(([x, y]): Point => [tenth(x), tenth(y)])),
    };
  }

  const extracted = extractMeanStrokes(groups);
  const newDomKey = extracted.key;
  let meanStrokes = extracted.strokes;
  const newDrawingCount = (state.drawingCount || 0) + 1;
  const domStrokeCount = meanStrokes.length;
  const isScribble = isScribbleGeometry(check.geom, strokeCount);

  // Live cursive-inclusive cross-stroke pull: if this non-scribble drawing has a different
  // stroke count from the dominant group yet visually matches the character, align its
  // strokes/sub-curves onto the dominant canonical strokes and gently pull them without
  // altering dominant group.count or its own stroke-count group/order.
  if (!outlierSkippedFromMean && !isScribble && newDomKey && groups[newDomKey] && strokeCount !== domStrokeCount && domStrokeCount > 0) {
    const domMean = meanOfGroup(groups[newDomKey]);
    if (shapeSimilarity(normalized, domMean) >= MIN_SHAPE_SIM_BATCH) {
      const cross = alignCrossStrokeDrawingToCanonical(normalized, prepareCrossTargets(domMean));
      if (cross.accepted) {
        addPartialToGroup(groups[newDomKey], cross.matches);
        meanStrokes = simplifySumToStrokes(groups[newDomKey].sum, groups[newDomKey].n);
      }
    }
  }

  const contributed = Boolean(matchedGroupKey && matchedGroupKey === newDomKey && strokeCount === domStrokeCount);

  // Separate mean-outline purity (strict groups/meanStrokes above) from stroke-order tallying:
  // tally ALL non-scribble drawings matching domStrokeCount that pass basic shape similarity & non-extreme alignment
  // against the dominant mean so valid human hands (e.g. 13-stroke 愛, 2-stroke ㅂ) aren't dropped from order tallies.
  let recordOrder = false;
  if (strokeCount === domStrokeCount && newDomKey && groups[newDomKey]) {
    if (contributed && (!best || best.key === newDomKey)) {
      recordOrder = recordedOrder.length === domStrokeCount;
    } else {
      const domMean = meanOfGroup(groups[newDomKey]);
      const domMatch = best && best.key === newDomKey ? best.match : lineUpWithOrder(resampled, domMean, false, true);
      if (contributed) {
        recordedOrder = domMatch.drawnOrderOfCanonical;
        recordOrder = recordedOrder.length === domStrokeCount;
      } else if (
        !isScribble &&
        shapeSimilarity(normalized, domMean) >= MIN_SHAPE_SIM_LIVE &&
        domMatch.costDist <= OUTLIER_SKIP_FAR &&
        domMatch.maxStrokeCost <= OUTLIER_SKIP_MAX_STROKE_FAR
      ) {
        recordedOrder = domMatch.drawnOrderOfCanonical;
        recordOrder = recordedOrder.length === domStrokeCount;
      }
    }
  } else if (
    matchedGroupKey &&
    linesOf(matchedGroupKey) !== domStrokeCount &&
    recordedOrder.length === linesOf(matchedGroupKey)
  ) {
    recordOrder = true;
  }

  const orderKey = orderKeyFromArray(recordedOrder);

  const { prunedVariants, consensusOrder, dominantKey, dominantShare, orderSwitched } = advanceOrderState(
    orderVariants,
    orderTimeline,
    { domStrokeCount, recordedStrokeCount: recordedOrder.length, orderKey, contributed, recordOrder, region, nowIso, pull, drawingCount: newDrawingCount, strokes: meanStrokes }
  );

  const nextState: GlyphState = {
    glyphId: state.glyphId,
    char: state.char,
    drawingCount: newDrawingCount,
    strokeCount: domStrokeCount,
    dominantGroupKey: newDomKey,
    groups,
    meanStrokes,
    consensusOrder,
    dominantShare,
    orderVariants: prunedVariants,
    orderTimeline,
    algoVersion: (state.drawingCount || 0) > 0 ? (Number(state.algoVersion) || 0) : ALGO_VERSION,
    updatedAt: nowIso,
  };

  return {
    accepted: true,
    state: nextState,
    summary: {
      matchedOrder: orderKey,
      consensusOrder: dominantKey,
      matchedConsensus: !outlierSkippedFromMean && contributed && orderKey === dominantKey,
      orderSwitched,
      dominantShare,
      avgDistance,
      beforeStrokes: prevStrokes,
      afterStrokes: meanStrokes,
      drawnNormalized: normalized,
      groupSwitched: Boolean(prevDomKey && prevDomKey !== newDomKey),
      outlierSkippedFromMean,
    },
  };
}
