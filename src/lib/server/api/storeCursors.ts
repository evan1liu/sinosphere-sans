import { simplify } from '$lib/domain/averaging';
import { decodeStrokesPayload } from '$lib/domain/strokeCodec';
import type { DrawingRun, Point, RegionId, Stroke } from '$lib/types';
import type { D1Database, D1DrawingRow, D1PreparedStatement } from './d1Types';

const SESSION_GAP_MS = 15 * 60 * 1000;
const DRAWING_COLS = 'rowid, id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at';
const GLYPH_GALLERY_COLS = 'rowid, id, region, strokes_json, matched_order, created_at';

export interface DrawingsCursor { t: string; r: number }
export interface ContributorsCursor { c: number; u: string; i: string; r: number }

export function encodeCursor(payload: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string' || raw.length > 512) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch { return null; }
}

export function parseDrawingsCursor(raw: unknown): DrawingsCursor | null {
  const obj = decodeCursor(raw);
  if (!obj) return null;
  const t = typeof obj.t === 'string' ? obj.t.trim() : '';
  const r = Number(obj.r);
  if (!t || t.length > 48 || !Number.isSafeInteger(r) || r <= 0) return null;
  return { t, r };
}

export function parseContributorsCursor(raw: unknown): ContributorsCursor | null {
  const obj = decodeCursor(raw);
  if (!obj) return null;
  const c = Number(obj.c), u = typeof obj.u === 'string' ? obj.u : '', i = typeof obj.i === 'string' ? obj.i.trim() : '', r = Number(obj.r);
  if (!Number.isSafeInteger(c) || c <= 0 || u.length > 48 || !i || i.length > 64 || !Number.isSafeInteger(r) || r <= 0) return null;
  return { c, u, i, r };
}

export const makeDrawingCursor = (row: Pick<D1DrawingRow, 'rowid' | 'created_at'> | undefined): string | null =>
  row?.created_at && Number.isSafeInteger(Number(row.rowid)) && Number(row.rowid) > 0
    ? encodeCursor({ t: row.created_at, r: Number(row.rowid) })
    : null;

export function buildGlyphDrawingsKeysetStmt(
  db: D1Database,
  {
    glyphId,
    region = null,
    cursor = null,
    queryLimit,
  }: {
    glyphId: string;
    region?: RegionId | null;
    cursor?: DrawingsCursor | null;
    queryLimit: number;
  }
): D1PreparedStatement {
  const ord = 'ORDER BY created_at DESC, rowid ASC';
  const nonEmptyStrokes = `(stroke_count > 0 OR (stroke_count IS NULL AND strokes_json != '[]' AND length(strokes_json) > 3))`;

  if (!cursor) {
    if (!region) {
      return db
        .prepare(`SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND ${nonEmptyStrokes} ${ord} LIMIT ?2`)
        .bind(glyphId, queryLimit);
    }
    if (region === 'tw') {
      return db
        .prepare(
          `SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND region IN ('tw', 'tw_hk') AND ${nonEmptyStrokes} ${ord} LIMIT ?2`
        )
        .bind(glyphId, queryLimit);
    }
    return db
      .prepare(
        `SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND region = ?2 AND ${nonEmptyStrokes} ${ord} LIMIT ?3`
      )
      .bind(glyphId, region, queryLimit);
  }

  if (!region) {
    return db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at = ?2 AND rowid > ?3 AND ${nonEmptyStrokes} ${ord} LIMIT ?4)
           UNION ALL
           SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at < ?2 AND ${nonEmptyStrokes} ${ord} LIMIT ?4)
         ) ${ord} LIMIT ?4`
      )
      .bind(glyphId, cursor.t, cursor.r, queryLimit);
  }

  if (region === 'tw') {
    return db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at = ?2 AND rowid > ?3 AND region IN ('tw', 'tw_hk') AND ${nonEmptyStrokes} ${ord} LIMIT ?4)
           UNION ALL
           SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at < ?2 AND region IN ('tw', 'tw_hk') AND ${nonEmptyStrokes} ${ord} LIMIT ?4)
         ) ${ord} LIMIT ?4`
      )
      .bind(glyphId, cursor.t, cursor.r, queryLimit);
  }

  return db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at = ?2 AND rowid > ?3 AND region = ?4 AND ${nonEmptyStrokes} ${ord} LIMIT ?5)
         UNION ALL
         SELECT * FROM (SELECT ${GLYPH_GALLERY_COLS} FROM drawings WHERE glyph_id = ?1 AND created_at < ?2 AND region = ?4 AND ${nonEmptyStrokes} ${ord} LIMIT ?5)
       ) ${ord} LIMIT ?5`
    )
    .bind(glyphId, cursor.t, cursor.r, region, queryLimit);
}

export function buildDrawingsKeysetStmt(
  db: D1Database,
  { ownerId = null, cursor = null, queryLimit }: { ownerId?: string | null; cursor?: DrawingsCursor | null; queryLimit: number }
): D1PreparedStatement {
  const ord = 'ORDER BY created_at DESC, rowid ASC';
  if (ownerId) {
    if (!cursor) return db.prepare(`SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 ${ord} LIMIT ?2`).bind(ownerId, queryLimit);
    return db.prepare(
      `SELECT * FROM (
         SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 AND created_at = ?2 AND rowid > ?3 ${ord} LIMIT ?4)
         UNION ALL
         SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 AND created_at < ?2 ${ord} LIMIT ?4)
       ) ${ord} LIMIT ?4`
    ).bind(ownerId, cursor.t, cursor.r, queryLimit);
  }
  if (!cursor) return db.prepare(`SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id != 'migrated' ${ord} LIMIT ?1`).bind(queryLimit);
  return db.prepare(
    `SELECT * FROM (
       SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE created_at = ?1 AND rowid > ?2 AND owner_id != 'migrated' ${ord} LIMIT ?3)
       UNION ALL
       SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE created_at < ?1 AND owner_id != 'migrated' ${ord} LIMIT ?3)
     ) ${ord} LIMIT ?3`
  ).bind(cursor.t, cursor.r, queryLimit);
}

const compactStrokesForFeed = (strokes: Stroke[]): Stroke[] =>
  Array.isArray(strokes) ? strokes.slice(0, 24).map((s) => simplify(s, 14).map(([x, y]): Point => [Math.round(x), Math.round(y)])) : [];

interface BoundedRun {
  id: string; ownerId: string; region: string; contributorName: string;
  startedAt: string | null; endedAt: string | null; lastTs: number; minIdx: number; maxIdx: number;
  items: Array<{ id: string; glyphId: string; char: string; strokes: Stroke[]; matchedOrder: string; createdAt: string | null }>;
}

function buildRunsWithBounds(rows: D1DrawingRow[]): BoundedRun[] {
  const bySession = new Map<string, BoundedRun>();
  const anonOpenByOwner = new Map<string, BoundedRun>();
  const allRuns: BoundedRun[] = [];
  for (let idx = rows.length - 1; idx >= 0; idx--) {
    const d = rows[idx];
    if (d.owner_id === 'migrated') continue;
    const ts = Date.parse(d.created_at || '') || 0;
    const name = d.contributor_name && d.contributor_name !== 'Anonymous' ? d.contributor_name : '';
    const sid = d.session_id && String(d.session_id).trim();
    let run: BoundedRun | undefined;
    if (sid) {
      run = bySession.get(sid);
      if (!run) {
        run = { id: sid, ownerId: d.owner_id, region: d.region || 'other', contributorName: name, startedAt: d.created_at || null, endedAt: d.created_at || null, lastTs: ts, minIdx: idx, maxIdx: idx, items: [] };
        bySession.set(sid, run); allRuns.push(run);
      }
    } else {
      const open = anonOpenByOwner.get(d.owner_id);
      if (open && open.items.length < 10 && Math.abs(ts - open.lastTs) <= SESSION_GAP_MS) {
        run = open;
      } else {
        run = { id: `run_${d.id}`, ownerId: d.owner_id, region: d.region || 'other', contributorName: name, startedAt: d.created_at || null, endedAt: d.created_at || null, lastTs: ts, minIdx: idx, maxIdx: idx, items: [] };
        anonOpenByOwner.set(d.owner_id, run); allRuns.push(run);
      }
    }
    if (idx < run.minIdx) run.minIdx = idx;
    if (idx > run.maxIdx) run.maxIdx = idx;
    if (name && !run.contributorName) run.contributorName = name;
    if (d.region && d.region !== 'other') run.region = d.region;
    if (d.created_at && (!run.endedAt || d.created_at > run.endedAt)) run.endedAt = d.created_at;
    if (ts > run.lastTs) run.lastTs = ts;
    if (run.items.length < 10) {
      run.items.push({ id: d.id, glyphId: d.glyph_id, char: d.char, strokes: compactStrokesForFeed(decodeStrokesPayload(d.strokes_json)), matchedOrder: d.matched_order || '', createdAt: d.created_at || null });
    }
  }
  allRuns.sort((a, b) => {
    const ae = String(a.endedAt || ''), be = String(b.endedAt || '');
    return be > ae ? 1 : be < ae ? -1 : a.minIdx - b.minIdx;
  });
  return allRuns;
}

const finalizeRun = ({ lastTs: _t, minIdx: _mn, maxIdx: _mx, ...r }: BoundedRun): DrawingRun => ({ ...r, charCount: r.items.length });

export function groupDrawingsIntoRuns(rows: D1DrawingRow[], maxRuns = 30): DrawingRun[] {
  return buildRunsWithBounds(rows).slice(0, maxRuns).map(finalizeRun);
}

export function paginateDrawingsIntoRuns(
  rows: D1DrawingRow[],
  { pageSize = 25, hasMoreRows = false }: { pageSize?: number; hasMoreRows?: boolean } = {}
): { runs: DrawingRun[]; hasMore: boolean; nextCursor: string | null } {
  const M = rows.length;
  if (M === 0) return { runs: [], hasMore: false, nextCursor: null };
  const allRuns = buildRunsWithBounds(rows);
  if (allRuns.length === 0) return { runs: [], hasMore: Boolean(hasMoreRows), nextCursor: hasMoreRows ? makeDrawingCursor(rows[M - 1]) : null };
  if (!hasMoreRows && allRuns.length <= pageSize) return { runs: allRuns.map(finalizeRun), hasMore: false, nextCursor: null };

  const n = allRuns.length;
  const prefixMax = new Array<number>(n + 1).fill(-1);
  for (let i = 0; i < n; i++) prefixMax[i + 1] = Math.max(prefixMax[i], allRuns[i].maxIdx);
  const suffixMin = new Array<number>(n + 1).fill(M);
  for (let i = n - 1; i >= 0; i--) suffixMin[i] = Math.min(suffixMin[i + 1], allRuns[i].minIdx);

  let bestBelow = 0, bestAbove = 0;
  const maxCleanAbove = Math.min(n - 1, pageSize + 8);
  for (let p = 1; p < n; p++) {
    if (prefixMax[p] < suffixMin[p]) {
      if (p <= pageSize) bestBelow = p;
      else if (!bestAbove && p <= maxCleanAbove) bestAbove = p;
    }
  }
  const chosenP = bestBelow >= Math.max(1, Math.floor(pageSize * 0.6)) ? bestBelow : bestAbove || bestBelow;
  if (chosenP > 0) return { runs: allRuns.slice(0, chosenP).map(finalizeRun), hasMore: true, nextCursor: makeDrawingCursor(rows[prefixMax[chosenP]]) };
  if (n > 1) {
    let cutRows = allRuns[Math.min(pageSize, n - 1)].minIdx;
    if (cutRows < 1 || cutRows >= M) cutRows = Math.min(M - 1, Math.max(1, Math.floor(M * 0.75)));
    return { runs: buildRunsWithBounds(rows.slice(0, cutRows)).map(finalizeRun), hasMore: true, nextCursor: makeDrawingCursor(rows[cutRows - 1]) };
  }
  return { runs: allRuns.map(finalizeRun), hasMore: Boolean(hasMoreRows), nextCursor: hasMoreRows ? makeDrawingCursor(rows[M - 1]) : null };
}
