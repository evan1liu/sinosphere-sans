import type { OrderVariantEntry, Point, Stroke, TimelinePoint } from '$lib/types';

export const ALGO_VERSION = 10;
export const PULL = 0.2;
export const BAND = 10;
export const REV_OPEN_MULT = 1.15;
export const REV_OPEN_BIAS = 10;
export const CYCLIC_SEAM_SCALE = 3000;
export const MIN_STROKE_TANGENT_COS = 0.25;
export const HIGH_AGREE_SIM = 0.75;
export const HIGH_AGREE_MIN_COS = 0.5;
export const HIGH_TANGENT_COS = 0.82;
export const HIGH_TANGENT_FAR_DIST = 108;
export const HIGH_TANGENT_MAX_STROKE = 140;
export const HIGH_TANGENT_MAX_SHARE_DIFF = 0.16;
export const SMALL_RECOVERY_SIM = 0.72;
export const SMALL_RECOVERY_MIN_COS = 0.45;
export const SMALL_RECOVERY_HIGH_COS = 0.78;
export const SMALL_RECOVERY_MAX_SHARE_DIFF = 0.20;
export const SMALL_RECOVERY_MAX_SCRIBBLE = 420;
export const SPLIT_SHARE = 0.34;
export const MAX_FORMS = 4;
export const FAR_DIST = 95;
export const MAX_STROKE_FAR = 160;
export const OUTLIER_SKIP_FAR = 165;
export const OUTLIER_SKIP_MAX_STROKE_FAR = 265;
export const HUBER_DELTA = 72;
export const HUBER_MIN_WEIGHT = 0.25;
export const MAX_GROUP_WEIGHT = 60;
export const MIN_SHAPE_SIM_LIVE = 0.42;
export const MIN_SHAPE_SIM_BATCH = 0.48;
export const BATCH_OUTLIER_DIST_FLOOR = 125;
export const BATCH_OUTLIER_MAX_STROKE = 175;
export const MERGE_DIST = 65;
export const MERGE_MAX_STROKE = 135;
export const MAX_TIMELINE_POINTS = 36;
export const MAX_ORDER_VARIANTS = 24;
export const OVERFLOW_ORDER_KEY = '__other';
export const VALID_ORDER_REGIONS = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
export const SCRIBBLE_TIE_GAP = 40;
export const MEDOID_FULL_MAX = 25;
export const MEDOID_CAND_CAP = 6;
export const MEDOID_PEER_CAP = 10;
export const MEDOID_SIM_PEER_CAP = 25;
export const MEDOID_SCRIBBLE_WEIGHT = 0.05;
export const MEDOID_REF_SIM_WEIGHT = 28;
export const TIGHT_DIST_TIE_GAP = 6;
export const CONSISTENT_CURSIVE_MIN_TIGHT = 3;
export const CONSISTENT_CURSIVE_DIST_RATIO = 0.72;
export const CONSISTENT_CURSIVE_MAX_SHARP = 4;
export const MAX_SUB_CLUSTERS = 3;
export const MAX_ALT_STROKE_GROUPS = 4;
export const ALT_GROUP_MIN_SHARE = 0.05;
export const CROSS_QUERY_PTS = 16;
export const CROSS_CAND_MIN_PTS = 16;
export const CROSS_CAND_MAX_PTS = 96;
export const CROSS_SINGLE_STROKE_MAX_PTS = 128;
export const CROSS_TAN_WEIGHT = 45;
export const CROSS_UP_PENALTY = 1.15;
export const CROSS_LEFT_WEIGHT = 0.65;
export const CROSS_REV_OPEN_BIAS = 4;
export const CROSS_JOIN_MAX_GAP = 180;
export const CROSS_JOIN_MAX_GAP_SUM = 240;
export const CROSS_MIN_LEN_RATIO = 0.45;
export const CROSS_MAX_LEN_RATIO = 2.2;
export const CROSS_MIN_INK_RATIO = 0.45;
export const CROSS_MAX_INK_RATIO = 2.15;
export const CROSS_MAX_POINT_MULT = 2.15;
export const CROSS_MAX_POINT_FLOOR = 165;
export const CROSS_MIN_TANGENT_COS = 0.30;
export const CROSS_OVERLAP_MAX = 0.35;
export const CROSS_MIN_COVERAGE = 0.55;
export const CROSS_SPLIT_MAX_CANDS = 6;
export const CROSS_MAX_PAIR_EVALS = 6;
export const CROSS_MAX_TRIPLE_EVALS = 4;

export const densityScale = (strokeCount: number): number => Math.max(0.78, 1 / (1 + 0.045 * Math.max(0, strokeCount - 6)));
export const maxStrokeScale = (strokeCount: number): number => Math.max(0.84, 1 / (1 + 0.018 * Math.max(0, strokeCount - 6)));
export const farDistFor = (k: number): number => FAR_DIST * densityScale(k);
export const maxStrokeFarFor = (k: number): number => MAX_STROKE_FAR * maxStrokeScale(k);
export const mergeDistFor = (k: number): number => MERGE_DIST * densityScale(k);
export const mergeMaxStrokeFor = (k: number): number => MERGE_MAX_STROKE * maxStrokeScale(k);
export const batchMaxStrokeFor = (k: number): number => BATCH_OUTLIER_MAX_STROKE * maxStrokeScale(k);
export const batchDistFloorFor = (k: number): number => BATCH_OUTLIER_DIST_FLOOR * densityScale(k);
export const tenth = (n: number): number => Math.round(n * 10) / 10;
export const linesOf = (key: string): number => Number.parseInt(key, 10);

export function isTightStrokeMatch(
  dist: number,
  maxStrokeDist: number,
  minCos: number,
  sim: number,
  farGate: number,
  maxStrokeGate: number,
  measuredTangentCount = 0,
  shareDiff = 1
): boolean {
  if (sim < MIN_SHAPE_SIM_BATCH || minCos < MIN_STROKE_TANGENT_COS) return false;
  if (dist <= farGate && maxStrokeDist <= maxStrokeGate) return true;
  if (sim >= HIGH_AGREE_SIM && minCos >= HIGH_AGREE_MIN_COS && dist <= FAR_DIST && maxStrokeDist <= MAX_STROKE_FAR) return true;
  return (
    measuredTangentCount >= 1 &&
    minCos >= HIGH_TANGENT_COS &&
    shareDiff <= HIGH_TANGENT_MAX_SHARE_DIFF &&
    dist <= HIGH_TANGENT_FAR_DIST &&
    maxStrokeDist <= HIGH_TANGENT_MAX_STROKE
  );
}

export function huberWeight(dist: number): number {
  return dist <= HUBER_DELTA ? 1 : Math.max(HUBER_MIN_WEIGHT, Math.pow(HUBER_DELTA / dist, 2));
}

export function median(values: ReadonlyArray<number>): number {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export interface StrokeGroup {
  n: number;
  count?: number;
  sum: Stroke[];
}

export interface OrderVariantRecord extends OrderVariantEntry {
  weight: number;
  regions: Record<string, number>;
  firstSeenAt?: string;
  lastSeenAt?: string;
  key?: string;
  strokeCount?: number;
}

export interface OrderTimelineRecord extends TimelinePoint {
  at?: string;
  topOrders?: Array<{ key: string; count: number; share: number }>;
  strokes?: Stroke[];
}

export interface GlyphState {
  glyphId: string;
  char: string;
  drawingCount: number;
  strokeCount: number;
  dominantGroupKey: string | null;
  groups: Record<string, StrokeGroup>;
  meanStrokes: Stroke[];
  consensusOrder: number[];
  dominantShare: number;
  orderVariants: Record<string, OrderVariantRecord>;
  orderTimeline: OrderTimelineRecord[];
  algoVersion: number;
  updatedAt: string | null;
}

export interface RecomputeStats {
  totalRaw: number;
  validCount: number;
  duplicatesRemoved: number;
  winningStrokeCount: number;
  bucketSize: number;
  inlierCount: number;
  crossStrokeFusedCount?: number;
  orderTalliedCount?: number;
  outliersRemoved: number;
  bucketOutliersRemoved: number;
  otherStrokeCountDropped: number;
  medianDist: number;
  mad: number;
  meanCoherence: number;
  medoidIndex: number;
}

export interface RecomputedGlyphState extends GlyphState {
  recomputeStats: RecomputeStats;
}

export interface RawDrawingRecord {
  strokes?: Stroke[];
  strokesJson?: unknown;
  strokes_json?: unknown;
  region?: string;
  ownerId?: string;
  owner_id?: string;
  sessionId?: string | null;
  session_id?: string | null;
  createdAt?: string | null;
  created_at?: string | null;
}

export interface LineUpResult {
  aligned: Stroke[];
  unwarped: Stroke[];
  drawnOrderOfCanonical: number[];
  canonicalToDrawn: number[];
  reversedFlags: boolean[];
  cyclicFlags: boolean[];
  costDist: number;
  maxStrokeCost: number;
}

export type { Point, Stroke };
