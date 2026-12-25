/**
 * 100% Pure Cloudflare Workers Cron orchestrator: D1 paged batches -> R2 Multipart `.ttf` + `manifest.json`.
 *
 * Reads `mean_strokes_json` (column 6, BEFORE the ~461 MB `groups_json` overflow column)
 * within exact `[min_id, max_id]` bounds per `LENGTH(glyph_id)` so SQLite never traverses
 * `groups_json` overflow pages or scans past the last glyph in a plane (~56x less D1 I/O).
 */
import type { Point, Stroke } from '../types';
import { simplify } from '../domain/averaging';
import { OPTICAL_METRICS_VERSION } from '../domain/fontBuilder';
import type { D1Database, R2Bucket, WorkerEnv } from './api/d1Types';
import { safeJsonParse } from './api/storeCore';
import { MultipartSfntStream, R2_MULTIPART_PART_SIZE, SFNT_HEADER_SIZE } from './r2MultipartStream';
import { StreamingFontPartBuilder, type FontManifestFile } from './streamingFontPart';

export { MultipartSfntStream, R2_MULTIPART_PART_SIZE, SFNT_HEADER_SIZE, StreamingFontPartBuilder };
export type { FontManifestFile };

export const FONT_MANIFEST_KEY = 'manifest.json';
export const FONT_REGULAR_KEY = 'SinosphereSans-Regular.ttf';
export const DEFAULT_MAX_GLYPHS_PER_FONT = 65000;
const D1_PAGE_SIZE = 500;
const MAX_D1_RETRIES = 4;

export interface FontManifest {
  version: string;
  metricsVersion: string;
  glyphCount: number;
  uniqueDrawn: number;
  totalDrawings: number;
  sizeBytes: number;
  buildDurationMs: number;
  updatedAt: string;
  files: FontManifestFile[];
}

export interface FontBuildRunOptions {
  force?: boolean;
  trigger?: string;
  partSize?: number;
  maxGlyphsPerFont?: number;
  batchSize?: number;
  timestampMs?: number;
  familyName?: string;
}

export interface FontBuildRunResult {
  ok: true;
  skipped: boolean;
  reason?: string;
  trigger: string;
  manifest: FontManifest;
}

interface GlyphRangeBucket {
  idLen: number;
  minId: string;
  maxId: string;
  count: number;
  drawings: number;
}

function parseGlyphCodepoint(glyphId: string, char?: string): number {
  if (typeof glyphId === 'string' && /^U\+[0-9A-F]{4,6}$/i.test(glyphId)) {
    const cp = Number.parseInt(glyphId.slice(2), 16);
    if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) && cp !== 0xffff) return cp;
  }
  const cp = typeof char === 'string' && char.length > 0 ? (char.codePointAt(0) ?? -1) : -1;
  return cp >= 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) && cp !== 0xffff ? cp : -1;
}

function simplifyGlyphStrokes(raw: Stroke[] | null): Stroke[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: Stroke[] = [];
  for (let i = 0; i < raw.length; i++) {
    const st = raw[i];
    if (!Array.isArray(st) || st.length === 0) continue;
    const simp = simplify(st, 10).map(([x, y]): Point => [Math.round(x), Math.round(y)]);
    if (simp.length > 0) out.push(simp);
  }
  return out.length > 0 ? out : null;
}

async function runWithD1Retry<T>(fn: () => Promise<T>): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message || err);
      const retryable = /overloaded|7429|timeout|temporarily unavailable/i.test(msg);
      if (!retryable || attempt >= MAX_D1_RETRIES) throw err;
      attempt++;
      await new Promise((r) => setTimeout(r, 800 * Math.pow(2, attempt - 1)));
    }
  }
}

export async function readFontManifest(bucket: R2Bucket): Promise<FontManifest | null> {
  const obj = await bucket.get(FONT_MANIFEST_KEY);
  if (!obj) return null;
  try {
    const parsed = (await obj.json()) as FontManifest | null;
    return parsed && typeof parsed === 'object' && Array.isArray(parsed.files) ? parsed : null;
  } catch {
    return null;
  }
}

async function queryD1FontRanges(db: D1Database): Promise<{
  totalDrawings: number;
  uniqueDrawn: number;
  buckets: GlyphRangeBucket[];
}> {
  const res = await runWithD1Retry(() =>
    db
      .prepare(
        `SELECT LENGTH(glyph_id) AS id_len, MIN(glyph_id) AS min_id, MAX(glyph_id) AS max_id,
                COUNT(*) AS cnt, COALESCE(SUM(drawing_count), 0) AS drawings
         FROM glyphs WHERE drawing_count > 0
         GROUP BY LENGTH(glyph_id) ORDER BY id_len ASC`
      )
      .all<{ id_len: number; min_id: string; max_id: string; cnt: number; drawings: number }>()
  );
  const buckets: GlyphRangeBucket[] = [];
  let totalDrawings = 0;
  let uniqueDrawn = 0;
  for (const r of res.results || []) {
    const idLen = Number(r.id_len) || 0;
    const cnt = Number(r.cnt) || 0;
    const drawings = Number(r.drawings) || 0;
    uniqueDrawn += cnt;
    totalDrawings += drawings;
    if (idLen >= 6 && idLen <= 8 && r.min_id && r.max_id && cnt > 0) {
      buckets.push({ idLen, minId: r.min_id, maxId: r.max_id, count: cnt, drawings });
    }
  }
  return { totalDrawings, uniqueDrawn, buckets };
}

function partNaming(baseFamily: string, idx: number): { key: string; filename: string; familyName: string } {
  const prefix = baseFamily.replace(/[^A-Za-z0-9]/g, '') || 'SinosphereSans';
  if (idx === 0) return { key: `${prefix}-Regular.ttf`, filename: `${prefix}-Regular.ttf`, familyName: baseFamily };
  if (idx === 1) return { key: `${prefix}-Ext.ttf`, filename: `${prefix}-Ext.ttf`, familyName: `${baseFamily} Ext` };
  return { key: `${prefix}-Ext${idx}.ttf`, filename: `${prefix}-Ext${idx}.ttf`, familyName: `${baseFamily} Ext ${idx}` };
}

export async function buildFontsToR2(env: WorkerEnv, opts: FontBuildRunOptions = {}): Promise<FontBuildRunResult> {
  const db = env.DB, bucket = env.FONT_BUCKET;
  if (!db) throw new Error('D1 binding (DB) is not configured.');
  if (!bucket) throw new Error('R2 binding (FONT_BUCKET) is not configured.');

  const trigger = opts.trigger || 'cron';
  const startedAt = Date.now();
  const { totalDrawings, uniqueDrawn, buckets } = await queryD1FontRanges(db);
  if (!opts.force) {
    const existing = await readFontManifest(bucket);
    if (
      existing &&
      existing.totalDrawings === totalDrawings &&
      existing.uniqueDrawn === uniqueDrawn &&
      existing.metricsVersion === OPTICAL_METRICS_VERSION &&
      existing.files.length > 0
    ) {
      return { ok: true, skipped: true, reason: 'unchanged', trigger, manifest: existing };
    }
  }

  const partSize = opts.partSize ?? R2_MULTIPART_PART_SIZE;
  const maxGlyphsPerFont = Math.max(1, Math.min(65533, opts.maxGlyphsPerFont ?? DEFAULT_MAX_GLYPHS_PER_FONT));
  const batchSize = Math.max(1, Math.min(2000, opts.batchSize ?? D1_PAGE_SIZE));
  const timestampMs = opts.timestampMs ?? Date.now();
  const baseFamily = opts.familyName || 'Sinosphere Sans';
  const version = `Version 1.${uniqueDrawn}`;

  const files: FontManifestFile[] = [];
  let partIdx = 0;
  let activePart: StreamingFontPartBuilder | null = null;
  let totalEncoded = 0;
  let lastCp = -1;
  const openNext = () =>
    new StreamingFontPartBuilder(bucket, { ...partNaming(baseFamily, partIdx++), version, timestampMs, partSize });

  try {
    activePart = openNext();
    for (const bucketRange of buckets) {
      let cursor = '';
      let firstPage = true;
      while (true) {
        const res = await runWithD1Retry(() =>
          firstPage
            ? db
                .prepare(
                  `SELECT glyph_id, char, mean_strokes_json FROM glyphs
                   WHERE drawing_count > 0 AND LENGTH(glyph_id) = ? AND glyph_id >= ? AND glyph_id <= ?
                   ORDER BY glyph_id ASC LIMIT ?`
                )
                .bind(bucketRange.idLen, bucketRange.minId, bucketRange.maxId, batchSize)
                .all<{ glyph_id: string; char: string; mean_strokes_json: string }>()
            : db
                .prepare(
                  `SELECT glyph_id, char, mean_strokes_json FROM glyphs
                   WHERE drawing_count > 0 AND LENGTH(glyph_id) = ? AND glyph_id > ? AND glyph_id <= ?
                   ORDER BY glyph_id ASC LIMIT ?`
                )
                .bind(bucketRange.idLen, cursor, bucketRange.maxId, batchSize)
                .all<{ glyph_id: string; char: string; mean_strokes_json: string }>()
        );
        firstPage = false;
        const rows = res.results || [];
        if (rows.length === 0) break;
        cursor = rows[rows.length - 1].glyph_id;
        for (let i = 0; i < rows.length; i++) {
          const cp = parseGlyphCodepoint(rows[i].glyph_id, rows[i].char);
          if (cp < 0 || cp <= lastCp) continue;
          const strokes = simplifyGlyphStrokes(safeJsonParse<Stroke[] | null>(rows[i].mean_strokes_json, null));
          if (!strokes) continue;
          if (activePart.mappedCount >= maxGlyphsPerFont) {
            files.push(await activePart.finalize());
            activePart = openNext();
          }
          await activePart.addGlyph(cp, strokes);
          lastCp = cp;
          totalEncoded++;
        }
        if (rows.length < batchSize || cursor >= bucketRange.maxId) break;
      }
    }
    if (activePart) {
      files.push(await activePart.finalize());
      activePart = null;
    }
  } catch (err) {
    if (activePart) await activePart.abort();
    throw err;
  }

  const manifest: FontManifest = {
    version,
    metricsVersion: OPTICAL_METRICS_VERSION,
    glyphCount: totalEncoded,
    uniqueDrawn,
    totalDrawings,
    sizeBytes: files[0]?.sizeBytes ?? 0,
    buildDurationMs: Math.max(0, Date.now() - startedAt),
    updatedAt: new Date(timestampMs).toISOString(),
    files,
  };
  await bucket.put(FONT_MANIFEST_KEY, JSON.stringify(manifest), {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'public, max-age=60, s-maxage=300' },
  });
  return { ok: true, skipped: false, trigger, manifest };
}
