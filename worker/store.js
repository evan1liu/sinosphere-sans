import { ALGO_VERSION, POINTS, PULL, applyDrawingToGlyph, fitBox, parseOrderKey, recomputeGlyphFromDrawings, resample, simplify } from '../shared/averaging.js';

export const VALID_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const MAX_CAS_ATTEMPTS = 8;
const SELF_HEAL_MILESTONES = new Set([4, 8, 12, 16, 24, 36, 50]);
const shouldSelfHeal = (n) => SELF_HEAL_MILESTONES.has(n) || (n > 50 && n % 25 === 0);

export const sanitizeRegion = (region) => (VALID_REGIONS.has(region) ? region : 'other');

export function sanitizeAnonId(raw) {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned.length >= 6 ? cleaned : `guest_${Math.random().toString(36).slice(2, 12)}`;
}

export function safeJsonParse(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export function emptyGlyphState(meta, nowIso = null) {
  return {
    glyphId: meta.id,
    char: meta.char,
    drawingCount: 0,
    strokeCount: 0,
    dominantGroupKey: '0',
    groups: {},
    meanStrokes: [],
    consensusOrder: [],
    dominantShare: 100,
    orderVariants: {},
    orderTimeline: [],
    algoVersion: ALGO_VERSION,
    updatedAt: nowIso,
  };
}

export function toAtlasEntry(state) {
  const compactStrokes = (state.meanStrokes || []).map((s) =>
    s.map(([x, y]) => [Math.round(x), Math.round(y)])
  );
  const sc = state.strokeCount || compactStrokes.length;
  const vc = Object.keys(state.orderVariants || {}).filter((k) => !sc || parseOrderKey(k).length === sc).length;
  const v = Number(state.algoVersion) || 0;
  return {
    n: state.drawingCount,
    s: compactStrokes,
    o: state.consensusOrder,
    sh: state.dominantShare,
    vc,
    ...(v > 0 ? { v } : {}),
    u: state.updatedAt,
  };
}

export function toPublicGlyph(state) {
  const { groups: _omit, algoVersion: _v, orderVariants = {}, ...publicGlyph } = state;
  const sc = state.strokeCount || (state.meanStrokes || []).length;
  const filtered = Object.fromEntries(
    Object.entries(orderVariants).filter(([k]) => !sc || parseOrderKey(k).length === sc)
  );
  return { ...publicGlyph, orderVariants: filtered };
}

export function deserializeGlyphRow(row, meta) {
  const meanStrokes = safeJsonParse(row.mean_strokes_json, []);
  const consensusOrder = safeJsonParse(row.consensus_order_json, []);
  const atlas = safeJsonParse(row.atlas_json, null);
  return {
    glyphId: row.glyph_id || meta.id,
    char: row.char || meta.char,
    drawingCount: Number(row.drawing_count) || 0,
    strokeCount: Number(row.stroke_count) || meanStrokes.length,
    dominantGroupKey: row.dominant_group_key || String(meanStrokes.length),
    meanStrokes,
    groups: safeJsonParse(row.groups_json, {}),
    consensusOrder:
      Array.isArray(consensusOrder) && consensusOrder.length === meanStrokes.length
        ? consensusOrder
        : meanStrokes.map((_, i) => i),
    dominantShare: typeof row.dominant_share === 'number' ? row.dominant_share : 100,
    orderVariants: safeJsonParse(row.order_variants_json, {}),
    orderTimeline: safeJsonParse(row.order_timeline_json, []),
    algoVersion: Number(atlas?.v) || 0,
    updatedAt: row.updated_at || null,
  };
}

export function reconstructGroupsFromPublicGlyph(glyph) {
  if (glyph.groups && typeof glyph.groups === 'object' && Object.keys(glyph.groups).length > 0) {
    return glyph.groups;
  }
  const meanStrokes = Array.isArray(glyph.meanStrokes) ? glyph.meanStrokes : [];
  if (meanStrokes.length === 0) return {};
  const count = Math.max(1, Number(glyph.drawingCount) || 1);
  const weight = Math.round(((1 - Math.pow(1 - PULL, count)) / PULL) * 10000) / 10000;
  const resampled = fitBox(meanStrokes).map((s) => resample(s, POINTS));
  const key = glyph.dominantGroupKey || String(meanStrokes.length);
  return {
    [key]: {
      n: weight,
      sum: resampled.map((line) =>
        line.map(([x, y]) => [Math.round(x * weight * 10) / 10, Math.round(y * weight * 10) / 10])
      ),
    },
  };
}

function compactAtlasEntry(entry) {
  if (!entry || !Array.isArray(entry.s)) return entry;
  const { v: _v, ...rest } = entry;
  return {
    ...rest,
    s: entry.s.map((st) => simplify(st, 10).map(([x, y]) => [Math.round(x), Math.round(y)])),
  };
}

export async function queryAtlasBatch(db, ids = []) {
  const clean = Array.from(
    new Set(
      (Array.isArray(ids) ? ids : [])
        .map((id) => String(id || '').trim())
        .filter((id) => /^U\+[0-9A-F]{4,6}$/i.test(id))
    )
  ).slice(0, 240);
  if (clean.length === 0) return { ok: true, atlas: {} };

  const atlas = {};
  // SQLite/D1 safe bind chunking (<= 80 params per statement)
  const stmts = [];
  for (let i = 0; i < clean.length; i += 80) {
    const chunk = clean.slice(i, i + 80);
    const placeholders = chunk.map(() => '?').join(',');
    stmts.push(
      db.prepare(`SELECT glyph_id, atlas_json FROM glyphs WHERE glyph_id IN (${placeholders}) AND drawing_count > 0`).bind(...chunk)
    );
  }
  const batches = await db.batch(stmts);
  for (const res of batches) {
    for (const row of res.results || []) {
      const entry = compactAtlasEntry(safeJsonParse(row.atlas_json, null));
      if (entry) atlas[row.glyph_id] = entry;
    }
  }
  return { ok: true, atlas };
}

export async function queryStatsSummary(db) {
  const [statsRes, regionRes] = await db.batch([
    db.prepare('SELECT COALESCE(SUM(drawing_count), 0) AS total_drawings, COUNT(*) AS unique_drawn FROM glyphs WHERE drawing_count > 0'),
    db.prepare(
      'SELECT region, COUNT(*) AS people, COALESCE(SUM(drawing_count), 0) AS drawings FROM wall_credits WHERE drawing_count > 0 GROUP BY region'
    ),
  ]);
  const regionContributors = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  const regionDrawings = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  let totalContributors = 0;
  for (const r of regionRes.results || []) {
    const key = r.region === 'tw_hk' ? 'tw' : Object.hasOwn(regionContributors, r.region) ? r.region : 'other';
    const people = Number(r.people) || 0;
    regionContributors[key] += people;
    regionDrawings[key] += Number(r.drawings) || 0;
    totalContributors += people;
  }
  return {
    totalDrawings: Number(statsRes.results?.[0]?.total_drawings) || 0,
    totalContributors,
    uniqueDrawn: Number(statsRes.results?.[0]?.unique_drawn) || 0,
    regionContributors,
    regionDrawings,
  };
}

export async function queryBootstrapPayload(db) {
  const activeSinceIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const [countsRes, pinnedAtlasRes, topAtlasRes, regionRes, onlineRes, recentFeedRes] = await db.batch([
    db.prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0'),
    db.prepare(
      `SELECT glyph_id, atlas_json FROM glyphs
       WHERE glyph_id IN ('U+611B','U+6F22','U+5B57','U+5708','U+5171','U+66F8') AND drawing_count > 0`
    ),
    db.prepare(
      `SELECT glyph_id, atlas_json FROM glyphs WHERE drawing_count > 0
       ORDER BY drawing_count DESC
       LIMIT 72`
    ),
    db.prepare(
      'SELECT region, COUNT(*) AS people, COALESCE(SUM(drawing_count), 0) AS drawings FROM wall_credits WHERE drawing_count > 0 GROUP BY region'
    ),
    db.prepare('SELECT COUNT(*) AS online_now FROM wall_credits WHERE drawing_count > 0 AND updated_at >= ?').bind(activeSinceIso),
    db.prepare(
      `SELECT id, glyph_id, char, region, created_at FROM drawings
       WHERE owner_id != 'migrated'
       ORDER BY created_at DESC LIMIT 12`
    ),
  ]);

  const counts = {};
  let totalDrawings = 0;
  let uniqueDrawn = 0;
  for (const row of countsRes.results || []) {
    const n = Number(row.drawing_count) || 0;
    if (n > 0) {
      counts[row.glyph_id] = n;
      totalDrawings += n;
      uniqueDrawn++;
    }
  }
  const latestUpdated = recentFeedRes?.results?.[0]?.created_at || null;

  const atlas = {};
  for (const row of [...(pinnedAtlasRes.results || []), ...(topAtlasRes.results || [])]) {
    if (atlas[row.glyph_id]) continue;
    const entry = compactAtlasEntry(safeJsonParse(row.atlas_json, null));
    if (entry) atlas[row.glyph_id] = entry;
  }

  const regionContributors = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  const regionDrawings = { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 };
  let totalContributors = 0;
  for (const r of regionRes.results || []) {
    const key = r.region === 'tw_hk' ? 'tw' : Object.hasOwn(regionContributors, r.region) ? r.region : 'other';
    const people = Number(r.people) || 0;
    regionContributors[key] += people;
    regionDrawings[key] += Number(r.drawings) || 0;
    totalContributors += people;
  }

  const onlineNow = Number(onlineRes?.results?.[0]?.online_now) || 0;

  return {
    ok: true,
    stats: {
      totalDrawings,
      totalContributors,
      uniqueDrawn,
      onlineNow,
      regionContributors,
      regionDrawings,
      updatedAt: latestUpdated || new Date().toISOString(),
    },
    counts,
    atlas,
    recentFeed: (recentFeedRes?.results || []).map((r) => ({
      id: r.id,
      glyphId: r.glyph_id,
      char: r.char,
      region: r.region === 'tw_hk' ? 'tw' : r.region || 'other',
      createdAt: r.created_at || null,
    })),
    wallCredits: [],
  };
}

const SESSION_GAP_MS = 15 * 60 * 1000;
const DEFAULT_HISTORY_LIMIT = 25;
const DEFAULT_CONTRIBUTORS_LIMIT = 50;
const DEFAULT_CONTRIBUTOR_RUNS_LIMIT = 20;
const DRAWING_COLS = 'rowid, id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at';
const CREDIT_COLS = 'id, display_name, is_anonymous, region, drawing_count, updated_at';
const RANK_ORDER = 'ORDER BY drawing_count DESC, updated_at DESC, id ASC';

export function encodeCursor(payload) {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeCursor(raw) {
  if (!raw || typeof raw !== 'string' || raw.length > 512) return null;
  try {
    const b64 = raw.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 ? '='.repeat(4 - (b64.length % 4)) : '';
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function parseDrawingsCursor(raw) {
  const obj = decodeCursor(raw);
  if (!obj) return null;
  const t = typeof obj.t === 'string' ? obj.t.trim() : '';
  const r = Number(obj.r);
  if (!t || t.length > 48 || !Number.isSafeInteger(r) || r <= 0) return null;
  return { t, r };
}

export function parseContributorsCursor(raw) {
  const obj = decodeCursor(raw);
  if (!obj) return null;
  const c = Number(obj.c);
  const u = typeof obj.u === 'string' ? obj.u : '';
  const i = typeof obj.i === 'string' ? obj.i.trim() : '';
  const r = Number(obj.r);
  if (!Number.isSafeInteger(c) || c <= 0 || u.length > 48 || !i || i.length > 64 || !Number.isSafeInteger(r) || r <= 0) {
    return null;
  }
  return { c, u, i, r };
}

const makeDrawingCursor = (row) =>
  row && row.created_at && Number.isSafeInteger(Number(row.rowid)) && Number(row.rowid) > 0
    ? encodeCursor({ t: row.created_at, r: Number(row.rowid) })
    : null;

function buildDrawingsKeysetStmt(db, { ownerId = null, cursor = null, queryLimit }) {
  const ord = 'ORDER BY created_at DESC, rowid ASC';
  if (ownerId) {
    if (!cursor) {
      return db.prepare(`SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 ${ord} LIMIT ?2`).bind(ownerId, queryLimit);
    }
    return db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 AND created_at = ?2 AND rowid > ?3 ${ord} LIMIT ?4)
           UNION ALL
           SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id = ?1 AND created_at < ?2 ${ord} LIMIT ?4)
         ) ${ord} LIMIT ?4`
      )
      .bind(ownerId, cursor.t, cursor.r, queryLimit);
  }
  if (!cursor) {
    return db.prepare(`SELECT ${DRAWING_COLS} FROM drawings WHERE owner_id != 'migrated' ${ord} LIMIT ?1`).bind(queryLimit);
  }
  return db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE created_at = ?1 AND rowid > ?2 AND owner_id != 'migrated' ${ord} LIMIT ?3)
         UNION ALL
         SELECT * FROM (SELECT ${DRAWING_COLS} FROM drawings WHERE created_at < ?1 AND owner_id != 'migrated' ${ord} LIMIT ?3)
       ) ${ord} LIMIT ?3`
    )
    .bind(cursor.t, cursor.r, queryLimit);
}

function compactStrokesForFeed(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  return strokes.slice(0, 24).map((s) => {
    const simp = simplify(s, 14);
    return simp.map(([x, y]) => [Math.round(x), Math.round(y)]);
  });
}

function buildRunsWithBounds(rows) {
  // Rows arrive newest-first (0 = newest, rows.length - 1 = oldest); walk oldest -> newest
  // to cluster sessions while recording each run's [minIdx, maxIdx] span in `rows`.
  const bySession = new Map();
  const anonOpenByOwner = new Map();
  const allRuns = [];

  const toItem = (d) => ({
    id: d.id,
    glyphId: d.glyph_id,
    char: d.char,
    strokes: compactStrokesForFeed(safeJsonParse(d.strokes_json, [])),
    matchedOrder: d.matched_order || '',
    createdAt: d.created_at || null,
  });

  for (let idx = rows.length - 1; idx >= 0; idx--) {
    const d = rows[idx];
    if (d.owner_id === 'migrated') continue;
    const ts = Date.parse(d.created_at || '') || 0;
    const name = d.contributor_name && d.contributor_name !== 'Anonymous' ? d.contributor_name : '';
    const sid = d.session_id && String(d.session_id).trim();
    let run = null;

    if (sid) {
      run = bySession.get(sid);
      if (!run) {
        run = { id: sid, ownerId: d.owner_id, region: d.region || 'other', contributorName: name, startedAt: d.created_at, endedAt: d.created_at, lastTs: ts, minIdx: idx, maxIdx: idx, items: [] };
        bySession.set(sid, run);
        allRuns.push(run);
      }
    } else {
      const open = anonOpenByOwner.get(d.owner_id);
      if (open && open.items.length < 10 && Math.abs(ts - open.lastTs) <= SESSION_GAP_MS) {
        run = open;
      } else {
        run = { id: `run_${d.id}`, ownerId: d.owner_id, region: d.region || 'other', contributorName: name, startedAt: d.created_at, endedAt: d.created_at, lastTs: ts, minIdx: idx, maxIdx: idx, items: [] };
        anonOpenByOwner.set(d.owner_id, run);
        allRuns.push(run);
      }
    }

    if (idx < run.minIdx) run.minIdx = idx;
    if (idx > run.maxIdx) run.maxIdx = idx;
    if (name && !run.contributorName) run.contributorName = name;
    if (d.region && d.region !== 'other') run.region = d.region;
    if (d.created_at && (!run.endedAt || d.created_at > run.endedAt)) run.endedAt = d.created_at;
    if (ts > run.lastTs) run.lastTs = ts;
    if (run.items.length < 10) run.items.push(toItem(d));
  }

  allRuns.sort((a, b) => {
    const ae = String(a.endedAt || '');
    const be = String(b.endedAt || '');
    return be > ae ? 1 : be < ae ? -1 : a.minIdx - b.minIdx;
  });
  return allRuns;
}

const finalizeRun = ({ lastTs: _ts, minIdx: _min, maxIdx: _max, ...r }) => ({ ...r, charCount: r.items.length });

export function groupDrawingsIntoRuns(rows, maxRuns = 30) {
  return buildRunsWithBounds(rows).slice(0, maxRuns).map(finalizeRun);
}

/** Partition a newest-first drawing window into complete runs at a clean row boundary. */
export function paginateDrawingsIntoRuns(rows, { pageSize = DEFAULT_HISTORY_LIMIT, hasMoreRows = false } = {}) {
  const M = rows.length;
  if (M === 0) return { runs: [], hasMore: false, nextCursor: null };
  const allRuns = buildRunsWithBounds(rows);
  if (allRuns.length === 0) {
    return { runs: [], hasMore: Boolean(hasMoreRows), nextCursor: hasMoreRows ? makeDrawingCursor(rows[M - 1]) : null };
  }
  if (!hasMoreRows && allRuns.length <= pageSize) {
    return { runs: allRuns.map(finalizeRun), hasMore: false, nextCursor: null };
  }

  const n = allRuns.length;
  const prefixMax = new Array(n + 1).fill(-1);
  for (let i = 0; i < n; i++) prefixMax[i + 1] = Math.max(prefixMax[i], allRuns[i].maxIdx);
  const suffixMin = new Array(n + 1).fill(M);
  for (let i = n - 1; i >= 0; i--) suffixMin[i] = Math.min(suffixMin[i + 1], allRuns[i].minIdx);

  let bestBelow = 0;
  let bestAbove = 0;
  const maxCleanAbove = Math.min(n - 1, pageSize + 8);
  for (let p = 1; p < n; p++) {
    if (prefixMax[p] < suffixMin[p]) {
      if (p <= pageSize) bestBelow = p;
      else if (!bestAbove && p <= maxCleanAbove) bestAbove = p;
    }
  }
  const chosenP =
    bestBelow >= Math.max(1, Math.floor(pageSize * 0.6)) ? bestBelow : bestAbove || bestBelow;

  if (chosenP > 0) {
    const cutRows = prefixMax[chosenP] + 1;
    return { runs: allRuns.slice(0, chosenP).map(finalizeRun), hasMore: true, nextCursor: makeDrawingCursor(rows[cutRows - 1]) };
  }
  if (n > 1) {
    let cutRows = allRuns[Math.min(pageSize, n - 1)].minIdx;
    if (cutRows < 1 || cutRows >= M) cutRows = Math.min(M - 1, Math.max(1, Math.floor(M * 0.75)));
    return {
      runs: buildRunsWithBounds(rows.slice(0, cutRows)).map(finalizeRun),
      hasMore: true,
      nextCursor: makeDrawingCursor(rows[cutRows - 1]),
    };
  }
  return { runs: allRuns.map(finalizeRun), hasMore: Boolean(hasMoreRows), nextCursor: hasMoreRows ? makeDrawingCursor(rows[M - 1]) : null };
}

const AHEAD_WHERE_SQL = `WHERE drawing_count > ?1
   OR (drawing_count = ?1 AND updated_at > ?2)
   OR (drawing_count = ?1 AND updated_at = ?2 AND id < ?3)`;

export async function queryTopContributors(db, optsOrLimit = {}) {
  const opts = typeof optsOrLimit === 'number' ? { limit: optsOrLimit } : optsOrLimit || {};
  const limit = Math.max(1, Math.min(100, Number(opts.limit) || DEFAULT_CONTRIBUTORS_LIMIT));
  const cursor = opts.cursor || null;
  const fetchCount = limit + 1;

  const listStmt = cursor
    ? db
        .prepare(
          `SELECT * FROM (
             SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count = ?1 AND updated_at = ?2 AND id > ?3 ${RANK_ORDER} LIMIT ?4)
             UNION ALL
             SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count = ?1 AND updated_at < ?2 ${RANK_ORDER} LIMIT ?4)
             UNION ALL
             SELECT * FROM (SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count > 0 AND drawing_count < ?1 ${RANK_ORDER} LIMIT ?4)
           ) ${RANK_ORDER} LIMIT ?4`
        )
        .bind(cursor.c, cursor.u, cursor.i, fetchCount)
    : db.prepare(`SELECT ${CREDIT_COLS} FROM wall_credits WHERE drawing_count > 0 ${RANK_ORDER} LIMIT ?1`).bind(fetchCount);

  const [creditsRes, totalRes] = await db.batch([
    listStmt,
    db.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);

  const rawRows = creditsRes.results || [];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const startRank = cursor ? cursor.r + 1 : 1;
  const contributors = pageRows.map((r, idx) => ({
    rank: startRank + idx,
    id: r.id,
    displayName: r.is_anonymous ? '' : r.display_name || '',
    isAnonymous: Boolean(r.is_anonymous),
    region: r.region === 'tw_hk' ? 'tw' : r.region || 'other',
    drawingCount: Number(r.drawing_count) || 0,
    recordedCount: Number(r.drawing_count) || 0,
    updatedAt: r.updated_at || null,
  }));
  const last = contributors[contributors.length - 1];
  return {
    ok: true,
    contributors,
    totalContributors: Number(totalRes.results?.[0]?.total) || contributors.length,
    nextCursor: hasMore && last ? encodeCursor({ c: last.drawingCount, u: last.updatedAt || '', i: last.id, r: last.rank }) : null,
    hasMore,
  };
}

export async function queryContributorRank(db, ownerId) {
  const [creditRes, totalRes] = await db.batch([
    db
      .prepare(
        'SELECT id, display_name, is_anonymous, region, drawing_count, updated_at FROM wall_credits WHERE id = ?'
      )
      .bind(ownerId),
    db.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);

  const c = creditRes.results?.[0];
  const totalRanked = Number(totalRes.results?.[0]?.total) || 0;
  const myCount = Number(c?.drawing_count) || 0;

  if (!c || myCount <= 0) {
    return {
      ok: true,
      ranked: false,
      rank: null,
      totalRanked,
      drawingCount: 0,
      drawingsToNextRank: null,
      contributor: null,
    };
  }

  const myUpdatedAt = c.updated_at || '';
  const [aheadRes, nextRes] = await db.batch([
    db
      .prepare(`SELECT COUNT(*) AS ahead FROM wall_credits ${AHEAD_WHERE_SQL}`)
      .bind(myCount, myUpdatedAt, c.id),
    db
      .prepare(
        `SELECT drawing_count
         FROM wall_credits
         ${AHEAD_WHERE_SQL}
         ORDER BY drawing_count ASC, updated_at ASC, id DESC
         LIMIT 1`
      )
      .bind(myCount, myUpdatedAt, c.id),
  ]);

  const ahead = Number(aheadRes.results?.[0]?.ahead) || 0;
  const rank = ahead + 1;
  const aheadRow = nextRes.results?.[0];
  const drawingsToNextRank =
    rank === 1 || !aheadRow ? null : Math.max(1, (Number(aheadRow.drawing_count) || 0) - myCount);

  return {
    ok: true,
    ranked: true,
    rank,
    totalRanked,
    drawingCount: myCount,
    drawingsToNextRank,
    contributor: {
      rank,
      id: c.id,
      displayName: c.is_anonymous ? '' : c.display_name || '',
      isAnonymous: Boolean(c.is_anonymous),
      region: c.region === 'tw_hk' ? 'tw' : c.region || 'other',
      drawingCount: myCount,
      updatedAt: c.updated_at || null,
    },
  };
}

export async function queryContributorRuns(db, ownerId, { cursor = null, limit = DEFAULT_CONTRIBUTOR_RUNS_LIMIT } = {}) {
  const pageSize = Math.max(1, Math.min(40, Number(limit) || DEFAULT_CONTRIBUTOR_RUNS_LIMIT));
  const fetchLimit = Math.min(260, Math.max(pageSize * 10 + 30, 60));
  const drawingsStmt = buildDrawingsKeysetStmt(db, { ownerId, cursor, queryLimit: fetchLimit + 1 });

  if (cursor) {
    const rawRows = (await drawingsStmt.all()).results || [];
    const hasMoreRows = rawRows.length > fetchLimit;
    const page = paginateDrawingsIntoRuns(hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows, { pageSize, hasMoreRows });
    return { ok: true, runs: page.runs, nextCursor: page.nextCursor, hasMore: page.hasMore };
  }

  const [creditRow, drawingsRes, totalRes] = await db.batch([
    db.prepare(`SELECT ${CREDIT_COLS} FROM wall_credits WHERE id = ?`).bind(ownerId),
    drawingsStmt,
    db.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);

  const c = creditRow.results?.[0];
  const rawRows = drawingsRes.results || [];
  if (!c && rawRows.length === 0) return null;

  const totalRanked = Number(totalRes.results?.[0]?.total) || 0;
  const creditCount = Number(c?.drawing_count) || 0;
  let rank = null;
  if (c && creditCount > 0) {
    const aheadRow = await db.prepare(`SELECT COUNT(*) AS ahead FROM wall_credits ${AHEAD_WHERE_SQL}`).bind(creditCount, c.updated_at || '', c.id).first();
    rank = (Number(aheadRow?.ahead) || 0) + 1;
  }

  const hasMoreRows = rawRows.length > fetchLimit;
  const windowRows = hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows;
  const page = paginateDrawingsIntoRuns(windowRows, { pageSize, hasMoreRows });
  const first = windowRows[0];
  return {
    ok: true,
    contributor: {
      rank,
      totalRanked,
      id: ownerId,
      displayName: c ? (c.is_anonymous ? '' : c.display_name || '') : '',
      isAnonymous: c ? Boolean(c.is_anonymous) : true,
      region: (c?.region === 'tw_hk' ? 'tw' : c?.region) || first?.region || 'other',
      drawingCount: creditCount || windowRows.length,
      recordedCount: windowRows.length,
      updatedAt: c?.updated_at || first?.created_at || null,
    },
    runs: page.runs,
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
  };
}

export async function queryFontPack(db) {
  const res = await db
    .prepare('SELECT glyph_id, char, atlas_json FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC')
    .all();
  const glyphs = [];
  for (const row of res.results || []) {
    const entry = compactAtlasEntry(safeJsonParse(row.atlas_json, null));
    if (entry?.s?.length > 0 && row.char) {
      glyphs.push({ id: row.glyph_id, c: row.char, s: entry.s });
    }
  }
  return { ok: true, count: glyphs.length, glyphs };
}

export async function queryHistoryPayload(db, { cursor = null, limit = DEFAULT_HISTORY_LIMIT } = {}) {
  const pageSize = Math.max(1, Math.min(40, Number(limit) || DEFAULT_HISTORY_LIMIT));
  const fetchLimit = Math.min(300, Math.max(pageSize * 10 + 40, 80));
  const rawRows = (await buildDrawingsKeysetStmt(db, { cursor, queryLimit: fetchLimit + 1 }).all()).results || [];
  const hasMoreRows = rawRows.length > fetchLimit;
  const windowRows = hasMoreRows ? rawRows.slice(0, fetchLimit) : rawRows;
  const page = paginateDrawingsIntoRuns(windowRows, { pageSize, hasMoreRows });

  const payload = { ok: true, runs: page.runs, nextCursor: page.nextCursor, hasMore: page.hasMore };
  if (!cursor) {
    payload.recentActivity = windowRows.slice(0, 30).map((d) => ({
      id: d.id,
      glyphId: d.glyph_id,
      char: d.char,
      region: d.region || 'other',
      contributorName: d.contributor_name || 'Anonymous',
      matchedOrder: d.matched_order || '',
      createdAt: d.created_at || null,
    }));
  }
  return payload;
}

function buildGlyphRowValues(state, atlasEntry, nowIso) {
  return [
    state.char,
    state.drawingCount,
    state.strokeCount,
    state.dominantGroupKey || String(state.strokeCount || 0),
    JSON.stringify(state.meanStrokes || []),
    JSON.stringify(state.groups || {}),
    JSON.stringify(state.consensusOrder || []),
    typeof state.dominantShare === 'number' ? state.dominantShare : 100,
    JSON.stringify(state.orderVariants || {}),
    JSON.stringify(state.orderTimeline || []),
    JSON.stringify(atlasEntry),
    state.updatedAt || nowIso,
  ];
}

export async function persistHealedGlyph(db, state, expectedVersion) {
  const nowIso = state.updatedAt || new Date().toISOString();
  const atlasEntry = toAtlasEntry(state);
  const vals = buildGlyphRowValues(state, atlasEntry, nowIso);
  const writeRes = await db
    .prepare(
      `UPDATE glyphs SET char = ?, drawing_count = MAX(drawing_count, ?), stroke_count = ?, dominant_group_key = ?,
        mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
        order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
        version = version + 1 WHERE glyph_id = ? AND version = ?`
    )
    .bind(...vals, state.glyphId, Number(expectedVersion) || 0)
    .run();
  return (writeRes?.meta?.changes || 0) === 1;
}

export async function applyDrawingWithCas(db, meta, strokes, { region, nowIso, ownerId = null, sessionId = null }) {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const existingRow = await db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first();
    const currentState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, null);
    const applied = applyDrawingToGlyph(currentState, strokes, { region, nowIso });
    if (!applied.accepted) return { accepted: false, reason: applied.reason };

    let nextState = applied.state;
    const needsHeal =
      shouldSelfHeal(nextState.drawingCount) ||
      (nextState.drawingCount >= 3 && (currentState.algoVersion || 0) < ALGO_VERSION);
    if (needsHeal) {
      const rawRes = await db
        .prepare(
          `SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           ORDER BY created_at DESC LIMIT 200`
        )
        .bind(meta.id)
        .all();
      const rawRows = rawRes?.results || [];
      const combinedCount = rawRows.length + 1;
      // Only consolidate when raw history covers a meaningful share of drawings
      if (combinedCount >= 3 && combinedCount >= Math.min(20, Math.ceil(nextState.drawingCount * 0.5))) {
        const combined = [
          ...rawRows.reverse(),
          { ownerId, sessionId, region, strokes: applied.summary.drawnNormalized, createdAt: nowIso },
        ];
        const healed = recomputeGlyphFromDrawings(meta, combined, { drawingCount: nextState.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
          nextState = healed;
        }
      }
    }
    const atlasEntry = toAtlasEntry(nextState);
    const vals = buildGlyphRowValues(nextState, atlasEntry, nowIso);

    const writeRes = !existingRow
      ? await db
          .prepare(
            `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
              mean_strokes_json, groups_json, consensus_order_json, dominant_share,
              order_variants_json, order_timeline_json, atlas_json, version, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(glyph_id) DO NOTHING`
          )
          .bind(meta.id, ...vals)
          .run()
      : await db
          .prepare(
            `UPDATE glyphs SET char = ?, drawing_count = ?, stroke_count = ?, dominant_group_key = ?,
              mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
              order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
              version = version + 1 WHERE glyph_id = ? AND version = ?`
          )
          .bind(...vals, meta.id, Number(existingRow.version) || 0)
          .run();

    if ((writeRes?.meta?.changes || 0) === 1) {
      return { accepted: true, nextState, atlasEntry, summary: applied.summary };
    }
    await new Promise((r) => setTimeout(r, 10 + Math.floor(Math.random() * 25)));
  }
  throw new Error('High contention saving glyph; please retry.');
}
