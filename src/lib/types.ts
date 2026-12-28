export type LangCode = 'en' | 'zh-CN' | 'ja' | 'ko' | 'zh-TW' | 'zh-HK';
export type RegionId = 'cn' | 'jp' | 'kr' | 'tw' | 'hk' | 'other';
export type GroupId = 'all' | 'cn' | 'jp' | 'kr' | 'tw' | 'hk' | 'historical';

export type Point = [number, number];
export type Stroke = Point[];

export interface GlyphMeta {
  id: string;
  char: string;
  flags: string;
  groups: string[];
  scriptType: string;
  originNote?: string;
  reading?: string;
  meaning?: string;
  cognates?: string[];
  strokeOrderNote?: string;
  priority?: number;
  tier?: number;
  isCrossRegion?: boolean;
  crossGroup?: string;
  expectedStrokeCount?: number;
}

export interface AtlasEntry {
  n: number;
  s?: Stroke[];
  o?: number[];
  sh?: number;
  vc?: number;
  u?: string | null;
}

export interface RegionalReading {
  flags: string;
  reading: string;
}

export interface OrderVariantEntry {
  count: number;
  weight?: number;
  regions?: Record<string, number>;
}

export interface TimelinePoint {
  drawingCount: number;
  dominantOrder: string;
  dominantShare: number;
}

export interface RegionalOrderSummary {
  orderKey: string;
  order: number[];
  count: number;
  share: number;
}

export interface RegionalShowdownEntry {
  region: RegionId;
  drawingCount: number;
  inlierCount?: number;
  outliersRemoved?: number;
  strokeCount: number;
  meanStrokes: Stroke[];
  consensusOrder: number[];
  consensusOrderKey: string;
  dominantShare: number;
  topOrders: RegionalOrderSummary[];
  orderTimeline: TimelinePoint[];
}

export interface RegionalShowdown {
  glyphId: string;
  char: string;
  totalDrawings: number;
  regionCount: number;
  hasRegionalSplit: boolean;
  splitType: 'none' | 'strokes' | 'order' | 'both';
  splitRegions: [RegionId, RegionId] | null;
  regions: RegionalShowdownEntry[];
}

export interface StrokeCountStyleSummary {
  strokeCount: number;
  count: number;
  meanStrokes?: Stroke[];
  consensusOrder?: number[];
}

export interface GlyphDetail {
  glyphId: string;
  char: string;
  drawingCount: number;
  strokeCount: number;
  dominantGroupKey?: string;
  meanStrokes: Stroke[];
  consensusOrder: number[];
  dominantShare: number;
  orderVariants: Record<string, OrderVariantEntry>;
  orderTimeline: TimelinePoint[];
  updatedAt?: string | null;
  regionalShowdown?: RegionalShowdown;
  strokeCountBreakdown?: StrokeCountStyleSummary[];
}

export interface GlyphDrawingItem {
  id: string;
  region: RegionId;
  strokes: Stroke[];
  strokeCount: number;
  matchedOrder: string;
  createdAt: string | null;
}

export interface GlyphDrawingsResponse {
  ok: true;
  glyphId: string;
  region: RegionId | null;
  drawings: GlyphDrawingItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface GlyphStrokeOrderResponse {
  ok: true;
  glyphId: string;
  char: string;
  strokeCount: number;
  totalDrawings: number;
  inlierCount: number;
  meanStrokes: Stroke[];
  consensusOrder: number[];
  dominantShare: number;
  orderVariants: Record<string, OrderVariantEntry>;
  orderTimeline: TimelinePoint[];
}

export interface RecentFeedItem {
  id?: string;
  glyphId: string;
  char: string;
  region: string;
  createdAt?: string | null;
}

export interface SiteStats {
  totalDrawings: number;
  totalContributors: number;
  uniqueDrawn: number;
  coreDrawn?: number;
  extDrawn?: number;
  onlineNow?: number;
  regionContributors?: Record<string, number>;
  regionDrawings?: Record<string, number>;
  updatedAt?: string | null;
}

export interface BootstrapPayload {
  ok: boolean;
  stats: SiteStats;
  counts: Record<string, number>;
  atlas: Record<string, AtlasEntry>;
  recentFeed: RecentFeedItem[];
}

export interface RunItem {
  id?: string;
  glyphId: string;
  char: string;
  strokes?: Stroke[];
  createdAt?: string | null;
}

export interface RunPhraseItem {
  id: string;
  phrase: string;
  flags?: string;
  region: string;
  dir: 'h' | 'v';
  strokes: Stroke[];
  createdAt?: string | null;
}

export interface DrawingRun {
  id: string;
  ownerId?: string;
  sessionId?: string | null;
  contributorName?: string;
  region: string;
  charCount: number;
  startedAt?: string | null;
  endedAt?: string | null;
  items: RunItem[];
  phrases?: RunPhraseItem[];
}

export interface ContributorEntry {
  id: string;
  rank?: number;
  displayName?: string;
  isAnonymous?: boolean;
  region: string;
  drawingCount: number;
  updatedAt?: string | null;
}

export interface RankPayload {
  ok: boolean;
  ranked: boolean;
  rank?: number;
  totalRanked?: number;
  drawingCount?: number;
  drawingsToNextRank?: number;
  contributor?: ContributorEntry;
  resolvedOwnerId?: string;
  resolvedAnonId?: string;
}

export interface LetterData {
  id?: string;
  text: string;
  to: string;
  from: string;
  paper: string;
  ink: string;
  dir: 'h' | 'v';
  seal: string;
  colorByOrder?: boolean;
  views?: number;
  createdAt?: string;
}

export interface OriginChoice {
  id: RegionId;
  backendRegion: RegionId;
  flag: string;
  label: string;
  native: string;
}

export interface ReplayItem {
  glyphId: string;
  meta: GlyphMeta;
  strokes: Stroke[];
  rawStrokes?: Stroke[];
  isCrossRegion?: boolean;
}

export interface ReplayPayload {
  originId: RegionId;
  origin: OriginChoice;
  nickname: string;
  items: ReplayItem[];
  phrases?: RunPhraseItem[];
}

export interface SubmitDrawingParams {
  glyphId: string;
  strokes: Stroke[];
  region: string;
  sessionId?: string;
  meta?: import('$lib/domain/drawingMetaCodec').ClientDrawingMetaPayload;
}

export interface SubmitDrawingResult {
  ok: boolean;
  status?: number;
  retryable?: boolean;
  error?: string;
  reason?: string;
  anonId?: string;
  atlasEntry?: AtlasEntry;
  glyph?: GlyphDetail;
  stats?: Partial<SiteStats>;
}

export interface SeoMeta {
  title: string;
  description: string;
  canonical: string;
  prevUrl?: string;
  nextUrl?: string;
  ogType: string;
  ogImage: string;
  ogImageType: 'image/jpeg' | 'image/png';
  ogImageWidth: number;
  ogImageHeight: number;
  ogImageAlt: string;
  twitterCard: 'summary' | 'summary_large_image';
  jsonLdScript: string;
}
