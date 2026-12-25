import { CORE_CATALOG_COUNT, isLegacyCompatGlyphId } from '$lib/constants';
import { simplify } from '$lib/domain/averaging';
import { isCoreCatalogGlyphId, isExtCatalogGlyphId } from '$lib/server/catalog';
import type { AtlasEntry, BootstrapPayload, Point, Stroke } from '$lib/types';
import { readDb, type D1Database } from './d1Types';
import { safeJsonParse } from './storeCore';

export interface StatsSummary {
  totalDrawings: number;
  totalContributors: number;
  uniqueDrawn: number;
  coreDrawn: number;
  extDrawn: number;
  regionContributors: Record<string, number>;
  regionDrawings: Record<string, number>;
}

/**
 * Compact `mean_strokes_json` (column 6, BEFORE the ~461 MB `groups_json` overflow column)
 * into a grid-ready AtlasEntry without forcing SQLite to traverse `groups_json` overflow pages.
 */
export function compactStrokesToAtlasEntry(drawingCount: unknown, meanStrokesJson: unknown): AtlasEntry | null {
  const n = Number(drawingCount) || 0;
  const raw = safeJsonParse<Stroke[] | null>(meanStrokesJson, null);
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const compact: Stroke[] = [];
  for (let i = 0; i < raw.length; i++) {
    const st = raw[i];
    if (!Array.isArray(st) || st.length === 0) continue;
    const simp = simplify(st, 10).map(([x, y]): Point => [Math.round(x), Math.round(y)]);
    if (simp.length > 0) compact.push(simp);
  }
  return compact.length > 0 ? { n, s: compact } : null;
}

export async function queryAtlasBatch(
  db: D1Database,
  ids: string[] = []
): Promise<{ ok: true; atlas: Record<string, AtlasEntry> }> {
  const clean = Array.from(
    new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || '').trim()).filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id)))
  ).slice(0, 240);
  if (clean.length === 0) return { ok: true, atlas: {} };
  const rdb = readDb(db);
  const atlas: Record<string, AtlasEntry> = {};
  const stmts = [];
  // Read ONLY columns 1, 3, 6 (BEFORE column 7 `groups_json` ~461 MB) to avoid overflow page scans (~56x less D1 I/O).
  for (let i = 0; i < clean.length; i += 60) {
    const chunk = clean.slice(i, i + 60);
    const placeholders = chunk.map(() => '?').join(',');
    stmts.push(
      rdb.prepare(`SELECT glyph_id, drawing_count, mean_strokes_json FROM glyphs WHERE glyph_id IN (${placeholders}) AND drawing_count > 0`).bind(...chunk)
    );
  }
  const batches = await rdb.batch<{ glyph_id: string; drawing_count: number; mean_strokes_json: string }>(stmts);
  for (const res of batches) {
    for (const row of res.results || []) {
      const entry = compactStrokesToAtlasEntry(row.drawing_count, row.mean_strokes_json);
      if (entry) atlas[row.glyph_id] = entry;
    }
  }
  return { ok: true, atlas };
}

export async function queryStatsSummary(db: D1Database): Promise<StatsSummary> {
  const [glyphRes, regionRes] = await db.batch([
    db.prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0'),
    db.prepare('SELECT region, COUNT(*) AS people, COALESCE(SUM(drawing_count), 0) AS drawings FROM wall_credits WHERE drawing_count > 0 GROUP BY region'),
  ]);
  const regionContributors: Record<string, number> = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  const regionDrawings: Record<string, number> = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  let totalContributors = 0;
  for (const r of (regionRes.results || []) as Array<{ region?: string; people?: number; drawings?: number }>) {
    const key = r.region === 'tw_hk' ? 'tw' : Object.hasOwn(regionContributors, String(r.region || '')) ? String(r.region) : 'other';
    const people = Number(r.people) || 0;
    regionContributors[key] += people;
    regionDrawings[key] += Number(r.drawings) || 0;
    totalContributors += people;
  }
  let totalDrawings = 0;
  let coreDrawn = 0;
  let extDrawn = 0;
  for (const row of (glyphRes.results || []) as Array<{ glyph_id: string; drawing_count: number }>) {
    const n = Number(row.drawing_count) || 0;
    if (n <= 0) continue;
    totalDrawings += n;
    if (isLegacyCompatGlyphId(row.glyph_id)) continue;
    if (isCoreCatalogGlyphId(row.glyph_id)) coreDrawn++;
    else if (isExtCatalogGlyphId(row.glyph_id)) extDrawn++;
  }
  coreDrawn = Math.min(CORE_CATALOG_COUNT, coreDrawn);
  const uniqueDrawn = coreDrawn + extDrawn;
  return {
    totalDrawings,
    totalContributors,
    uniqueDrawn,
    coreDrawn,
    extDrawn,
    regionContributors,
    regionDrawings,
  };
}

export async function queryBootstrapPayload(db: D1Database): Promise<BootstrapPayload & { wallCredits: never[] }> {
  const rdb = readDb(db);
  const activeSinceIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  // Read `drawing_count, mean_strokes_json` (cols 3 & 6, BEFORE `groups_json` col 7) for top 72 glyphs.
  // For the 6 pinned logo/featured glyphs, build AtlasEntry directly from mean_strokes_json,
  // consensus_order_json, dominant_share, drawing_count (never reading slimmed `atlas_json`).
  const [countsRes, pinnedAtlasRes, topAtlasRes, regionRes, onlineRes, recentFeedRes] = await rdb.batch([
    rdb.prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0'),
    rdb.prepare(
      `SELECT glyph_id, drawing_count, mean_strokes_json, consensus_order_json, dominant_share, updated_at
       FROM glyphs
       WHERE glyph_id IN ('U+611B','U+6F22','U+5B57','U+5708','U+5171','U+66F8') AND drawing_count > 0`
    ),
    rdb.prepare('SELECT glyph_id, drawing_count, mean_strokes_json FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC LIMIT 72'),
    rdb.prepare('SELECT region, COUNT(*) AS people, COALESCE(SUM(drawing_count), 0) AS drawings FROM wall_credits WHERE drawing_count > 0 GROUP BY region'),
    rdb.prepare('SELECT COUNT(*) AS online_now FROM wall_credits WHERE drawing_count > 0 AND updated_at >= ?').bind(activeSinceIso),
    rdb.prepare(`SELECT id, glyph_id, char, region, created_at FROM drawings WHERE owner_id != 'migrated' ORDER BY created_at DESC LIMIT 12`),
  ]);

  const counts: Record<string, number> = {};
  let totalDrawings = 0;
  let coreDrawn = 0;
  let extDrawn = 0;
  for (const row of (countsRes.results || []) as Array<{ glyph_id: string; drawing_count: number }>) {
    const n = Number(row.drawing_count) || 0;
    if (n > 0) {
      counts[row.glyph_id] = n;
      totalDrawings += n;
      if (!isLegacyCompatGlyphId(row.glyph_id)) {
        if (isCoreCatalogGlyphId(row.glyph_id)) coreDrawn++;
        else if (isExtCatalogGlyphId(row.glyph_id)) extDrawn++;
      }
    }
  }
  coreDrawn = Math.min(CORE_CATALOG_COUNT, coreDrawn);
  const uniqueDrawn = coreDrawn + extDrawn;
  const feedRows = (recentFeedRes?.results || []) as Array<{ id: string; glyph_id: string; char: string; region?: string; created_at?: string }>;
  const atlas: Record<string, AtlasEntry> = {};
  for (const row of (pinnedAtlasRes.results || []) as Array<{
    glyph_id: string;
    drawing_count: number;
    mean_strokes_json: string;
    consensus_order_json?: string | null;
    dominant_share?: number | null;
    updated_at?: string | null;
  }>) {
    if (atlas[row.glyph_id]) continue;
    const base = compactStrokesToAtlasEntry(row.drawing_count, row.mean_strokes_json);
    if (!base) continue;
    const rawOrder = safeJsonParse<number[] | null>(row.consensus_order_json, null);
    const o =
      Array.isArray(rawOrder) && base.s && rawOrder.length === base.s.length
        ? rawOrder
        : base.s?.map((_, i) => i);
    const sh = typeof row.dominant_share === 'number' && Number.isFinite(row.dominant_share) ? row.dominant_share : 100;
    atlas[row.glyph_id] = {
      ...base,
      ...(o && o.length > 0 ? { o } : {}),
      sh,
      ...(row.updated_at ? { u: row.updated_at } : {}),
    };
  }
  for (const row of (topAtlasRes.results || []) as Array<{ glyph_id: string; drawing_count: number; mean_strokes_json: string }>) {
    if (atlas[row.glyph_id]) continue;
    const entry = compactStrokesToAtlasEntry(row.drawing_count, row.mean_strokes_json);
    if (entry) atlas[row.glyph_id] = entry;
  }
  const regionContributors: Record<string, number> = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  const regionDrawings: Record<string, number> = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  let totalContributors = 0;
  for (const r of (regionRes.results || []) as Array<{ region?: string; people?: number; drawings?: number }>) {
    const key = r.region === 'tw_hk' ? 'tw' : Object.hasOwn(regionContributors, String(r.region || '')) ? String(r.region) : 'other';
    const people = Number(r.people) || 0;
    regionContributors[key] += people;
    regionDrawings[key] += Number(r.drawings) || 0;
    totalContributors += people;
  }
  const onlineNow = Number((onlineRes?.results?.[0] as { online_now?: number } | undefined)?.online_now) || 0;
  return {
    ok: true,
    stats: {
      totalDrawings,
      totalContributors,
      uniqueDrawn,
      coreDrawn,
      extDrawn,
      onlineNow,
      regionContributors,
      regionDrawings,
      updatedAt: feedRows[0]?.created_at || new Date().toISOString(),
    },
    counts,
    atlas,
    recentFeed: feedRows.map((r) => ({
      id: r.id,
      glyphId: r.glyph_id,
      char: r.char,
      region: r.region === 'tw_hk' ? 'tw' : r.region || 'other',
      createdAt: r.created_at || null,
    })),
    wallCredits: [],
  };
}

export async function queryFontPack(
  db: D1Database
): Promise<{ ok: true; count: number; glyphs: Array<{ id: string; c: string; s: Stroke[] }> }> {
  const rdb = readDb(db);
  // Read `mean_strokes_json` (col 6, BEFORE ~461 MB `groups_json` col 7) — ~56x less D1 I/O!
  const res = await rdb
    .prepare('SELECT glyph_id, char, mean_strokes_json FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC')
    .all<{ glyph_id: string; char: string; mean_strokes_json: string }>();
  const glyphs: Array<{ id: string; c: string; s: Stroke[] }> = [];
  for (const row of res.results || []) {
    const entry = compactStrokesToAtlasEntry(1, row.mean_strokes_json);
    if (entry?.s && entry.s.length > 0 && row.char) glyphs.push({ id: row.glyph_id, c: row.char, s: entry.s });
  }
  return { ok: true, count: glyphs.length, glyphs };
}
