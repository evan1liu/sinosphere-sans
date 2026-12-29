import { CORE_CATALOG_COUNT, isLegacyCompatGlyphId } from '$lib/constants';
import { isCoreCatalogGlyphId, isExtCatalogGlyphId, lookupGlyphById } from '$lib/server/catalog';
import { ALGO_VERSION, orderKeyFromArray, parseOrderKey, validateStrokes } from '$lib/domain/averaging';
import { applyDrawingToGlyphFast, recomputeGlyphFromDrawingsFast } from '$lib/server/wasmCore';
import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
import { encodeStrokesPayload } from '$lib/domain/strokeCodec';
import { buildDrawingMetaBlob, type ServerMetaContext } from '$lib/domain/drawingMetaCodec';
import { computeRegionalShowdown } from '$lib/domain/regionalShowdown';
import type { AtlasEntry, GlyphDetail, GlyphMeta, GlyphStrokeOrderResponse, Stroke } from '$lib/types';
import { getDbBinaryWrites, readDb, type D1Database, type D1GlyphRow, type D1LetterRow, type D1PreparedStatement, type ExecutionCtx, type WorkerEnv } from './d1Types';
import {
  DISTINCT_NON_MIGRATED_OWNER_SQL,
  applyDrawingWithCas,
  applyHealToGlyphState,
  buildGlyphCasWriteStmt,
  buildStrokeCountBreakdown,
  compactAtlasEntry,
  computeHonestDrawingCount,
  deserializeGlyphRow,
  emptyGlyphState,
  persistHealedGlyph,
  runGlyphHealFromDb,
  runWithD1Retry,
  sanitizeRegion,
  scheduleDeferredGlyphHeal,
  shouldSelfHeal,
  toAtlasEntry,
  toPublicGlyph,
} from './storeCore';
import { queryStatsSummary } from './storeQueries';
import {
  LIVE_STATS_TTL_MS,
  REPEAT_OWNER_HEAL_COOLDOWN_MS,
  STALE_MAJORITY_COOLDOWN_MS,
  cachedJson,
  checkAnonRateLimit,
  edgeKey,
  getEdgeCache,
  isRefreshActive,
  isoCache,
  jsonRes,
  liveStatsCache,
  makeShortId,
  markRepeatOwnerHeal,
  markStaleMajorityChecked,
  normRegionBucket,
  repeatOwnerHealAt,
  resolveAnonId,
  runWithRefreshLease,
  seedLiveStatsFromBootstrap,
  setCachedAtlasEntry,
  setIsoCacheEntry,
  setLiveStatsCache,
  staleMajorityCheckAt,
  uidCookie,
} from './routerCache';

const VALID_PAPERS = new Set(['washi', 'lined', 'genko', 'sakura', 'night']);
const VALID_INKS = new Set(['sumi', 'indigo', 'sepia', 'order']);
const VALID_SEALS = new Set(['gong', 'ai', 'fu', 'hua']);
const MAX_DRAWINGS_BATCH = 20;
const STROKE_COUNT_SQL = `COALESCE(stroke_count, CASE WHEN typeof(strokes_json) = 'text' AND json_valid(strokes_json) AND json_type(strokes_json) = 'array' THEN json_array_length(strokes_json) ELSE 0 END)`;

interface CfRequest extends Request { cf?: { country?: string }; }

function extractDrawingMetaContext(request: Request): ServerMetaContext {
  return {
    cfCountry: (request as CfRequest)?.cf?.country ?? null,
    userAgent: request.headers.get('user-agent'),
    cookieHeader: request.headers.get('cookie'),
    acceptLanguage: request.headers.get('accept-language'),
  };
}

function resolveBatchItemIsos(items: ReadonlyArray<{ completedOffsetMs?: unknown }>, nowMs: number): string[] {
  const n = items.length;
  const rawMs = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const off = items[i]?.completedOffsetMs;
    if (typeof off === 'number' && Number.isFinite(off)) {
      rawMs[i] = nowMs + Math.max(-3_600_000, Math.min(0, Math.round(off)));
    } else {
      rawMs[i] = nowMs - (n - 1 - i);
    }
  }
  const used = new Set<number>();
  const isos = new Array<string>(n);
  for (let i = n - 1; i >= 0; i--) {
    let t = rawMs[i];
    while (used.has(t)) t -= 1;
    used.add(t);
    isos[i] = new Date(t).toISOString();
  }
  return isos;
}

export async function queryGlyphDetailFromDb(
  db: D1Database,
  glyphId: string,
  ctx: ExecutionCtx | null = null,
  binaryWrites?: boolean
): Promise<GlyphDetail | null> {
  const useBinary = binaryWrites ?? getDbBinaryWrites(db);
  const meta = lookupGlyphById(glyphId);
  if (!meta) return null;
  const rdb = readDb(db);
  const [glyphRes, rawRes, aggRes] = await rdb.batch([
    rdb.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id),
    rdb
      .prepare(
        `SELECT d.owner_id, d.session_id, d.region, d.strokes_json, d.created_at
         FROM drawings d
         JOIN (
           SELECT id, MAX(created_at) AS max_at
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
           ORDER BY max_at DESC LIMIT 200
         ) top ON d.id = top.id
         ORDER BY top.max_at DESC`
      )
      .bind(meta.id),
    rdb
      .prepare(
        `SELECT region, sc, COUNT(*) AS distinct_cnt, SUM(owner_rows) AS raw_cnt
         FROM (
           SELECT
             region,
             ${STROKE_COUNT_SQL} AS sc,
             COUNT(*) AS owner_rows,
             MAX(created_at) AS latest_at
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
         )
         GROUP BY region, sc`
      )
      .bind(meta.id),
  ]);
  const row = glyphRes.results?.[0] as unknown as D1GlyphRow | undefined;
  let state = row ? await deserializeGlyphRow(row, meta) : emptyGlyphState(meta, null);
  const rawRows = (rawRes.results || []) as Record<string, unknown>[];
  const regionTotals: Record<string, number> = {};
  const strokeCountMap = new Map<number, number>();
  let distinctNonMigrated = 0;
  let rawNonMigrated = 0;
  for (const r of (aggRes?.results || []) as Array<{ region?: string; sc?: number; distinct_cnt?: number; raw_cnt?: number }>) {
    const dCnt = Number(r.distinct_cnt) || 0;
    const rCnt = Number(r.raw_cnt) || dCnt;
    rawNonMigrated += rCnt;
    if (dCnt > 0) {
      const regKey = String(r.region || 'other');
      regionTotals[regKey] = (regionTotals[regKey] || 0) + dCnt;
      distinctNonMigrated += dCnt;
      const sc = Math.trunc(Number(r.sc) || 0);
      if (sc > 0) strokeCountMap.set(sc, (strokeCountMap.get(sc) || 0) + dCnt);
    }
  }
  const dbStrokeCounts = Array.from(strokeCountMap.entries())
    .sort((a, b) => b[1] - a[1] || b[0] - a[0])
    .slice(0, 32)
    .map(([strokeCount, count]) => ({ strokeCount, count }));
  const { honestDrawingCount, spamExcess, allowCountDecrease } = computeHonestDrawingCount(
    state.drawingCount,
    state.algoVersion || 0,
    rawNonMigrated,
    distinctNonMigrated
  );
  const hasHealWindow =
    Boolean(row) &&
    ((honestDrawingCount >= 2 &&
      rawRows.length >= 2 &&
      rawRows.length >= Math.min(20, Math.ceil(honestDrawingCount * 0.5))) ||
      (allowCountDecrease && rawRows.length >= 1));
  const needsAlgoHeal = hasHealWindow && (state.algoVersion || 0) < ALGO_VERSION;
  const topDbSc = dbStrokeCounts[0];
  const storedScCount = dbStrokeCounts.find((r) => r.strokeCount === state.strokeCount)?.count ?? 0;
  const staleMajorityCandidate =
    Boolean(topDbSc) &&
    state.strokeCount > 0 &&
    topDbSc.strokeCount !== state.strokeCount &&
    topDbSc.count >= Math.max(4, Math.ceil(storedScCount * 1.15));
  const nowMs = Date.now();
  const lastMajorityCheck = staleMajorityCheckAt.get(meta.id);
  const needsStaleMajorityCheck =
    hasHealWindow &&
    !needsAlgoHeal &&
    staleMajorityCandidate &&
    (lastMajorityCheck === undefined || nowMs - lastMajorityCheck >= STALE_MAJORITY_COOLDOWN_MS);

  if (row && (needsAlgoHeal || needsStaleMajorityCheck)) {
    if (needsStaleMajorityCheck) markStaleMajorityChecked(meta.id, nowMs);
    const healed = recomputeGlyphFromDrawingsFast(meta, [...rawRows].reverse(), { drawingCount: honestDrawingCount });
    if (needsAlgoHeal && staleMajorityCandidate && topDbSc && healed.strokeCount !== topDbSc.strokeCount) {
      markStaleMajorityChecked(meta.id, nowMs);
    }
    const shouldApply =
      healed.strokeCount > 0 &&
      healed.meanStrokes.length > 0 &&
      (needsAlgoHeal || (Boolean(topDbSc) && healed.strokeCount === topDbSc.strokeCount));
    if (shouldApply) {
      const isCompleteHistory =
        (rawRows.length < 200 && rawRows.length >= honestDrawingCount) ||
        (allowCountDecrease && spamExcess > 0 && rawRows.length < 200);
      state = applyHealToGlyphState(state, healed, isCompleteHistory, allowCountDecrease);
      const toPersist = state;
      const atlasEntry = toAtlasEntry(toPersist);
      setCachedAtlasEntry(meta.id, compactAtlasEntry(atlasEntry) || atlasEntry, allowCountDecrease);
      const healKey = `heal:${meta.id}`;
      if (ctx?.waitUntil) {
        if (!isRefreshActive(healKey)) {
          ctx.waitUntil(
            runWithRefreshLease(healKey, () => persistHealedGlyph(db, toPersist, row.version, useBinary, allowCountDecrease)).catch(() => {})
          );
        }
      } else {
        await runWithRefreshLease(healKey, () => persistHealedGlyph(db, toPersist, row.version, useBinary, allowCountDecrease)).catch(() => {});
      }
    }
  }
  const pub = toPublicGlyph(state);
  const breakdown = buildStrokeCountBreakdown(state, dbStrokeCounts, { allowLegacySingleFallback: true });
  if (breakdown.length > 0) {
    pub.strokeCountBreakdown = breakdown;
  }
  if (rawRows.length > 0 || Object.keys(regionTotals).length > 0) {
    pub.regionalShowdown =
      computeRegionalShowdown(state, rawRows, {
        regionTotals,
        maxPerRegion: 80,
        recomputeFn: recomputeGlyphFromDrawingsFast,
      }) ?? undefined;
  }
  return pub;
}

export async function queryGlyphStrokeCountOrderDetail(
  db: D1Database,
  glyphId: string,
  targetStrokes: number
): Promise<GlyphStrokeOrderResponse | null> {
  const meta = lookupGlyphById(glyphId);
  if (!meta) return null;
  const rdb = readDb(db);
  const [countRes, rawRes] = await rdb.batch([
    rdb
      .prepare(
        `SELECT COUNT(*) AS cnt FROM (
           SELECT ${STROKE_COUNT_SQL} AS sc, MAX(created_at) AS latest_at
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
         ) WHERE sc = ?`
      )
      .bind(meta.id, targetStrokes),
    rdb
      .prepare(
        `SELECT d.owner_id, d.session_id, d.region, d.strokes_json, d.created_at
         FROM drawings d
         JOIN (
           SELECT id, max_at FROM (
             SELECT id, ${STROKE_COUNT_SQL} AS sc, MAX(created_at) AS max_at
             FROM drawings
             WHERE glyph_id = ? AND owner_id != 'migrated'
             GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
           ) WHERE sc = ?
           ORDER BY max_at DESC LIMIT 200
         ) top ON d.id = top.id
         ORDER BY top.max_at DESC`
      )
      .bind(meta.id, targetStrokes),
  ]);
  const totalForCount = Number((countRes.results?.[0] as { cnt?: number } | undefined)?.cnt) || 0;
  const rawRows = (rawRes.results || []) as Record<string, unknown>[];
  if (rawRows.length === 0) {
    return {
      ok: true,
      glyphId: meta.id,
      char: meta.char,
      strokeCount: targetStrokes,
      totalDrawings: totalForCount,
      inlierCount: 0,
      meanStrokes: [],
      consensusOrder: [],
      dominantShare: 100,
      orderVariants: {},
      orderTimeline: [],
    };
  }
  const totalDrawings = Math.max(totalForCount, rawRows.length);
  const computed = recomputeGlyphFromDrawingsFast(meta, [...rawRows].reverse(), {
    drawingCount: totalDrawings,
  });
  const filtered = Object.fromEntries(
    Object.entries(computed.orderVariants || {}).filter(([k, v]) => {
      if (k === OVERFLOW_ORDER_KEY) {
        return (v?.count || 0) > 0 && (!v?.strokeCount || v.strokeCount === targetStrokes);
      }
      return parseOrderKey(k).length === targetStrokes;
    })
  );
  const inlierCount = computed.recomputeStats.orderTalliedCount ?? computed.recomputeStats.inlierCount ?? 0;
  return {
    ok: true,
    glyphId: meta.id,
    char: meta.char,
    strokeCount: targetStrokes,
    totalDrawings,
    inlierCount,
    meanStrokes: computed.meanStrokes,
    consensusOrder: computed.consensusOrder,
    dominantShare: computed.dominantShare,
    orderVariants: filtered,
    orderTimeline: computed.orderTimeline,
  };
}

export async function handleGlyphStrokeOrderGet(
  db: D1Database,
  glyphId: string,
  targetStrokes: number,
  ctx: ExecutionCtx | null
): Promise<Response> {
  const meta = lookupGlyphById(glyphId);
  if (!meta) return jsonRes({ ok: false, error: 'Unknown glyph.' }, 404);
  if (!Number.isInteger(targetStrokes) || targetStrokes < 1 || targetStrokes > 96) {
    return jsonRes({ ok: false, error: 'Invalid stroke count.' }, 400);
  }
  return await cachedJson(
    `/api/glyphs/${encodeURIComponent(meta.id)}/stroke-order?strokes=${targetStrokes}`,
    { isoTtlMs: 60_000, edgeTtlSec: 120, swrSec: 300, staleMs: 10 * 60_000 },
    ctx,
    async () => {
      const detail = await queryGlyphStrokeCountOrderDetail(db, meta.id, targetStrokes);
      return (
        detail ?? {
          ok: true as const,
          glyphId: meta.id,
          char: meta.char,
          strokeCount: targetStrokes,
          totalDrawings: 0,
          inlierCount: 0,
          meanStrokes: [],
          consensusOrder: [],
          dominantShare: 100,
          orderVariants: {},
          orderTimeline: [],
        }
      );
    }
  );
}

export async function handleGlyphGet(
  db: D1Database,
  glyphId: string,
  ctx: ExecutionCtx | null,
  binaryWrites = false
): Promise<Response> {
  const meta = lookupGlyphById(glyphId);
  if (!meta) return jsonRes({ ok: false, error: 'Unknown glyph.' }, 404);
  return await cachedJson(
    `/api/glyphs/${encodeURIComponent(meta.id)}`,
    { isoTtlMs: 60_000, edgeTtlSec: 120, swrSec: 300, staleMs: 10 * 60_000 },
    ctx,
    async () => {
      const glyph = await queryGlyphDetailFromDb(db, meta.id, ctx, binaryWrites);
      return { ok: true, glyph };
    }
  );
}

function tryWarmLiveStatsFromIsoBootstrap(): void {
  if (liveStatsCache && Date.now() < liveStatsCache.expiresAt) return;
  const boot = isoCache.get('/api/bootstrap');
  if (!boot?.body) return;
  try {
    const parsed = JSON.parse(boot.body) as { stats?: Parameters<typeof seedLiveStatsFromBootstrap>[0] };
    if (parsed?.stats) seedLiveStatsFromBootstrap(parsed.stats);
  } catch { /* ignore */ }
}

/**
 * Updates cached live stats optimistically in memory without ever running a 66,000-row
 * full scan of `glyphs` + `wall_credits` on the hot POST /api/drawings write path!
 */
async function resolvePostDrawingStats(
  db: D1Database,
  ctx: ExecutionCtx | null,
  { addedDrawings, addedCoreUnique, addedExtUnique, minGlyphCount, region, nowIso }: {
    addedDrawings: number;
    addedCoreUnique: number;
    addedExtUnique: number;
    minGlyphCount: number;
    region: string;
    nowIso: string;
  }
): Promise<Record<string, unknown> | undefined> {
  tryWarmLiveStatsFromIsoBootstrap();
  if (liveStatsCache && Date.now() < liveStatsCache.expiresAt) {
    const s = liveStatsCache.stats;
    const bucket = normRegionBucket(region);
    s.totalDrawings = Math.max(s.totalDrawings + addedDrawings, minGlyphCount);
    if (addedCoreUnique > 0) s.coreDrawn = Math.min(CORE_CATALOG_COUNT, (Number(s.coreDrawn) || 0) + addedCoreUnique);
    if (addedExtUnique > 0) s.extDrawn = (Number(s.extDrawn) || 0) + addedExtUnique;
    if (addedCoreUnique > 0 || addedExtUnique > 0) {
      s.uniqueDrawn = (Number(s.coreDrawn) || 0) + (Number(s.extDrawn) || 0);
    }
    if (addedDrawings > 0) s.regionDrawings[bucket] = (Number(s.regionDrawings[bucket]) || 0) + addedDrawings;
    return {
      totalDrawings: s.totalDrawings,
      totalContributors: s.totalContributors,
      uniqueDrawn: Number(s.uniqueDrawn) || 0,
      coreDrawn: Number(s.coreDrawn) || 0,
      extDrawn: Number(s.extDrawn) || 0,
      regionContributors: { ...s.regionContributors },
      regionDrawings: { ...s.regionDrawings },
      updatedAt: nowIso,
    };
  }
  // In live Workers (ctx?.waitUntil present), NEVER run a 66,000-row queryStatsSummary full scan
  // inside POST /api/drawings (bootstrap R2 snapshot refreshes global stats every 60s!).
  if (ctx?.waitUntil) {
    return undefined;
  }
  // Synchronous fallback ONLY when ctx is null (e.g. unit tests)
  const fresh = await runWithRefreshLease('__stats_summary__', () => queryStatsSummary(db));
  setLiveStatsCache({ stats: fresh, expiresAt: Date.now() + LIVE_STATS_TTL_MS });
  return {
    totalDrawings: Math.max(fresh.totalDrawings, minGlyphCount),
    totalContributors: fresh.totalContributors,
    uniqueDrawn: fresh.uniqueDrawn,
    coreDrawn: fresh.coreDrawn,
    extDrawn: fresh.extDrawn,
    regionContributors: { ...fresh.regionContributors },
    regionDrawings: { ...fresh.regionDrawings },
    updatedAt: nowIso,
  };
}

export async function handleLettersPost(request: Request, db: D1Database, env: WorkerEnv, url: URL): Promise<Response> {
  if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many requests.' }, 429);
  const b = ((await request.json().catch(() => null)) || {}) as Record<string, unknown>;
  const body = String(b.text || '').replace(/\r\n?/g, '\n').slice(0, 600);
  if (!body.trim()) return jsonRes({ ok: false, error: 'Letter text is required.' }, 400);
  const toName = String(b.to || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
  const fromName = String(b.from || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 32);
  const paper = VALID_PAPERS.has(String(b.paper || '')) ? String(b.paper) : 'washi';
  const ink = VALID_INKS.has(String(b.ink || '')) ? String(b.ink) : 'sumi';
  const dir = b.dir === 'v' ? 'v' : 'h';
  const seal = VALID_SEALS.has(String(b.seal || '')) ? String(b.seal) : 'gong';
  const effectiveAnon = await resolveAnonId(db, request, b.anonId);
  const nowIso = new Date().toISOString();
  const id = makeShortId();
  await db.batch([
    db.prepare('INSERT INTO letters (id, owner_id, to_name, from_name, body, paper, ink, dir, seal, views, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .bind(id, `anon_${effectiveAnon}`, toName, fromName, body, paper, ink, dir, seal, nowIso),
    db.prepare(`INSERT INTO site_metrics (key, count, updated_at) VALUES ('letters_created', 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`).bind(nowIso),
  ]);
  const origin = String(env.CANONICAL_ORIGIN || url.origin).replace(/\/$/, '');
  return jsonRes({ ok: true, id, url: `${origin}/l/${id}`, anonId: effectiveAnon }, 201, uidCookie(effectiveAnon, request));
}

export async function handleLetterGet(
  db: D1Database,
  rawId: string,
  ctx: ExecutionCtx | null,
  isHead = false
): Promise<Response> {
  const id = decodeURIComponent(rawId).trim();
  if (!/^[a-z0-9]{6,16}$/.test(id)) return jsonRes({ ok: false, error: 'Invalid letter link.' }, 400);
  const rdb = readDb(db);
  const row = await rdb.prepare('SELECT id, to_name, from_name, body, paper, ink, dir, seal, views, created_at FROM letters WHERE id = ?').bind(id).first<D1LetterRow>();
  if (!row) return jsonRes({ ok: false, error: 'Letter not found.' }, 404);
  if (!isHead) {
    const nowIso = new Date().toISOString();
    const bump = db.batch([
      db.prepare('UPDATE letters SET views = views + 1 WHERE id = ?').bind(id),
      db.prepare(`INSERT INTO site_metrics (key, count, updated_at) VALUES ('letter_views', 1, ?) ON CONFLICT(key) DO UPDATE SET count = site_metrics.count + 1, updated_at = excluded.updated_at`).bind(nowIso),
    ]).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(bump); else await bump;
  }
  return jsonRes({
    ok: true,
    letter: {
      id: row.id, text: row.body || '', to: row.to_name || '', from: row.from_name || '',
      paper: row.paper || 'washi', ink: row.ink || 'sumi', dir: row.dir === 'v' ? 'v' : 'h',
      seal: row.seal || 'gong', colorByOrder: row.ink === 'order',
      views: (Number(row.views) || 0) + (isHead ? 0 : 1), createdAt: row.created_at,
    },
  }, 200, { 'Cache-Control': 'no-store' });
}

function invalidateGlyphCaches(glyphId: string, strokeCounts: ReadonlyArray<number>, ctx: ExecutionCtx | null): void {
  const glyphPath = `/api/glyphs/${encodeURIComponent(glyphId)}`;
  isoCache.delete(glyphPath);
  for (const sc of strokeCounts) isoCache.delete(`${glyphPath}/stroke-order?strokes=${sc}`);
  const edge = getEdgeCache();
  if (edge && ctx?.waitUntil) {
    ctx.waitUntil(
      Promise.all([
        edge.delete(edgeKey(glyphPath)),
        edge.delete(edgeKey(`${glyphPath}/drawings`)),
        ...strokeCounts.map((sc) => edge.delete(edgeKey(`${glyphPath}/stroke-order?strokes=${sc}`))),
      ]).catch(() => {})
    );
  }
}

async function triggerRepeatOwnerHeal(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  ctx: ExecutionCtx | null,
  binaryWrites: boolean
): Promise<ReturnType<typeof emptyGlyphState> | null> {
  if (ctx?.waitUntil) {
    const now = Date.now();
    const last = repeatOwnerHealAt.get(meta.id);
    if (last === undefined || now - last >= REPEAT_OWNER_HEAL_COOLDOWN_MS) {
      markRepeatOwnerHeal(meta.id, now);
      scheduleDeferredGlyphHeal(db, meta, ctx, binaryWrites, {
        forceMinRows: 1,
        onHealed: (healedState, allowDecrease) => {
          const entry = toAtlasEntry(healedState);
          setCachedAtlasEntry(meta.id, compactAtlasEntry(entry) || entry, allowDecrease);
          isoCache.delete(`/api/glyphs/${encodeURIComponent(meta.id)}`);
        },
      });
    }
    return null;
  }
  const healed = await runGlyphHealFromDb(db, meta, { binaryWrites, forceMinRows: 1 }).catch(() => null);
  if (healed?.state) {
    const entry = toAtlasEntry(healed.state);
    setCachedAtlasEntry(meta.id, compactAtlasEntry(entry) || entry, healed.allowCountDecrease);
    return healed.state;
  }
  return null;
}

export async function handleDrawingsPost(
  request: Request,
  db: D1Database,
  ctx: ExecutionCtx | null,
  binaryWrites = false
): Promise<Response> {
  if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many drawings in a short time. Please pause a moment.' }, 429);
  const body = ((await request.json().catch(() => null)) || {}) as {
    glyphId?: string; strokes?: Stroke[]; region?: string; displayName?: string; anonId?: string; sessionId?: string; meta?: unknown;
  };
  const meta = body.glyphId ? lookupGlyphById(body.glyphId) : undefined;
  if (!meta) return jsonRes({ ok: false, error: 'Invalid character selected.' }, 400);
  const strokeCheck = validateStrokes(body.strokes as Stroke[]);
  if (!strokeCheck.ok) return jsonRes({ ok: false, error: strokeCheck.reason }, 422);

  const reqMetaCtx = extractDrawingMetaContext(request);
  const rawStrokes = body.strokes as Stroke[];
  const metaBlob = buildDrawingMetaBlob(body.meta, rawStrokes, reqMetaCtx);
  const cleanRegion = sanitizeRegion(body.region ?? 'other');
  const nowIso = new Date().toISOString();
  const effectiveAnon = await resolveAnonId(db, request, body.anonId);
  const anonKey = `anon_${effectiveAnon}`;
  const cleanSessionId = String(body.sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
  const trimmedName = String(body.displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 48);
  const publicName = trimmedName || 'Anonymous';

  if (cleanSessionId) {
    const dup = await runWithD1Retry(() =>
      db.prepare('SELECT id, matched_order FROM drawings WHERE session_id = ? AND owner_id = ? AND glyph_id = ? LIMIT 1')
        .bind(cleanSessionId, anonKey, meta.id).first<{ id: string; matched_order?: string }>()
    );
    if (dup) {
      const existingRow = await runWithD1Retry(() =>
        db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>()
      );
      const existingState = existingRow ? await deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, nowIso);
      const statsPayload = await resolvePostDrawingStats(db, ctx, {
        addedDrawings: 0, addedCoreUnique: 0, addedExtUnique: 0, minGlyphCount: existingState.drawingCount, region: cleanRegion, nowIso,
      });
      const consensusKey = orderKeyFromArray(existingState.consensusOrder || []);
      return jsonRes({
        ok: true, accepted: true, deduplicated: true, glyph: toPublicGlyph(existingState), atlasEntry: toAtlasEntry(existingState),
        summary: { matchedOrder: dup.matched_order || consensusKey, consensusOrder: consensusKey, matchedConsensus: (dup.matched_order || consensusKey) === consensusKey, orderSwitched: false, dominantShare: existingState.dominantShare, avgDistance: 0 },
        ...(statsPayload ? { stats: statsPayload } : {}), drawingId: dup.id, anonId: effectiveAnon, contributorName: publicName,
      }, 200, uidCookie(effectiveAnon, request));
    }
  }

  // Fast indexed check: has this exact owner_id already voted on this glyph_id?
  const priorByOwner = await runWithD1Retry(() =>
    db.prepare('SELECT id FROM drawings WHERE owner_id = ? AND glyph_id = ? LIMIT 1')
      .bind(anonKey, meta.id).first<{ id: string }>()
  );
  if (priorByOwner) {
    const existingRow = await runWithD1Retry(() =>
      db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>()
    );
    const existingState = existingRow ? await deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, nowIso);
    const applied = applyDrawingToGlyphFast(existingState, rawStrokes, { region: cleanRegion, nowIso });
    if (!applied.accepted) return jsonRes({ ok: false, error: applied.reason }, 422);

    const drawingId = crypto.randomUUID();
    const strokesPayload = encodeStrokesPayload(applied.summary.drawnNormalized, binaryWrites);
    const strokeCount = applied.summary.drawnNormalized.length;
    await runWithD1Retry(() =>
      db.prepare(
        `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at, meta_blob)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(drawingId, anonKey, cleanSessionId, publicName, meta.id, meta.char, cleanRegion, strokesPayload, strokeCount, applied.summary.matchedOrder, nowIso, metaBlob).run()
    );

    const updatedState = (await triggerRepeatOwnerHeal(db, meta, ctx, binaryWrites)) ?? existingState;
    invalidateGlyphCaches(meta.id, [strokeCount, updatedState.strokeCount].filter((n) => n > 0), ctx);
    const statsPayload = await resolvePostDrawingStats(db, ctx, {
      addedDrawings: 0, addedCoreUnique: 0, addedExtUnique: 0, minGlyphCount: updatedState.drawingCount, region: cleanRegion, nowIso,
    });
    const publicGlyph = toPublicGlyph(updatedState);
    const compactEntry = compactAtlasEntry(toAtlasEntry(updatedState)) || toAtlasEntry(updatedState);
    return jsonRes(
      {
        ok: true, accepted: true, updatedExisting: true, glyph: publicGlyph, atlasEntry: compactEntry,
        summary: applied.summary, ...(statsPayload ? { stats: statsPayload } : {}),
        drawingId, anonId: effectiveAnon, contributorName: publicName,
      },
      200,
      uidCookie(effectiveAnon, request)
    );
  }

  const cas = await applyDrawingWithCas(db, meta, rawStrokes, {
    region: cleanRegion, nowIso, ownerId: anonKey, sessionId: cleanSessionId, ctx, deferHeal: Boolean(ctx?.waitUntil), binaryWrites,
  });
  if (!cas.accepted) return jsonRes({ ok: false, error: cas.reason }, 422);

  const drawingId = crypto.randomUUID();
  const strokesPayload = encodeStrokesPayload(cas.summary.drawnNormalized, binaryWrites);
  const strokeCount = cas.summary.drawnNormalized.length;
  await runWithD1Retry(() =>
    db.batch([
      db.prepare(
        `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, ?, ?, 1, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = CASE WHEN excluded.is_anonymous = 0 THEN excluded.display_name ELSE wall_credits.display_name END,
           is_anonymous = CASE WHEN excluded.is_anonymous = 0 THEN 0 ELSE wall_credits.is_anonymous END,
           region = excluded.region, drawing_count = wall_credits.drawing_count + 1, updated_at = excluded.updated_at`
      ).bind(anonKey, publicName, trimmedName ? 0 : 1, cleanRegion, nowIso),
      db.prepare(
        `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at, meta_blob)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(drawingId, anonKey, cleanSessionId, publicName, meta.id, meta.char, cleanRegion, strokesPayload, strokeCount, cas.summary.matchedOrder, nowIso, metaBlob),
    ])
  );

  const isFirstTracked = cas.nextState.drawingCount === 1 && !isLegacyCompatGlyphId(meta.id);
  const statsPayload = await resolvePostDrawingStats(db, ctx, {
    addedDrawings: 1,
    addedCoreUnique: isFirstTracked && isCoreCatalogGlyphId(meta.id) ? 1 : 0,
    addedExtUnique: isFirstTracked && isExtCatalogGlyphId(meta.id) ? 1 : 0,
    minGlyphCount: cas.nextState.drawingCount,
    region: cleanRegion,
    nowIso,
  });

  const publicGlyph = toPublicGlyph(cas.nextState);
  const compactEntry = compactAtlasEntry(cas.atlasEntry) || cas.atlasEntry;
  setCachedAtlasEntry(meta.id, compactEntry);
  const glyphPath = `/api/glyphs/${encodeURIComponent(meta.id)}`;
  const strokeOrderPath = `${glyphPath}/stroke-order?strokes=${cas.summary.drawnNormalized.length}`;
  setIsoCacheEntry(glyphPath, JSON.stringify({ ok: true, glyph: publicGlyph }), 15000);
  isoCache.delete(strokeOrderPath);
  const edge = getEdgeCache();
  if (edge && ctx?.waitUntil) {
    ctx.waitUntil(Promise.all([edge.delete(edgeKey(glyphPath)), edge.delete(edgeKey(strokeOrderPath))]).catch(() => {}));
  }

  return jsonRes(
    {
      ok: true, accepted: true, glyph: publicGlyph, atlasEntry: compactEntry, summary: cas.summary,
      ...(statsPayload ? { stats: statsPayload } : {}), drawingId, anonId: effectiveAnon, contributorName: publicName,
    },
    201,
    uidCookie(effectiveAnon, request)
  );
}

interface BatchDrawingResultItem {
  glyphId: string;
  ok: boolean;
  deduplicated?: boolean;
  updatedExisting?: boolean;
  atlasEntry?: AtlasEntry;
  drawingId?: string;
  error?: string;
  retryable?: boolean;
}

/**
 * Atomic round-level batch submission (`POST /api/drawings/batch`):
 * saves a 10-character round in ~2-3 D1 round-trips & 1 atomic write batch instead of ~50 round-trips,
 * eliminating D1 7429 write-lock contention and client retry storms.
 */
export async function handleDrawingsBatchPost(
  request: Request,
  db: D1Database,
  ctx: ExecutionCtx | null,
  binaryWrites = false
): Promise<Response> {
  if (!checkAnonRateLimit(request)) {
    return jsonRes({ ok: false, error: 'Too many drawings in a short time. Please pause a moment.' }, 429);
  }
  const body = ((await request.json().catch(() => null)) || {}) as {
    items?: Array<{ glyphId?: string; strokes?: Stroke[]; meta?: unknown; completedOffsetMs?: unknown }>;
    region?: string;
    displayName?: string;
    anonId?: string;
    sessionId?: string;
  };
  const rawItems = Array.isArray(body.items) ? body.items.slice(0, MAX_DRAWINGS_BATCH) : [];
  if (rawItems.length === 0) return jsonRes({ ok: false, error: 'At least one drawing is required.' }, 400);

  const reqMetaCtx = extractDrawingMetaContext(request);
  const cleanRegion = sanitizeRegion(body.region ?? 'other');
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const itemIsos = resolveBatchItemIsos(rawItems, nowMs);
  const effectiveAnon = await resolveAnonId(db, request, body.anonId);
  const anonKey = `anon_${effectiveAnon}`;
  const cleanSessionId = String(body.sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
  const trimmedName = String(body.displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 48);
  const publicName = trimmedName || 'Anonymous';

  const results: BatchDrawingResultItem[] = new Array(rawItems.length);
  const validated: Array<{ idx: number; meta: GlyphMeta; strokes: Stroke[]; metaBlob: Uint8Array | null; itemIso: string }> = [];

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];
    const meta = it?.glyphId ? lookupGlyphById(it.glyphId) : undefined;
    if (!meta) {
      results[i] = { glyphId: String(it?.glyphId || ''), ok: false, retryable: false, error: 'Invalid character selected.' };
      continue;
    }
    const check = validateStrokes(it.strokes as Stroke[]);
    if (!check.ok) {
      results[i] = { glyphId: meta.id, ok: false, retryable: false, error: check.reason };
      continue;
    }
    const rawStrokes = it.strokes as Stroke[];
    validated.push({
      idx: i,
      meta,
      strokes: rawStrokes,
      metaBlob: buildDrawingMetaBlob(it.meta, rawStrokes, reqMetaCtx),
      itemIso: itemIsos[i],
    });
  }

  if (validated.length === 0) {
    return jsonRes({ ok: true, savedCount: 0, results, anonId: effectiveAnon, contributorName: publicName }, 200, uidCookie(effectiveAnon, request));
  }

  // 1. Single batched session deduplication check
  const existingSessionByGlyph = new Map<string, string>();
  if (cleanSessionId) {
    const dupRes = await runWithD1Retry(() =>
      db.prepare('SELECT glyph_id, id FROM drawings WHERE session_id = ? AND owner_id = ?')
        .bind(cleanSessionId, anonKey)
        .all<{ glyph_id: string; id: string }>()
    );
    for (const r of dupRes.results || []) {
      if (r.glyph_id && !existingSessionByGlyph.has(r.glyph_id)) existingSessionByGlyph.set(r.glyph_id, r.id);
    }
  }

  const pending: Array<{ idx: number; meta: GlyphMeta; strokes: Stroke[]; metaBlob: Uint8Array | null; itemIso: string }> = [];
  const seenInBatch = new Set<string>();
  for (const v of validated) {
    const dupId = existingSessionByGlyph.get(v.meta.id);
    if (dupId) {
      results[v.idx] = { glyphId: v.meta.id, ok: true, deduplicated: true, drawingId: dupId };
      continue;
    }
    if (cleanSessionId && seenInBatch.has(v.meta.id)) {
      results[v.idx] = { glyphId: v.meta.id, ok: true, deduplicated: true };
      continue;
    }
    seenInBatch.add(v.meta.id);
    pending.push(v);
  }

  if (pending.length === 0) {
    const savedCount = results.filter((r) => r?.ok).length;
    return jsonRes({ ok: true, savedCount, results, anonId: effectiveAnon, contributorName: publicName }, 200, uidCookie(effectiveAnon, request));
  }

  // 2. Single batched fetch for ALL distinct glyphs + prior-owner votes in the round
  const uniqueIds = Array.from(new Set(pending.map((p) => p.meta.id)));
  const placeholders = uniqueIds.map(() => '?').join(',');
  const [glyphRowsRes, priorOwnedRes] = await runWithD1Retry(() =>
    db.batch([
      db.prepare(`SELECT * FROM glyphs WHERE glyph_id IN (${placeholders})`).bind(...uniqueIds),
      db.prepare(`SELECT DISTINCT glyph_id FROM drawings WHERE owner_id = ? AND glyph_id IN (${placeholders})`).bind(anonKey, ...uniqueIds),
    ])
  );
  const rowById = new Map<string, D1GlyphRow>();
  for (const r of (glyphRowsRes.results || []) as unknown as D1GlyphRow[]) rowById.set(r.glyph_id, r);
  const alreadyOwnedGlyphs = new Set<string>(
    ((priorOwnedRes.results || []) as Array<{ glyph_id?: string }>).map((r) => String(r.glyph_id || '')).filter(Boolean)
  );

  // 3. Split new-owner votes (CAS + credits) vs repeat-owner updates (archive newest writing + throttled heal, zero count inflation)
  interface PreparedGlyphWrite {
    meta: GlyphMeta;
    existingRow: D1GlyphRow | undefined;
    nextState: ReturnType<typeof emptyGlyphState>;
    atlasEntry: ReturnType<typeof toAtlasEntry>;
    needsHeal: boolean;
    items: Array<{
      idx: number;
      strokes: Stroke[];
      drawingId: string;
      drawnNormalized: Stroke[];
      matchedOrder: string;
      metaBlob: Uint8Array | null;
      itemIso: string;
    }>;
  }
  interface RepeatDrawingWrite {
    idx: number;
    meta: GlyphMeta;
    baseState: ReturnType<typeof emptyGlyphState>;
    drawingId: string;
    drawnNormalized: Stroke[];
    matchedOrder: string;
    metaBlob: Uint8Array | null;
    itemIso: string;
  }
  const writesByGlyph = new Map<string, PreparedGlyphWrite>();
  const repeatWrites: RepeatDrawingWrite[] = [];

  for (const item of pending) {
    const existingRow = rowById.get(item.meta.id);
    const prevWrite = writesByGlyph.get(item.meta.id);
    const isRepeat = alreadyOwnedGlyphs.has(item.meta.id) || Boolean(prevWrite);
    const baseState = prevWrite
      ? prevWrite.nextState
      : existingRow
        ? await deserializeGlyphRow(existingRow, item.meta)
        : emptyGlyphState(item.meta, null);
    const applied = applyDrawingToGlyphFast(baseState, item.strokes, { region: cleanRegion, nowIso });
    if (!applied.accepted) {
      results[item.idx] = { glyphId: item.meta.id, ok: false, retryable: false, error: applied.reason };
      continue;
    }
    const drawingId = crypto.randomUUID();
    if (isRepeat) {
      repeatWrites.push({
        idx: item.idx,
        meta: item.meta,
        baseState,
        drawingId,
        drawnNormalized: applied.summary.drawnNormalized,
        matchedOrder: applied.summary.matchedOrder,
        metaBlob: item.metaBlob,
        itemIso: item.itemIso,
      });
      continue;
    }
    alreadyOwnedGlyphs.add(item.meta.id);
    const nextState = applied.state;
    const atlasEntry = toAtlasEntry(nextState);
    const needsHeal = shouldSelfHeal(nextState.drawingCount) || (nextState.drawingCount >= 3 && (baseState.algoVersion || 0) < ALGO_VERSION);
    writesByGlyph.set(item.meta.id, {
      meta: item.meta,
      existingRow,
      nextState,
      atlasEntry,
      needsHeal,
      items: [{
        idx: item.idx,
        strokes: item.strokes,
        drawingId,
        drawnNormalized: applied.summary.drawnNormalized,
        matchedOrder: applied.summary.matchedOrder,
        metaBlob: item.metaBlob,
        itemIso: item.itemIso,
      }],
    });
  }

  const glyphWrites = Array.from(writesByGlyph.values());
  const acceptedNewItems = glyphWrites.flatMap((w) => w.items.map((it) => ({ w, it })));
  if (acceptedNewItems.length === 0 && repeatWrites.length === 0) {
    const savedCount = results.filter((r) => r?.ok).length;
    return jsonRes({ ok: true, savedCount, results, anonId: effectiveAnon, contributorName: publicName }, 200, uidCookie(effectiveAnon, request));
  }

  // 4. Execute ONE atomic D1 batch: CAS + wall_credits ONLY for new-owner votes, plus all drawing inserts!
  const stmts: D1PreparedStatement[] = [];
  for (const w of glyphWrites) {
    stmts.push(await buildGlyphCasWriteStmt(db, w.meta, w.existingRow, w.nextState, w.atlasEntry, nowIso, binaryWrites));
  }
  if (acceptedNewItems.length > 0) {
    stmts.push(
      db.prepare(
        `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           display_name = CASE WHEN excluded.is_anonymous = 0 THEN excluded.display_name ELSE wall_credits.display_name END,
           is_anonymous = CASE WHEN excluded.is_anonymous = 0 THEN 0 ELSE wall_credits.is_anonymous END,
           region = excluded.region, drawing_count = wall_credits.drawing_count + excluded.drawing_count, updated_at = excluded.updated_at`
      ).bind(anonKey, publicName, trimmedName ? 0 : 1, cleanRegion, acceptedNewItems.length, nowIso)
    );
  }
  for (const { w, it } of acceptedNewItems) {
    stmts.push(
      db.prepare(
        `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at, meta_blob)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        it.drawingId, anonKey, cleanSessionId, publicName, w.meta.id, w.meta.char, cleanRegion,
        encodeStrokesPayload(it.drawnNormalized, binaryWrites), it.drawnNormalized.length, it.matchedOrder, it.itemIso, it.metaBlob
      )
    );
  }
  for (const r of repeatWrites) {
    stmts.push(
      db.prepare(
        `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at, meta_blob)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        r.drawingId, anonKey, cleanSessionId, publicName, r.meta.id, r.meta.char, cleanRegion,
        encodeStrokesPayload(r.drawnNormalized, binaryWrites), r.drawnNormalized.length, r.matchedOrder, r.itemIso, r.metaBlob
      )
    );
  }

  const batchRes = await runWithD1Retry(() => db.batch(stmts));
  const edge = getEdgeCache();
  let addedCoreUnique = 0;
  let addedExtUnique = 0;
  let maxGlyphCount = 0;

  // 5. Handle any rare per-glyph CAS version conflict cleanly via targeted single-glyph CAS retry
  for (let i = 0; i < glyphWrites.length; i++) {
    const w = glyphWrites[i];
    const changes = Number((batchRes[i] as { meta?: { changes?: number } } | undefined)?.meta?.changes) || 0;
    let finalState = w.nextState;
    let finalAtlas = w.atlasEntry;

    if (changes !== 1) {
      for (const it of w.items) {
        try {
          const retryCas = await applyDrawingWithCas(db, w.meta, it.strokes, {
            region: cleanRegion, nowIso, ownerId: anonKey, sessionId: cleanSessionId, ctx, deferHeal: Boolean(ctx?.waitUntil), binaryWrites,
          });
          if (retryCas.accepted) {
            finalState = retryCas.nextState;
            finalAtlas = retryCas.atlasEntry;
          }
        } catch { /* drawing row & credit already saved; glyph mean will self-heal on read/next write */ }
      }
    } else if (w.needsHeal && ctx?.waitUntil) {
      scheduleDeferredGlyphHeal(db, w.meta, ctx, binaryWrites);
    }

    if (!w.existingRow && finalState.drawingCount === w.items.length && !isLegacyCompatGlyphId(w.meta.id)) {
      if (isCoreCatalogGlyphId(w.meta.id)) addedCoreUnique += 1;
      else if (isExtCatalogGlyphId(w.meta.id)) addedExtUnique += 1;
    }
    if (finalState.drawingCount > maxGlyphCount) maxGlyphCount = finalState.drawingCount;

    const compactEntry = compactAtlasEntry(finalAtlas) || finalAtlas;
    setCachedAtlasEntry(w.meta.id, compactEntry);
    const glyphPath = `/api/glyphs/${encodeURIComponent(w.meta.id)}`;
    const drawnStrokeCounts = Array.from(new Set(w.items.map((it) => it.drawnNormalized.length)));
    setIsoCacheEntry(glyphPath, JSON.stringify({ ok: true, glyph: toPublicGlyph(finalState) }), 15000);
    for (const sc of drawnStrokeCounts) isoCache.delete(`${glyphPath}/stroke-order?strokes=${sc}`);
    if (edge && ctx?.waitUntil) {
      ctx.waitUntil(
        Promise.all([
          edge.delete(edgeKey(glyphPath)),
          ...drawnStrokeCounts.map((sc) => edge.delete(edgeKey(`${glyphPath}/stroke-order?strokes=${sc}`))),
        ]).catch(() => {})
      );
    }

    for (const it of w.items) {
      results[it.idx] = { glyphId: w.meta.id, ok: true, atlasEntry: compactEntry, drawingId: it.drawingId };
    }
  }

  // 6. Schedule throttled distinct-owner heals & invalidate caches for repeat-owner updates
  if (repeatWrites.length > 0) {
    const uniqueRepeats = new Map<string, { meta: GlyphMeta; strokeCounts: Set<number>; fallbackState: ReturnType<typeof emptyGlyphState> }>();
    for (const r of repeatWrites) {
      const slot = uniqueRepeats.get(r.meta.id) ?? { meta: r.meta, strokeCounts: new Set<number>(), fallbackState: r.baseState };
      slot.strokeCounts.add(r.drawnNormalized.length);
      if (r.baseState.strokeCount > 0) slot.strokeCounts.add(r.baseState.strokeCount);
      uniqueRepeats.set(r.meta.id, slot);
    }
    const healedStateById = new Map<string, ReturnType<typeof emptyGlyphState>>();
    for (const [gid, info] of uniqueRepeats.entries()) {
      const updated = await triggerRepeatOwnerHeal(db, info.meta, ctx, binaryWrites);
      const effective = updated ?? info.fallbackState;
      healedStateById.set(gid, effective);
      if (effective.drawingCount > maxGlyphCount) maxGlyphCount = effective.drawingCount;
      invalidateGlyphCaches(gid, Array.from(info.strokeCounts), ctx);
    }
    for (const r of repeatWrites) {
      const st = healedStateById.get(r.meta.id) ?? r.baseState;
      const compactEntry = compactAtlasEntry(toAtlasEntry(st)) || toAtlasEntry(st);
      results[r.idx] = { glyphId: r.meta.id, ok: true, updatedExisting: true, atlasEntry: compactEntry, drawingId: r.drawingId };
    }
  }

  const statsPayload = await resolvePostDrawingStats(db, ctx, {
    addedDrawings: acceptedNewItems.length,
    addedCoreUnique,
    addedExtUnique,
    minGlyphCount: maxGlyphCount,
    region: cleanRegion,
    nowIso,
  });
  const savedCount = results.filter((r) => r?.ok).length;

  return jsonRes(
    {
      ok: true,
      savedCount,
      results,
      ...(statsPayload ? { stats: statsPayload } : {}),
      anonId: effectiveAnon,
      contributorName: publicName,
    },
    acceptedNewItems.length > 0 ? 201 : 200,
    uidCookie(effectiveAnon, request)
  );
}
