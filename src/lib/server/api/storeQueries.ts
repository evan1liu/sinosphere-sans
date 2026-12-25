import type { AtlasEntry, BootstrapPayload, Stroke } from '$lib/types';
import type { D1Database } from './d1Types';
import { compactAtlasEntry, safeJsonParse, type StoredAtlasEntry } from './storeCore';

export interface StatsSummary {
  totalDrawings: number;
  totalContributors: number;
  uniqueDrawn: number;
  regionContributors: Record<string, number>;
  regionDrawings: Record<string, number>;
}

export async function queryAtlasBatch(
  db: D1Database,
  ids: string[] = []
): Promise<{ ok: true; atlas: Record<string, AtlasEntry> }> {
  const clean = Array.from(
    new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || '').trim()).filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id)))
  ).slice(0, 240);
  if (clean.length === 0) return { ok: true, atlas: {} };
  const atlas: Record<string, AtlasEntry> = {};
  const stmts = [];
  for (let i = 0; i < clean.length; i += 80) {
    const chunk = clean.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(',');
    stmts.push(
      db.prepare(`SELECT glyph_id, atlas_json FROM glyphs WHERE glyph_id IN (${placeholders}) AND drawing_count > 0`).bind(...chunk)
    );
  }
  const batches = await db.batch<{ glyph_id: string; atlas_json: string }>(stmts);
  for (const res of batches) {
    for (const row of res.results || []) {
      const entry = compactAtlasEntry(safeJsonParse<StoredAtlasEntry | null>(row.atlas_json, null));
      if (entry) atlas[row.glyph_id] = entry;
    }
  }
  return { ok: true, atlas };
}

export async function queryStatsSummary(db: D1Database): Promise<StatsSummary> {
  const [statsRes, regionRes] = await db.batch([
    db.prepare('SELECT COALESCE(SUM(drawing_count), 0) AS total_drawings, COUNT(*) AS unique_drawn FROM glyphs WHERE drawing_count > 0'),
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
  const row0 = (statsRes.results?.[0] || {}) as { total_drawings?: number; unique_drawn?: number };
  return {
    totalDrawings: Number(row0.total_drawings) || 0,
    totalContributors,
    uniqueDrawn: Number(row0.unique_drawn) || 0,
    regionContributors,
    regionDrawings,
  };
}

export async function queryBootstrapPayload(db: D1Database): Promise<BootstrapPayload & { wallCredits: never[] }> {
  const activeSinceIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const [countsRes, pinnedAtlasRes, topAtlasRes, regionRes, onlineRes, recentFeedRes] = await db.batch([
    db.prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0'),
    db.prepare(`SELECT glyph_id, atlas_json FROM glyphs WHERE glyph_id IN ('U+611B','U+6F22','U+5B57','U+5708','U+5171','U+66F8') AND drawing_count > 0`),
    db.prepare('SELECT glyph_id, atlas_json FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC LIMIT 72'),
    db.prepare('SELECT region, COUNT(*) AS people, COALESCE(SUM(drawing_count), 0) AS drawings FROM wall_credits WHERE drawing_count > 0 GROUP BY region'),
    db.prepare('SELECT COUNT(*) AS online_now FROM wall_credits WHERE drawing_count > 0 AND updated_at >= ?').bind(activeSinceIso),
    db.prepare(`SELECT id, glyph_id, char, region, created_at FROM drawings WHERE owner_id != 'migrated' ORDER BY created_at DESC LIMIT 12`),
  ]);

  const counts: Record<string, number> = {};
  let totalDrawings = 0;
  let uniqueDrawn = 0;
  for (const row of (countsRes.results || []) as Array<{ glyph_id: string; drawing_count: number }>) {
    const n = Number(row.drawing_count) || 0;
    if (n > 0) { counts[row.glyph_id] = n; totalDrawings += n; uniqueDrawn++; }
  }
  const feedRows = (recentFeedRes?.results || []) as Array<{ id: string; glyph_id: string; char: string; region?: string; created_at?: string }>;
  const atlas: Record<string, AtlasEntry> = {};
  for (const row of [...(pinnedAtlasRes.results || []), ...(topAtlasRes.results || [])] as Array<{ glyph_id: string; atlas_json: string }>) {
    if (atlas[row.glyph_id]) continue;
    const entry = compactAtlasEntry(safeJsonParse<StoredAtlasEntry | null>(row.atlas_json, null));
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
  const res = await db
    .prepare('SELECT glyph_id, char, atlas_json FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC')
    .all<{ glyph_id: string; char: string; atlas_json: string }>();
  const glyphs: Array<{ id: string; c: string; s: Stroke[] }> = [];
  for (const row of res.results || []) {
    const entry = compactAtlasEntry(safeJsonParse<StoredAtlasEntry | null>(row.atlas_json, null));
    if (entry?.s && entry.s.length > 0 && row.char) glyphs.push({ id: row.glyph_id, c: row.char, s: entry.s });
  }
  return { ok: true, count: glyphs.length, glyphs };
}
