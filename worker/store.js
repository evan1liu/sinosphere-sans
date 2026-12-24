import { POINTS, PULL, applyDrawingToGlyph, fitBox, parseOrderKey, recomputeGlyphFromDrawings, resample, simplify } from '../shared/averaging.js';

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
    updatedAt: nowIso,
  };
}

export function toAtlasEntry(state) {
  const compactStrokes = (state.meanStrokes || []).map((s) =>
    s.map(([x, y]) => [Math.round(x), Math.round(y)])
  );
  const sc = state.strokeCount || compactStrokes.length;
  const vc = Object.keys(state.orderVariants || {}).filter((k) => !sc || parseOrderKey(k).length === sc).length;
  return {
    n: state.drawingCount,
    s: compactStrokes,
    o: state.consensusOrder,
    sh: state.dominantShare,
    vc,
    u: state.updatedAt,
  };
}

export function toPublicGlyph(state) {
  const { groups: _omit, orderVariants = {}, ...publicGlyph } = state;
  const sc = state.strokeCount || (state.meanStrokes || []).length;
  const filtered = Object.fromEntries(
    Object.entries(orderVariants).filter(([k]) => !sc || parseOrderKey(k).length === sc)
  );
  return { ...publicGlyph, orderVariants: filtered };
}

export function deserializeGlyphRow(row, meta) {
  const meanStrokes = safeJsonParse(row.mean_strokes_json, []);
  const consensusOrder = safeJsonParse(row.consensus_order_json, []);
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
  return {
    ...entry,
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
    db.prepare('SELECT COALESCE(SUM(drawing_count), 0) AS total_drawings FROM glyphs'),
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
    regionContributors,
    regionDrawings,
  };
}

export async function queryBootstrapPayload(db) {
  const activeSinceIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
  const [countsRes, pinnedAtlasRes, topAtlasRes, creditsRes, regionRes, onlineRes, recentFeedRes] = await db.batch([
    db.prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0'),
    db.prepare(
      `SELECT glyph_id, atlas_json FROM glyphs
       WHERE glyph_id IN ('U+611B','U+6F22','U+5B57','U+5708','U+5171','U+66F8') AND drawing_count > 0`
    ),
    db.prepare(
      `SELECT glyph_id, atlas_json FROM glyphs WHERE drawing_count > 0
       ORDER BY drawing_count DESC
       LIMIT 240`
    ),
    db.prepare(
      'SELECT id, display_name, is_anonymous, region, drawing_count, updated_at FROM wall_credits WHERE drawing_count > 0 ORDER BY drawing_count DESC, updated_at DESC LIMIT 40'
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
  const latestUpdated = recentFeedRes?.results?.[0]?.created_at || creditsRes?.results?.[0]?.updated_at || null;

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
    wallCredits: (creditsRes.results || []).map((r) => ({
      id: r.id,
      displayName: r.display_name,
      isAnonymous: Boolean(r.is_anonymous),
      region: r.region || 'other',
      drawingCount: Number(r.drawing_count) || 0,
      updatedAt: r.updated_at,
    })),
  };
}

const SESSION_GAP_MS = 15 * 60 * 1000;

function compactStrokesForFeed(strokes) {
  if (!Array.isArray(strokes) || strokes.length === 0) return [];
  return strokes.slice(0, 24).map((s) => {
    const simp = simplify(s, 14);
    return simp.map(([x, y]) => [Math.round(x), Math.round(y)]);
  });
}

export function groupDrawingsIntoRuns(rows, maxRuns = 30) {
  // Rows arrive newest-first; walk chronologically to cluster sessions cleanly.
  const chrono = [...rows].reverse();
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

  for (const d of chrono) {
    if (d.owner_id === 'migrated') continue;
    const ts = Date.parse(d.created_at || '') || 0;
    const name = d.contributor_name && d.contributor_name !== 'Anonymous' ? d.contributor_name : '';
    const sid = d.session_id && String(d.session_id).trim();
    let run = null;

    if (sid) {
      run = bySession.get(sid);
      if (!run) {
        run = {
          id: sid,
          ownerId: d.owner_id,
          region: d.region || 'other',
          contributorName: name,
          startedAt: d.created_at,
          endedAt: d.created_at,
          lastTs: ts,
          items: [],
        };
        bySession.set(sid, run);
        allRuns.push(run);
      }
    } else {
      const open = anonOpenByOwner.get(d.owner_id);
      if (open && open.items.length < 10 && Math.abs(ts - open.lastTs) <= SESSION_GAP_MS) {
        run = open;
      } else {
        run = {
          id: `run_${d.id}`,
          ownerId: d.owner_id,
          region: d.region || 'other',
          contributorName: name,
          startedAt: d.created_at,
          endedAt: d.created_at,
          lastTs: ts,
          items: [],
        };
        anonOpenByOwner.set(d.owner_id, run);
        allRuns.push(run);
      }
    }

    if (name && !run.contributorName) run.contributorName = name;
    if (d.region && d.region !== 'other') run.region = d.region;
    if (d.created_at && (!run.endedAt || d.created_at > run.endedAt)) run.endedAt = d.created_at;
    if (ts > run.lastTs) run.lastTs = ts;
    if (run.items.length < 10) run.items.push(toItem(d));
  }

  return allRuns
    .sort((a, b) => String(b.endedAt || '').localeCompare(String(a.endedAt || '')))
    .slice(0, maxRuns)
    .map(({ lastTs: _drop, ...r }) => ({
      ...r,
      charCount: r.items.length,
    }));
}

const AHEAD_WHERE_SQL = `WHERE drawing_count > ?1
   OR (drawing_count = ?1 AND updated_at > ?2)
   OR (drawing_count = ?1 AND updated_at = ?2 AND id < ?3)`;

export async function queryTopContributors(db, limit = 100) {
  const creditsRes = await db
    .prepare(
      `SELECT id, display_name, is_anonymous, region, drawing_count, updated_at
       FROM wall_credits
       WHERE drawing_count > 0
       ORDER BY drawing_count DESC, updated_at DESC, id ASC
       LIMIT ?`
    )
    .bind(limit)
    .all();

  return {
    ok: true,
    contributors: (creditsRes.results || []).map((r, idx) => ({
      rank: idx + 1,
      id: r.id,
      displayName: r.is_anonymous ? '' : r.display_name || '',
      isAnonymous: Boolean(r.is_anonymous),
      region: r.region === 'tw_hk' ? 'tw' : r.region || 'other',
      drawingCount: Number(r.drawing_count) || 0,
      recordedCount: Number(r.drawing_count) || 0,
      updatedAt: r.updated_at || null,
    })),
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

export async function queryContributorRuns(db, ownerId) {
  const [creditRow, drawingsRes, totalRes] = await db.batch([
    db
      .prepare(
        'SELECT id, display_name, is_anonymous, region, drawing_count, updated_at FROM wall_credits WHERE id = ?'
      )
      .bind(ownerId),
    db
      .prepare(
        `SELECT id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at
         FROM drawings
         WHERE owner_id = ?
         ORDER BY created_at DESC
         LIMIT 180`
      )
      .bind(ownerId),
    db.prepare('SELECT COUNT(*) AS total FROM wall_credits WHERE drawing_count > 0'),
  ]);

  const c = creditRow.results?.[0];
  const rows = drawingsRes.results || [];
  if (!c && rows.length === 0) return null;

  const totalRanked = Number(totalRes.results?.[0]?.total) || 0;
  const creditCount = Number(c?.drawing_count) || 0;
  let rank = null;
  if (c && creditCount > 0) {
    const aheadRow = await db
      .prepare(`SELECT COUNT(*) AS ahead FROM wall_credits ${AHEAD_WHERE_SQL}`)
      .bind(creditCount, c.updated_at || '', c.id)
      .first();
    rank = (Number(aheadRow?.ahead) || 0) + 1;
  }

  const runs = groupDrawingsIntoRuns(rows, 25);
  const first = rows[0];
  return {
    ok: true,
    contributor: {
      rank,
      totalRanked,
      id: ownerId,
      displayName: c ? (c.is_anonymous ? '' : c.display_name || '') : '',
      isAnonymous: c ? Boolean(c.is_anonymous) : true,
      region: (c?.region === 'tw_hk' ? 'tw' : c?.region) || first?.region || 'other',
      drawingCount: creditCount || rows.length,
      recordedCount: rows.length,
      updatedAt: c?.updated_at || first?.created_at || null,
    },
    runs,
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

export async function queryHistoryPayload(db) {
  const recentRes = await db
    .prepare(
      `SELECT id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at
       FROM drawings
       WHERE owner_id != 'migrated'
       ORDER BY created_at DESC
       LIMIT 240`
    )
    .all();

  const rows = recentRes.results || [];
  const runs = groupDrawingsIntoRuns(rows, 30);

  return {
    ok: true,
    runs,
    recentActivity: rows.slice(0, 30).map((d) => ({
      id: d.id,
      glyphId: d.glyph_id,
      char: d.char,
      region: d.region || 'other',
      contributorName: d.contributor_name || 'Anonymous',
      matchedOrder: d.matched_order || '',
      createdAt: d.created_at || null,
    })),
  };
}

export async function applyDrawingWithCas(db, meta, strokes, { region, nowIso }) {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const existingRow = await db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first();
    const currentState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, null);
    const applied = applyDrawingToGlyph(currentState, strokes, { region, nowIso });
    if (!applied.accepted) return { accepted: false, reason: applied.reason };

    let nextState = applied.state;
    if (shouldSelfHeal(nextState.drawingCount)) {
      const rawRes = await db
        .prepare(
          `SELECT region, strokes_json, created_at FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           ORDER BY created_at DESC LIMIT 80`
        )
        .bind(meta.id)
        .all();
      const rawRows = rawRes?.results || [];
      // Only consolidate when raw history covers a meaningful share of drawings
      if (rawRows.length >= 3 && rawRows.length >= Math.min(20, Math.ceil(nextState.drawingCount * 0.5))) {
        const combined = [
          ...rawRows.reverse(),
          { region, strokes: applied.summary.drawnNormalized, createdAt: nowIso },
        ];
        const healed = recomputeGlyphFromDrawings(meta, combined, { drawingCount: nextState.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
          nextState = healed;
        }
      }
    }
    const atlasEntry = toAtlasEntry(nextState);
    const vals = [
      nextState.char,
      nextState.drawingCount,
      nextState.strokeCount,
      nextState.dominantGroupKey || String(nextState.strokeCount || 0),
      JSON.stringify(nextState.meanStrokes || []),
      JSON.stringify(nextState.groups || {}),
      JSON.stringify(nextState.consensusOrder || []),
      typeof nextState.dominantShare === 'number' ? nextState.dominantShare : 100,
      JSON.stringify(nextState.orderVariants || {}),
      JSON.stringify(nextState.orderTimeline || []),
      JSON.stringify(atlasEntry),
      nextState.updatedAt || nowIso,
    ];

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
