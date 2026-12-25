import type { Point, Stroke } from '$lib/types';
import {
  POINTS, inkShareDiff, resample, shapeSimilarity, strokeTangentStats, validateAndNormalizeStrokes,
} from './strokeGeometry';
import { lineUpWithOrder } from './averagingAlign';
import {
  addToGroup, advanceOrderState, dominantGroupKey, extractMeanStrokes, groupSupport,
  meanOfGroup, mergeNearGroups, orderKeyFromArray,
} from './averagingGroups';
import {
  ALGO_VERSION, FAR_DIST, HIGH_AGREE_MIN_COS, HIGH_AGREE_SIM, HIGH_TANGENT_COS,
  HIGH_TANGENT_FAR_DIST, HIGH_TANGENT_MAX_SHARE_DIFF, HIGH_TANGENT_MAX_STROKE,
  MAX_FORMS, MAX_STROKE_FAR, MIN_SHAPE_SIM_BATCH, MIN_SHAPE_SIM_LIVE,
  MIN_STROKE_TANGENT_COS, PULL, REJECT_FAR, REJECT_MAX_STROKE_FAR,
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

  if (prevDomGroup && domCount >= 4 && shapeSimilarity(normalized, domMeanStrokes) < MIN_SHAPE_SIM_LIVE) {
    return {
      accepted: false,
      reason: 'That looked very different from the crowd’s strokes for this character. Try following the guide lightly!',
      state,
    };
  }

  const strokeCount = resampled.length;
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

  if (best && !best.alike) {
    const established = Math.max(groupSupport(best.group), maxSameCountSupport) >= 3;
    if ((established || sameCountKeys.length >= MAX_FORMS) && (best.far > REJECT_FAR || best.maxStrokeFar > REJECT_MAX_STROKE_FAR)) {
      return {
        accepted: false,
        reason: 'That looked very far from the crowd’s strokes for this character. Try following the guide lightly!',
        state,
      };
    }
  }

  let matchedGroupKey: string | null = null;
  let recordedOrder: number[];
  let avgDistance = 0;

  if (best && best.alike) {
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
    addToGroup(best.group, best.match.aligned, huberWeight(best.far), 1);
    matchedGroupKey = mergeNearGroups(groups, best.key);
  } else if (best && sameCountKeys.length >= MAX_FORMS) {
    recordedOrder = best.match.drawnOrderOfCanonical;
    avgDistance = Math.round(best.far);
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

  const { key: newDomKey, strokes: meanStrokes } = extractMeanStrokes(groups);
  const newDrawingCount = (state.drawingCount || 0) + 1;
  const domStrokeCount = meanStrokes.length;
  const orderKey = orderKeyFromArray(recordedOrder);
  const contributed = Boolean(matchedGroupKey && matchedGroupKey === newDomKey && recordedOrder.length === domStrokeCount);
  const recordOrder = Boolean(matchedGroupKey && recordedOrder.length === linesOf(matchedGroupKey));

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
      matchedConsensus: orderKey === dominantKey,
      orderSwitched,
      dominantShare,
      avgDistance,
      beforeStrokes: prevStrokes,
      afterStrokes: meanStrokes,
      drawnNormalized: normalized,
      groupSwitched: Boolean(prevDomKey && prevDomKey !== newDomKey),
    },
  };
}
