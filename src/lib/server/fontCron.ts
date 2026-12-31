/**
 * 100% Pure Cloudflare Workers Cron orchestrator:
 * D1 paged semantic range scans -> constant-RAM R2 Multipart `.ttf` parts (4 semantic buckets)
 * -> streamed STORE-method `SinosphereSans-Complete.zip` + `sinosphere-sans.css` + `manifest.json`.
 *
 * Reads `mean_strokes_json` (column 6, BEFORE the ~461 MB `groups_json` overflow column)
 * guarded by `AND glyph_id LIKE 'U+%'` within exact `[min_id, max_id]` bounds per `LENGTH(glyph_id)`.
 */
import type { Point, Stroke } from '../types';
import { simplify } from '../domain/averaging';
import { OPTICAL_METRICS_VERSION } from '../domain/fontBuilder';
import {
  FONT_CSS_KEY, FONT_MANIFEST_KEY, FONT_PACK_KEY, FONT_PARTS, FONT_REGULAR_KEY, FONT_ZIP_KEY,
  buildFontFaceCss, classifyFontPart, getFontPartSpec, getPartD1IdRanges,
  type FontPartId,
} from '../domain/fontParts';
import type { D1Database, R2Bucket, WorkerEnv } from './api/d1Types';
import { safeJsonParse } from './api/storeCore';
import { MultipartSfntStream, R2MultipartByteStream, R2_MULTIPART_PART_SIZE, SFNT_HEADER_SIZE } from './r2MultipartStream';
import { R2ZipStream } from './r2ZipStream';
import { StreamingFontPartBuilder, type FinalizedFontPart, type FontManifestFile } from './streamingFontPart';

export {
  FONT_CSS_KEY, FONT_MANIFEST_KEY, FONT_PACK_KEY, FONT_PARTS, FONT_REGULAR_KEY, FONT_ZIP_KEY,
  MultipartSfntStream, R2MultipartByteStream, R2ZipStream, R2_MULTIPART_PART_SIZE, SFNT_HEADER_SIZE,
  StreamingFontPartBuilder, classifyFontPart,
};
export type { FinalizedFontPart, FontManifestFile, FontPartId };

export const FONT_MANIFEST_SCHEMA_VERSION = 2;
export const DEFAULT_MAX_GLYPHS_PER_FONT = 65000;
export const FONT_BUILD_LOCK_KEY = '.font-build-lock.json';
export const FONT_BUILD_LOCK_TTL_MS = 15 * 60 * 1000;
const D1_PAGE_SIZE = 500;
const MAX_D1_RETRIES = 4;

interface FontBuildLock {
  token: string;
  trigger: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface FontManifestArchive {
  key: string;
  filename: string;
  sizeBytes: number;
  etag?: string;
}

export interface FontManifest {
  schemaVersion?: number;
  version: string;
  metricsVersion: string;
  glyphCount: number;
  uniqueDrawn: number;
  totalDrawings: number;
  sizeBytes: number;
  totalSizeBytes?: number;
  buildDurationMs: number;
  updatedAt: string;
  parts: FontManifestFile[];
  files: FontManifestFile[];
  zip?: FontManifestArchive;
  css?: FontManifestArchive;
  fontPack?: FontManifestArchive;
}

export interface FontBuildRunOptions {
  force?: boolean;
  trigger?: string;
  partSize?: number;
  maxGlyphsPerFont?: number;
  batchSize?: number;
  timestampMs?: number;
  familyName?: string;
  lockTtlMs?: number;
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

const CC0_LICENSE_TEXT = `CC0 1.0 Universal (Public Domain Dedication)

To the extent possible under law, the contributors of Sinosphere Sans
(https://sinosphere-sans.com) have waived all copyright and related or
neighboring rights to the community-averaged typeface files in this archive.

You can copy, modify, distribute, embed, and use these fonts commercially or
non-commercially without asking permission or providing attribution.

Full legal text: https://creativecommons.org/publicdomain/zero/1.0/legalcode
`;

function buildReadmeText(
  baseFamily: string,
  version: string,
  updatedAt: string,
  totalGlyphs: number,
  parts: ReadonlyArray<FontManifestFile>
): string {
  const rows = parts.map(
    (p) => `  - ${p.filename} (${p.familyName}): ${p.glyphCount.toLocaleString('en-US')} glyphs [${p.unicodeRangeCss}]`
  );
  return [
    `${baseFamily} — Complete Community Font Pack (${version})`,
    `Built: ${updatedAt} | Total Drawn Glyphs: ${totalGlyphs.toLocaleString('en-US')}`,
    `Source: https://sinosphere-sans.com | License: CC0 1.0 Universal (Public Domain)`,
    '',
    'Why multiple .ttf files?',
    'OpenType/TrueType (.ttf) enforces a hard 65,535-glyph ceiling per file.',
    'Sinosphere Sans partitions Unicode deterministically across semantic parts so',
    'characters never jump files across rebuilds:',
    '',
    ...(rows.length > 0 ? rows : ['  (no glyphs drawn yet)']),
    '',
    'Desktop Installation:',
    '  - macOS: Select all .ttf files -> double-click -> Install in Font Book.',
    '  - Windows: Select all .ttf files -> right-click -> Install (or Install for all users).',
    '  - Linux: Copy all .ttf files to ~/.local/share/fonts/ and run `fc-cache -f`.',
    '',
    'Web Usage:',
    '  Include `sinosphere-sans.css` alongside the .ttf files. Its `@font-face`',
    `  rules unify all parts under a single \`font-family: '${baseFamily}'\` via \`unicode-range\`.`,
    '',
  ].join('\n');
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
    return parsed && typeof parsed === 'object' && (Array.isArray(parsed.parts) || Array.isArray(parsed.files))
      ? parsed
      : null;
  } catch {
    return null;
  }
}

async function queryD1FontRanges(db: D1Database): Promise<{
  totalDrawings: number;
  uniqueDrawn: number;
  bucketsByLen: Map<number, GlyphRangeBucket>;
}> {
  const res = await runWithD1Retry(() =>
    db
      .prepare(
        `SELECT LENGTH(glyph_id) AS id_len, MIN(glyph_id) AS min_id, MAX(glyph_id) AS max_id,
                COUNT(*) AS cnt, COALESCE(SUM(drawing_count), 0) AS drawings
         FROM glyphs WHERE drawing_count > 0 AND glyph_id LIKE 'U+%'
         GROUP BY LENGTH(glyph_id) ORDER BY id_len ASC`
      )
      .all<{ id_len: number; min_id: string; max_id: string; cnt: number; drawings: number }>()
  );
  const bucketsByLen = new Map<number, GlyphRangeBucket>();
  let totalDrawings = 0;
  let uniqueDrawn = 0;
  for (const r of res.results || []) {
    const idLen = Number(r.id_len) || 0;
    const cnt = Number(r.cnt) || 0;
    const drawings = Number(r.drawings) || 0;
    uniqueDrawn += cnt;
    totalDrawings += drawings;
    if (idLen >= 6 && idLen <= 8 && r.min_id && r.max_id && cnt > 0) {
      bucketsByLen.set(idLen, { idLen, minId: r.min_id, maxId: r.max_id, count: cnt, drawings });
    }
  }
  return { totalDrawings, uniqueDrawn, bucketsByLen };
}

function emptyFontManifest(nowIso = new Date().toISOString()): FontManifest {
  return {
    schemaVersion: FONT_MANIFEST_SCHEMA_VERSION,
    version: 'Version 1.0',
    metricsVersion: OPTICAL_METRICS_VERSION,
    glyphCount: 0,
    uniqueDrawn: 0,
    totalDrawings: 0,
    sizeBytes: 0,
    totalSizeBytes: 0,
    buildDurationMs: 0,
    updatedAt: nowIso,
    parts: [],
    files: [],
  };
}

async function acquireFontBuildLock(
  bucket: R2Bucket,
  trigger: string,
  ttlMs: number
): Promise<{ acquired: true; token: string } | { acquired: false }> {
  const now = Date.now();
  const existing = await bucket.get(FONT_BUILD_LOCK_KEY).catch(() => null);
  if (existing) {
    const parsed = (await existing.json().catch(() => null)) as Partial<FontBuildLock> | null;
    const expiresAt =
      typeof parsed?.expiresAt === 'number'
        ? parsed.expiresAt
        : existing.uploaded instanceof Date
          ? existing.uploaded.getTime() + ttlMs
          : 0;
    if (expiresAt > now) return { acquired: false };
  }
  const token = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${now}_${Math.random().toString(36).slice(2)}`;
  const lock: FontBuildLock = { token, trigger, acquiredAt: now, expiresAt: now + ttlMs };
  await bucket.put(FONT_BUILD_LOCK_KEY, JSON.stringify(lock), {
    httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'no-store' },
  });
  const confirm = await bucket.get(FONT_BUILD_LOCK_KEY).catch(() => null);
  if (confirm) {
    const confirmed = (await confirm.json().catch(() => null)) as Partial<FontBuildLock> | null;
    if (confirmed?.token && confirmed.token !== token) return { acquired: false };
  }
  return { acquired: true, token };
}

async function releaseFontBuildLock(bucket: R2Bucket, token: string): Promise<void> {
  try {
    const cur = await bucket.get(FONT_BUILD_LOCK_KEY);
    if (cur) {
      const parsed = (await cur.json().catch(() => null)) as Partial<FontBuildLock> | null;
      if (parsed?.token && parsed.token !== token) return;
    }
    if (typeof bucket.delete === 'function') {
      await bucket.delete(FONT_BUILD_LOCK_KEY);
    } else {
      await bucket.put(
        FONT_BUILD_LOCK_KEY,
        JSON.stringify({ token, trigger: 'released', acquiredAt: 0, expiresAt: 0 }),
        { httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'no-store' } }
      );
    }
  } catch {
    /* best-effort release; stale TTL recovers */
  }
}

export async function buildFontsToR2(env: WorkerEnv, opts: FontBuildRunOptions = {}): Promise<FontBuildRunResult> {
  const db = env.DB, bucket = env.FONT_BUCKET;
  if (!db) throw new Error('D1 binding (DB) is not configured.');
  if (!bucket) throw new Error('R2 binding (FONT_BUCKET) is not configured.');

  const trigger = opts.trigger || 'cron';
  const lockTtlMs = Math.max(1000, opts.lockTtlMs ?? FONT_BUILD_LOCK_TTL_MS);
  const lock = await acquireFontBuildLock(bucket, trigger, lockTtlMs);
  if (!lock.acquired) {
    const existing = await readFontManifest(bucket).catch(() => null);
    return {
      ok: true,
      skipped: true,
      reason: 'locked',
      trigger,
      manifest: existing ?? emptyFontManifest(),
    };
  }

  try {
    const startedAt = Date.now();
    const { totalDrawings, uniqueDrawn, bucketsByLen } = await queryD1FontRanges(db);
    if (!opts.force) {
      const existing = await readFontManifest(bucket);
      if (
        existing &&
        existing.schemaVersion === FONT_MANIFEST_SCHEMA_VERSION &&
        existing.totalDrawings === totalDrawings &&
        existing.uniqueDrawn === uniqueDrawn &&
        existing.metricsVersion === OPTICAL_METRICS_VERSION &&
        Array.isArray(existing.parts) &&
        existing.parts.length > 0 &&
        Boolean(existing.zip?.key) &&
        Boolean(existing.fontPack?.key)
      ) {
        return { ok: true, skipped: true, reason: 'unchanged', trigger, manifest: existing };
      }
    }

    const partSize = opts.partSize ?? R2_MULTIPART_PART_SIZE;
    const batchSize = Math.max(1, Math.min(2000, opts.batchSize ?? D1_PAGE_SIZE));
    const timestampMs = opts.timestampMs ?? Date.now();
    const updatedAt = new Date(timestampMs).toISOString();
    const baseFamily = opts.familyName || 'Sinosphere Sans';
    const version = `Version 1.${uniqueDrawn}`;

    const finalizedParts: FinalizedFontPart[] = [];
    let totalEncoded = 0;

    const fontPack = new R2MultipartByteStream(
      bucket,
      FONT_PACK_KEY,
      {
        httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'private, no-cache' },
        customMetadata: { metricsVersion: OPTICAL_METRICS_VERSION, version },
      },
      partSize
    );
    let fontPackCount = 0;
    let fontPackResult: { sizeBytes: number; etag?: string };

    try {
      await fontPack.write('{"ok":true,"glyphs":[');
      for (const partDef of FONT_PARTS) {
        const spec = getFontPartSpec(partDef.id, baseFamily);
        const idSlices = getPartD1IdRanges(partDef.id);
        let activePart: StreamingFontPartBuilder | null = null;
        let lastCp = -1;

        try {
          for (const slice of idSlices) {
            const bucketRange = bucketsByLen.get(slice.idLen);
            if (!bucketRange) continue;
            const lo = slice.minId > bucketRange.minId ? slice.minId : bucketRange.minId;
            const hi = slice.maxId < bucketRange.maxId ? slice.maxId : bucketRange.maxId;
            if (lo > hi) continue;

            let cursor = '';
            let firstPage = true;
            while (true) {
              const res = await runWithD1Retry(() =>
                firstPage
                  ? db
                      .prepare(
                        `SELECT glyph_id, char, mean_strokes_json FROM glyphs
                         WHERE drawing_count > 0 AND glyph_id LIKE 'U+%' AND LENGTH(glyph_id) = ? AND glyph_id >= ? AND glyph_id <= ?
                         ORDER BY glyph_id ASC LIMIT ?`
                      )
                      .bind(slice.idLen, lo, hi, batchSize)
                      .all<{ glyph_id: string; char: string; mean_strokes_json: string }>()
                  : db
                      .prepare(
                        `SELECT glyph_id, char, mean_strokes_json FROM glyphs
                         WHERE drawing_count > 0 AND glyph_id LIKE 'U+%' AND LENGTH(glyph_id) = ? AND glyph_id > ? AND glyph_id <= ?
                         ORDER BY glyph_id ASC LIMIT ?`
                      )
                      .bind(slice.idLen, cursor, hi, batchSize)
                      .all<{ glyph_id: string; char: string; mean_strokes_json: string }>()
              );
              firstPage = false;
              const rows = res.results || [];
              if (rows.length === 0) break;
              cursor = rows[rows.length - 1].glyph_id;
              const packPieces: string[] = [];
              for (let i = 0; i < rows.length; i++) {
                const cp = parseGlyphCodepoint(rows[i].glyph_id, rows[i].char);
                if (cp < 0 || cp <= lastCp || classifyFontPart(cp) !== partDef.id) continue;
                const strokes = simplifyGlyphStrokes(safeJsonParse<Stroke[] | null>(rows[i].mean_strokes_json, null));
                if (!strokes) continue;
                if (!activePart) {
                  activePart = new StreamingFontPartBuilder(bucket, { ...spec, version, timestampMs, partSize });
                }
                await activePart.addGlyph(cp, strokes);
                lastCp = cp;
                totalEncoded++;
                if (rows[i].char) {
                  packPieces.push(
                    `${fontPackCount > 0 ? ',' : ''}${JSON.stringify({ id: rows[i].glyph_id, c: rows[i].char, s: strokes })}`
                  );
                  fontPackCount++;
                }
              }
              if (packPieces.length > 0) await fontPack.write(packPieces.join(''));
              if (rows.length < batchSize || cursor >= hi) break;
            }
          }
          if (activePart && activePart.glyphCount > 0) {
            finalizedParts.push(await activePart.finalize());
            activePart = null;
          }
        } catch (err) {
          if (activePart) await activePart.abort();
          throw err;
        }
      }
      await fontPack.write(`],"count":${fontPackCount}}`);
      fontPackResult = await fontPack.complete();
    } catch (err) {
      await fontPack.abort();
      throw err;
    }

    const manifestParts: FontManifestFile[] = finalizedParts.map(({ crc32: _crc, ...part }) => part);

    const hostedCss = buildFontFaceCss(manifestParts, { familyName: baseFamily, urlPrefix: '/api/font/', version });
    const cssBytes = new TextEncoder().encode(hostedCss);
    const cssObj = await bucket.put(FONT_CSS_KEY, cssBytes, {
      httpMetadata: { contentType: 'text/css; charset=utf-8', cacheControl: 'public, max-age=300, s-maxage=3600' },
      customMetadata: { metricsVersion: OPTICAL_METRICS_VERSION, version },
    });

    const zip = new R2ZipStream(bucket, FONT_ZIP_KEY, {
      partSize,
      timestampMs,
      putOpts: {
        httpMetadata: {
          contentType: 'application/zip',
          contentDisposition: `attachment; filename="${FONT_ZIP_KEY}"`,
          cacheControl: 'public, max-age=300, s-maxage=3600',
        },
        customMetadata: { metricsVersion: OPTICAL_METRICS_VERSION, version },
      },
    });
    let zipResult: { sizeBytes: number; etag?: string; entryCount: number };
    try {
      await zip.addBytes('README.txt', buildReadmeText(baseFamily, version, updatedAt, totalEncoded, manifestParts));
      await zip.addBytes('LICENSE-CC0.txt', CC0_LICENSE_TEXT);
      await zip.addBytes(
        FONT_CSS_KEY,
        buildFontFaceCss(manifestParts, { familyName: baseFamily, urlPrefix: './', version })
      );
      for (const part of finalizedParts) {
        const obj = await bucket.get(part.key);
        if (!obj) throw new Error(`Missing finalized font part in R2: ${part.key}`);
        await zip.addStream(part.filename, obj.body, { sizeBytes: part.sizeBytes, crc32: part.crc32 });
      }
      zipResult = await zip.finalize();
    } catch (err) {
      await zip.abort();
      throw err;
    }

    const regularPart = manifestParts.find((p) => p.id === 'regular');
    const totalSizeBytes = manifestParts.reduce((sum, p) => sum + p.sizeBytes, 0);
    const manifest: FontManifest = {
      schemaVersion: FONT_MANIFEST_SCHEMA_VERSION,
      version,
      metricsVersion: OPTICAL_METRICS_VERSION,
      glyphCount: totalEncoded,
      uniqueDrawn,
      totalDrawings,
      sizeBytes: regularPart?.sizeBytes ?? manifestParts[0]?.sizeBytes ?? 0,
      totalSizeBytes,
      buildDurationMs: Math.max(0, Date.now() - startedAt),
      updatedAt,
      parts: manifestParts,
      files: manifestParts,
      zip: {
        key: FONT_ZIP_KEY,
        filename: FONT_ZIP_KEY,
        sizeBytes: zipResult.sizeBytes,
        ...(zipResult.etag ? { etag: zipResult.etag } : {}),
      },
      css: {
        key: FONT_CSS_KEY,
        filename: FONT_CSS_KEY,
        sizeBytes: cssBytes.byteLength,
        ...(cssObj?.httpEtag || cssObj?.etag ? { etag: cssObj.httpEtag || cssObj.etag } : {}),
      },
      fontPack: {
        key: FONT_PACK_KEY,
        filename: FONT_PACK_KEY,
        sizeBytes: fontPackResult.sizeBytes,
        ...(fontPackResult.etag ? { etag: fontPackResult.etag } : {}),
      },
    };
    await bucket.put(FONT_MANIFEST_KEY, JSON.stringify(manifest), {
      httpMetadata: { contentType: 'application/json; charset=utf-8', cacheControl: 'public, max-age=60, s-maxage=300' },
    });
    return { ok: true, skipped: false, trigger, manifest };
  } finally {
    await releaseFontBuildLock(bucket, lock.token);
  }
}

export const runHourlyFontCron = buildFontsToR2;
