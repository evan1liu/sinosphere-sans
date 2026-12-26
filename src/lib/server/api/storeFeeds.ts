import { normalizeRegionId } from '$lib/constants';
import { simplify } from '$lib/domain/averaging';
import { decodeStrokesPayload } from '$lib/domain/strokeCodec';
import { fetchPhrasesBySessionIds } from '$lib/server/phraseStore';
import type { ContributorEntry, DrawingRun, GlyphDrawingItem, GlyphDrawingsResponse, Point, RegionId, Stroke } from '$lib/types';
import { readDb, type D1CreditRow, type D1Database, type D1DrawingRow } from './d1Types';
import {
  buildDrawingsKeysetStmt,
  buildGlyphDrawingsKeysetStmt,
  encodeCursor,
  makeDrawingCursor,
  paginateDrawingsIntoRuns,
  type ContributorsCursor,
  type DrawingsCursor,
} from './storeCursors';

export {
  decodeCursor,
  encodeCursor,
  groupDrawingsIntoRuns,
  paginateDrawingsIntoRuns,
  parseContributorsCursor,
  parseDrawingsCursor,
  type ContributorsCursor,
  type DrawingsCursor,
} from './storeCursors';

const DEFAULT_HISTORY_LIMIT = 25;
const DEFAULT_CONTRIBUTORS_LIMIT = 50;
const DEFAULT_CONTRIBUTOR_RUNS_LIMIT = 20;
const DEFAULT_GLYPH_DRAWINGS_LIMIT = 24;
const MAX_GLYPH_DRAWINGS_LIMIT = 48;
const MAX_GLYPH_DRAWING_STROKES = 96;
const GLYPH_DRAWINGS_REGIONS = new Set<RegionId>(['cn', 'jp', 'kr', 'tw', 'hk', 'other']);
const CREDIT_COLS = 'id, display_name, is_anonymous, region, drawing_count, updated_at';
const RANK_ORDER = 'ORDER BY drawing_count DESC, updated_at DESC, id ASC';
const AHEAD_WHERE_SQL = `WHERE drawing_count > ?1 OR (drawing_count = ?1 AND updated_at > ?2) OR (drawing_count = ?1 AND updated_at = ?2 AND id < ?3)`;

export async function queryTopContributors(
  db: D1Database,
  optsOrLimit: number | { limit?: number; cursor?: ContributorsCursor | null } = {}
): Promise<{
  ok: true;
  contributors: Array<ContributorEntry & { recordedCount: number }>;
  totalContributors: number;
  nextCursor: string | null;
  hasMore: boolean;
}> {
  const opts = typeof optsOrLimit === 'number' ? { limit: optsOrLimit } : optsOrLimit || {};
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || DEFAULT_CONTRIBUTORS_LIMIT));
  const cursor = opts.cursor || null;
  const fetchCount = limit + 1;

  const rdb = readDb(db);
  const listStmt = cursor
    ? rdb.prepare(
        `SELECT * FROM (
           SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count = ?1 AND updated_at = ?2 AND id > ?3 ${RANK_ORDER} LIMIT ?4)
           UNION ALL
           SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count = ?1 AND updated_at < ?2 ${RANK_ORDER} LIMIT ?4)
           UNION ALL
           SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count > 0 AND drawing_count < ?1 ${RANK_ORDER} LIMIT ?4)
         ) ${RANK_ORDER} LIMIT ?4`
      ).bind(cursor.c, cursor.u, cursor.i, fetchCount)
    : rdb.prepare(`SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count > 0 ${RANK_ORDER} LIMIT ?1`).bind(fetchCount);

  const [creditsRes, totalRes] = await rdb.batch([listStmt, rdb.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0')]);
  const rawRows = (creditsRes.results || []) as unknown as D1CreditRow[];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const startRank = cursor ? cursor.r + 1 : 1;
  const contributors = pageRows.map((r, idx) => ({
    rank: startRank + idx, id: r.id, displayName: r.is_anonymous ? '' : r.display_name || '',
    isAnonymous: Boolean(r.is_anonymous), region: r.region === 'tw_hk' ? 'tw' : r.region || 'other',
    drawingCount: Number(r.drawing_count) || 0, recordedCount: Number(r.drawing_count) || 0, updatedAt: r.updated_at || null,
  }));
  const last = contributors[contributors.length - 1];
  return {
    ok: true, contributors,
    totalContributors: Number((totalRes.results?.[0] as { total?: number } | undefined)?.total) || contributors.length,
    nextCursor: hasMore && last ? encodeCursor({ c: last.drawingCount, u: last.updatedAt || '', i: last.id, r: last.rank }) : null,
    hasMore,
  };
}

export async function queryContributorRank(db: D1Database, ownerId: string) {
  const rdb = readDb(db);
  const [creditRes, totalRes] = await rdb.batch([
    rdb.prepare(`SELECT ${CREDIT_COLS} FROM wall_credits WHERE id = ?`).bind(ownerId),
    rdb.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);
  const c = creditRes.results?.[0] as unknown as D1CreditRow | undefined;
  const totalRanked = Number((totalRes.results?.[0] as { total?: number } | undefined)?.total) || 0;
  const myCount = Number(c?.drawing_count) || 0;
  if (!c || myCount <= 0) return { ok: true as const, ranked: false, rank: null, totalRanked, drawingCount: 0, drawingsToNextRank: null, contributor: null };

  const myUpdatedAt = c.updated_at || '';
  const [aheadRes, nextRes] = await rdb.batch([
    rdb.prepare(`SELECT COUNT(*) AS ahead FROM wall_credits ${AHEAD_WHERE_SQL}`).bind(myCount, myUpdatedAt, c.id),
    rdb.prepare(`SELECT drawing_count FROM wall_credits ${AHEAD_WHERE_SQL} ORDER BY drawing_count ASC, updated_at ASC, id DESC LIMIT 1`).bind(myCount, myUpdatedAt, c.id),
  ]);
  const rank = (Number((aheadRes.results?.[0] as { ahead?: number } | undefined)?.ahead) || 0) + 1;
  const aheadRow = nextRes.results?.[0] as { drawing_count?: number } | undefined;
  const drawingsToNextRank = rank === 1 || !aheadRow ? null : Math.max(1, (Number(aheadRow.drawing_count) || 0) - myCount);
  return {
    ok: true as const, ranked: true, rank, totalRanked, drawingCount: myCount, drawingsToNextRank,
    contributor: { rank, id: c.id, displayName: c.is_anonymous ? '' : c.display_name || '', isAnonymous: Boolean(c.is_anonymous), region: c.region === 'tw_hk' ? 'tw' : c.region || 'other', drawingCount: myCount, updatedAt: c.updated_at || null },
  };
}

async function attachPhrasesToRuns(
  runs: DrawingRun[],
  phraseDb?: D1Database | null
): Promise<DrawingRun[]> {
  if (!phraseDb || runs.length === 0) return runs;
  const sessionIds = runs.map((r) => r.sessionId).filter((sid): sid is string => Boolean(sid));
  if (sessionIds.length === 0) return runs;
  const phraseMap = await fetchPhrasesBySessionIds(phraseDb, sessionIds);
  if (phraseMap.size === 0) return runs;
  return runs.map((run) => {
    const phrases = run.sessionId ? phraseMap.get(run.sessionId) : undefined;
    if (!phrases || phrases.length === 0) return run;
    return {
      ...run,
      phrases,
      charCount: run.items.length + phrases.length,
    };
  });
}

export async function queryContributorRuns(
  db: D1Database,
  ownerId: string,
  { cursor = null, limit = DEFAULT_CONTRIBUTOR_RUNS_LIMIT, phraseDb = null }: { cursor?: DrawingsCursor | null; limit?: number; phraseDb?: D1Database | null } = {}
): Promise<{
  ok: true;
  contributor?: ContributorEntry & { totalRanked: number; recordedCount: number };
  runs: DrawingRun[];
  nextCursor: string | null;
  hasMore: boolean;
} | null> {
  const rdb = readDb(db);
  const pageSize = Math.max(1, Math.min(40, Number(limit) || DEFAULT_CONTRIBUTOR_RUNS_LIMIT));
  const fetchLimit = Math.min(260, Math.max(pageSize * 10 + 30, 60));
  const drawingsStmt = buildDrawingsKeysetStmt(rdb, { ownerId, cursor, queryLimit: fetchLimit + 1 });
  if (cursor) {
    const rawRows = ((await drawingsStmt.all()).results || []) as unknown as D1DrawingRow[];
    const hasMoreRows = rawRows.length > fetchLimit;
    const page = paginateDrawingsIntoRuns(hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows, { pageSize, hasMoreRows });
    const runs = await attachPhrasesToRuns(page.runs, phraseDb);
    return { ok: true, runs, nextCursor: page.nextCursor, hasMore: page.hasMore };
  }
  const [creditRow, drawingsRes, totalRes] = await rdb.batch([
    rdb.prepare(`SELECT ${CREDIT_COLS} FROM wall_credits WHERE id = ?`).bind(ownerId),
    drawingsStmt,
    rdb.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);
  const c = creditRow.results?.[0] as unknown as D1CreditRow | undefined;
  const rawRows = (drawingsRes.results || []) as unknown as D1DrawingRow[];
  if (!c && rawRows.length === 0) return null;
  const totalRanked = Number((totalRes.results?.[0] as { total?: number } | undefined)?.total) || 0;
  const creditCount = Number(c?.drawing_count) || 0;
  let rank: number | undefined;
  if (c && creditCount > 0) {
    const aheadRow = await rdb.prepare(`SELECT COUNT(*) AS ahead FROM wall_credits ${AHEAD_WHERE_SQL}`).bind(creditCount, c.updated_at || '', c.id).first<{ ahead?: number }>();
    rank = (Number(aheadRow?.ahead) || 0) + 1;
  }
  const hasMoreRows = rawRows.length > fetchLimit;
  const windowRows = hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows;
  const page = paginateDrawingsIntoRuns(windowRows, { pageSize, hasMoreRows });
  const runs = await attachPhrasesToRuns(page.runs, phraseDb);
  const first = windowRows[0];
  return {
    ok: true,
    contributor: {
      rank, totalRanked, id: ownerId, displayName: c ? (c.is_anonymous ? '' : c.display_name || '') : '',
      isAnonymous: c ? Boolean(c.is_anonymous) : true, region: (c?.region === 'tw_hk' ? 'tw' : c?.region) || first?.region || 'other',
      drawingCount: creditCount || windowRows.length, recordedCount: windowRows.length, updatedAt: c?.updated_at || first?.created_at || null,
    },
    runs, nextCursor: page.nextCursor, hasMore: page.hasMore,
  };
}

export async function queryHistoryPayload(
  db: D1Database,
  { cursor = null, limit = DEFAULT_HISTORY_LIMIT, phraseDb = null }: { cursor?: DrawingsCursor | null; limit?: number; phraseDb?: D1Database | null } = {}
) {
  const rdb = readDb(db);
  const pageSize = Math.max(1, Math.min(40, Number(limit) || DEFAULT_HISTORY_LIMIT));
  const fetchLimit = Math.min(300, Math.max(pageSize * 10 + 40, 80));
  const rawRows = ((await buildDrawingsKeysetStmt(rdb, { cursor, queryLimit: fetchLimit + 1 }).all()).results || []) as unknown as D1DrawingRow[];
  const hasMoreRows = rawRows.length > fetchLimit;
  const windowRows = hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows;
  const page = paginateDrawingsIntoRuns(windowRows, { pageSize, hasMoreRows });
  const runs = await attachPhrasesToRuns(page.runs, phraseDb);
  return {
    ok: true as const, runs, nextCursor: page.nextCursor, hasMore: page.hasMore,
    ...(!cursor ? {
      recentActivity: windowRows.slice(0, 30).map((d) => ({
        id: d.id, glyphId: d.glyph_id, char: d.char, region: d.region || 'other',
        contributorName: d.contributor_name || 'Anonymous', matchedOrder: d.matched_order || '', createdAt: d.created_at || null,
      })),
    } : {}),
  };
}

export function normalizeGlyphDrawingsRegion(raw: unknown): RegionId | null {
  const key = String(raw || '').trim().toLowerCase();
  if (!key || key === 'all') return null;
  if (key === 'tw_hk') return 'tw';
  return GLYPH_DRAWINGS_REGIONS.has(key as RegionId) ? (key as RegionId) : null;
}

function compactGlyphGalleryStrokes(raw: unknown): Stroke[] {
  if (!Array.isArray(raw)) return [];
  const out: Stroke[] = [];
  for (const stroke of raw) {
    if (out.length >= MAX_GLYPH_DRAWING_STROKES) break;
    if (!Array.isArray(stroke) || stroke.length === 0) continue;
    const pts: Point[] = [];
    for (const pt of stroke) {
      if (Array.isArray(pt) && pt.length >= 2) {
        const x = Number(pt[0]);
        const y = Number(pt[1]);
        if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y]);
      }
    }
    if (pts.length === 0) continue;
    out.push(simplify(pts, 12).map(([x, y]): Point => [Math.round(x), Math.round(y)]));
  }
  return out;
}

export async function queryGlyphDrawings(
  db: D1Database,
  glyphId: string,
  {
    cursor = null,
    region = null,
    limit = DEFAULT_GLYPH_DRAWINGS_LIMIT,
  }: { cursor?: DrawingsCursor | null; region?: string | null; limit?: number } = {}
): Promise<GlyphDrawingsResponse> {
  const rdb = readDb(db);
  const rawLimit = Number(limit);
  const pageSize = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(MAX_GLYPH_DRAWINGS_LIMIT, Math.trunc(rawLimit)))
    : DEFAULT_GLYPH_DRAWINGS_LIMIT;
  const cleanRegion = normalizeGlyphDrawingsRegion(region);
  const rawRows = (
    (
      await buildGlyphDrawingsKeysetStmt(rdb, {
        glyphId,
        region: cleanRegion,
        cursor,
        queryLimit: pageSize + 1,
      }).all()
    ).results || []
  ) as unknown as Array<Pick<D1DrawingRow, 'rowid' | 'id' | 'region' | 'strokes_json' | 'matched_order' | 'created_at'>>;

  const hasMore = rawRows.length > pageSize;
  const pageRows = hasMore ? rawRows.slice(0, pageSize) : rawRows;
  const lastRow = pageRows[pageRows.length - 1];
  const drawings: GlyphDrawingItem[] = [];

  for (const row of pageRows) {
    const strokes = compactGlyphGalleryStrokes(decodeStrokesPayload(row.strokes_json));
    if (strokes.length === 0) continue;
    drawings.push({
      id: row.id,
      region: normalizeRegionId(row.region),
      strokes,
      strokeCount: strokes.length,
      matchedOrder: row.matched_order || '',
      createdAt: row.created_at || null,
    });
  }

  return {
    ok: true,
    glyphId,
    region: cleanRegion,
    drawings,
    nextCursor: hasMore ? makeDrawingCursor(lastRow) : null,
    hasMore,
  };
}
