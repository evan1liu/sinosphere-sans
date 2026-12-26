import type { BinaryOrTextPayload } from '$lib/domain/strokeCodec';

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
  withSession?(constraintOrBookmark?: string): D1Database;
}

/**
 * Routes read-only queries through Cloudflare D1 Read Replication (`first-unconstrained`)
 * when available, falling back transparently to the primary binding.
 */
export function readDb(db: D1Database): D1Database {
  return typeof db.withSession === 'function' ? db.withSession('first-unconstrained') : db;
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

export interface ScheduledController {
  cron?: string;
  scheduledTime?: number;
  noRetry?(): void;
}

export interface R2HTTPMetadata {
  contentType?: string;
  contentLanguage?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  cacheControl?: string;
  cacheExpiry?: Date;
}

export type R2Range =
  | { offset: number; length?: number }
  | { offset?: number; length: number }
  | { suffix: number };

export interface R2GetOptions {
  range?: R2Range | Headers;
  onlyIf?: Headers | { etagMatches?: string; etagDoesNotMatch?: string };
}

export interface R2PutOptions {
  httpMetadata?: R2HTTPMetadata | Headers;
  customMetadata?: Record<string, string>;
}

export interface R2MultipartOptions {
  httpMetadata?: R2HTTPMetadata | Headers;
  customMetadata?: Record<string, string>;
}

export interface R2UploadedPart {
  partNumber: number;
  etag: string;
}

export interface R2Object {
  key: string;
  version?: string;
  size: number;
  etag: string;
  httpEtag: string;
  uploaded?: Date;
  httpMetadata?: R2HTTPMetadata;
  customMetadata?: Record<string, string>;
  range?: R2Range;
  writeHttpMetadata?(headers: Headers): void;
}

export interface R2ObjectBody extends R2Object {
  body: ReadableStream<Uint8Array>;
  bodyUsed?: boolean;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
}

export interface R2MultipartUpload {
  key: string;
  uploadId: string;
  uploadPart(partNumber: number, value: Uint8Array | ArrayBuffer | ArrayBufferView | ReadableStream | string): Promise<R2UploadedPart>;
  complete(uploadedParts: R2UploadedPart[]): Promise<R2Object>;
  abort(): Promise<void>;
}

export interface R2Bucket {
  head(key: string): Promise<R2Object | null>;
  get(key: string, options?: R2GetOptions): Promise<R2ObjectBody | null>;
  put(key: string, value: Uint8Array | ArrayBuffer | ArrayBufferView | ReadableStream | string | null, options?: R2PutOptions): Promise<R2Object | null>;
  delete?(keys: string | string[]): Promise<void>;
  createMultipartUpload(key: string, options?: R2MultipartOptions): Promise<R2MultipartUpload>;
}

export interface WorkerEnv {
  DB?: D1Database;
  PHRASE_DB?: D1Database;
  AE?: AnalyticsEngineDataset;
  FONT_BUCKET?: R2Bucket;
  ADMIN_IMPORT_TOKEN?: string;
  UPSTREAM_API?: string;
  CANONICAL_ORIGIN?: string;
  D1_BINARY_WRITES?: string;
}

export const isBinaryWriteEnabled = (env?: Pick<WorkerEnv, 'D1_BINARY_WRITES'> | null): boolean =>
  env?.D1_BINARY_WRITES === '1';

const dbBinaryWriteFlags = new WeakMap<D1Database, boolean>();
export const setDbBinaryWrites = (db: D1Database | null | undefined, enabled: boolean): void => {
  if (db) dbBinaryWriteFlags.set(db, enabled);
};
export const getDbBinaryWrites = (db: D1Database | null | undefined): boolean =>
  Boolean(db && dbBinaryWriteFlags.get(db));

export interface D1GlyphRow {
  glyph_id: string;
  char: string;
  drawing_count: number;
  stroke_count: number;
  dominant_group_key?: string | null;
  mean_strokes_json?: string | null;
  groups_json?: BinaryOrTextPayload;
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
  strokes_json?: BinaryOrTextPayload;
  stroke_count?: number | null;
  matched_order?: string | null;
  created_at?: string | null;
  meta_blob?: BinaryOrTextPayload;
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
