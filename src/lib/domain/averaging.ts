/**
 * Sinosphere Sans — Point-by-Point Stroke Averaging & Stroke Order Over Time Engine (V7)
 */
export {
  BOX_SIZE, POINTS, analyzeStrokeGeometry, fitBox, isScribbleGeometry, resample, shapeSimilarity,
  simplify, strokeLength, validateStrokes,
} from './strokeGeometry';
export {
  ALGO_VERSION, PULL,
  type GlyphState, type LineUpResult, type OrderTimelineRecord, type OrderVariantRecord,
  type RawDrawingRecord, type RecomputedGlyphState, type RecomputeStats, type StrokeGroup,
} from './averagingTypes';
export { hungarianMatch, lineUpWithOrder, warp } from './averagingAlign';
export {
  dominantGroupKey, extractMeanStrokes, fadeGroups, orderKeyFromArray, parseOrderKey,
} from './averagingGroups';
export { applyDrawingToGlyph, type ApplyDrawingResult, type ApplyDrawingSummary } from './averagingLive';
export { recomputeGlyphFromDrawings } from './averagingBatch';
