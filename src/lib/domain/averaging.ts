/**
 * Sinosphere Sans — Point-by-Point Stroke Averaging & Stroke Order Over Time Engine (V9)
 */
export {
  BOX_SIZE, MAX_STROKES, MAX_STROKE_POINTS, MAX_TOTAL_INK, MAX_TOTAL_POINTS, POINTS,
  analyzeStrokeGeometry, fitBox, isScribbleGeometry, resample, shapeSimilarity,
  simplify, strokeLength, validateStrokes,
} from './strokeGeometry';
export {
  ALGO_VERSION, PULL,
  type GlyphState, type LineUpResult, type OrderTimelineRecord, type OrderVariantRecord,
  type RawDrawingRecord, type RecomputedGlyphState, type RecomputeStats, type StrokeGroup,
} from './averagingTypes';
export { hungarianMatch, lineUpWithOrder, warp } from './averagingAlign';
export { alignCrossStrokeDrawingToCanonical, prepareCrossTargets } from './averagingCursive';
export {
  dominantGroupKey, extractMeanStrokes, fadeGroups, orderKeyFromArray, parseOrderKey,
} from './averagingGroups';
export { applyDrawingToGlyph, type ApplyDrawingResult, type ApplyDrawingSummary } from './averagingLive';
export { recomputeGlyphFromDrawings } from './averagingBatch';
