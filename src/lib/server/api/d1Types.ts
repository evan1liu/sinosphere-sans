export interface D1ResultMeta {
  changes?: number;
  duration?: number;
  last_row_id?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
  meta?: D1ResultMeta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run(): Promise<D1Result>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface AnalyticsEngineDataPoint {
  blobs?: string[];
  doubles?: number[];
  indexes?: string[];
}

export interface AnalyticsEngineDataset {
  writeDataPoint(event?: AnalyticsEngineDataPoint): void;
}

export interface ExecutionCtx {
  waitUntil(promise: Promise<unknown>): void;
}

export interface WorkerEnv {
  DB?: D1Database;
  AE?: AnalyticsEngineDataset;
  ADMIN_IMPORT_TOKEN?: string;
  UPSTREAM_API?: string;
  CANONICAL_ORIGIN?: string;
}

export interface D1GlyphRow {
  glyph_id: string;
  char: string;
  drawing_count: number;
  stroke_count: number;
  dominant_group_key?: string | null;
  mean_strokes_json?: string | null;
  groups_json?: string | null;
  consensus_order_json?: string | null;
  dominant_share?: number | null;
  order_variants_json?: string | null;
  order_timeline_json?: string | null;
  atlas_json?: string | null;
  version?: number;
  updated_at?: string | null;
}

export interface D1DrawingRow {
  rowid?: number;
  id: string;
  owner_id: string;
  session_id?: string | null;
  contributor_name?: string | null;
  glyph_id: string;
  char: string;
  region?: string | null;
  strokes_json?: string | null;
  matched_order?: string | null;
  created_at?: string | null;
}

export interface D1CreditRow {
  id: string;
  display_name?: string | null;
  is_anonymous?: number;
  region?: string | null;
  drawing_count?: number;
  updated_at?: string | null;
}

export interface D1LetterRow {
  id: string;
  to_name?: string | null;
  from_name?: string | null;
  body?: string | null;
  paper?: string | null;
  ink?: string | null;
  dir?: string | null;
  seal?: string | null;
  views?: number;
  created_at?: string | null;
}
