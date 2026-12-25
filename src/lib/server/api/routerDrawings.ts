import { CATALOG_BY_ID } from '$lib/server/catalog';
import { ALGO_VERSION, orderKeyFromArray, recomputeGlyphFromDrawings, validateStrokes } from '$lib/domain/averaging';
import { computeRegionalShowdown } from '$lib/domain/regionalShowdown';
import type { GlyphDetail, Stroke } from '$lib/types';
import type { D1Database, D1GlyphRow, D1LetterRow, ExecutionCtx, WorkerEnv } from './d1Types';
import {
  applyDrawingWithCas,
  deserializeGlyphRow,
  emptyGlyphState,
  persistHealedGlyph,
  sanitizeRegion,
  toAtlasEntry,
  toPublicGlyph,
} from './storeCore';
import { queryStatsSummary } from './storeQueries';
import {
  LIVE_STATS_TTL_MS,
  cachedJson,
  checkAnonRateLimit,
  edgeKey,
  getEdgeCache,
  jsonRes,
  liveStatsCache,
  makeShortId,
  normRegionBucket,
  resolveAnonId,
  setIsoCacheEntry,
  setLiveStatsCache,
  uidCookie,
} from './routerCache';

const VALID_PAPERS = new Set(['washi', 'lined', 'genko', 'sakura', 'night']);
const VALID_INKS = new Set(['sumi', 'indigo', 'sepia', 'order']);
const VALID_SEALS = new Set(['gong', 'ai', 'fu', 'hua']);

export async function queryGlyphDetailFromDb(
  db: D1Database,
  glyphId: string,
  ctx: ExecutionCtx | null = null
): Promise<GlyphDetail | null> {
  const meta = CATALOG_BY_ID[glyphId];
  if (!meta) return null;
  const [glyphRes, rawRes] = await db.batch([
    db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(glyphId),
    db.prepare(`SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id = ? AND owner_id != 'migrated' ORDER BY created_at DESC LIMIT 200`).bind(glyphId),
  ]);
  const row = glyphRes.results?.[0] as unknown as D1GlyphRow | undefined;
  let state = row ? deserializeGlyphRow(row, meta) : emptyGlyphState(meta, null);
  const rawRows = (rawRes.results || []) as Record<string, unknown>[];
  if (
    row &&
    (state.algoVersion || 0) < ALGO_VERSION &&
    state.drawingCount >= 2 &&
    rawRows.length >= 2 &&
    rawRows.length >= Math.min(20, Math.ceil(state.drawingCount * 0.5))
  ) {
    const healed = recomputeGlyphFromDrawings(meta, [...rawRows].reverse(), { drawingCount: state.drawingCount });
    if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
      state = healed;
      const persist = persistHealedGlyph(db, healed, row.version).catch(() => {});
      if (ctx?.waitUntil) ctx.waitUntil(persist);
      else await persist;
    }
  }
  const pub = toPublicGlyph(state);
  if (rawRows.length > 0) pub.regionalShowdown = computeRegionalShowdown(state, rawRows) ?? undefined;
  return pub;
}

export async function handleGlyphGet(db: D1Database, glyphId: string, ctx: ExecutionCtx | null): Promise<Response> {
  if (!CATALOG_BY_ID[glyphId]) return jsonRes({ ok: false, error: 'Unknown glyph.' }, 404);
  return await cachedJson(`/api/glyphs/${encodeURIComponent(glyphId)}`, { isoTtlMs: 8000, edgeTtlSec: 10, swrSec: 30 }, ctx, async () => {
    const glyph = await queryGlyphDetailFromDb(db, glyphId, ctx);
    return { ok: true, glyph };
  });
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
  const row = await db.prepare('SELECT id, to_name, from_name, body, paper, ink, dir, seal, views, created_at FROM letters WHERE id = ?').bind(id).first<D1LetterRow>();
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

export async function handleDrawingsPost(request: Request, db: D1Database, ctx: ExecutionCtx | null): Promise<Response> {
  if (!checkAnonRateLimit(request)) return jsonRes({ ok: false, error: 'Too many drawings in a short time. Please pause a moment.' }, 429);
  const body = ((await request.json().catch(() => null)) || {}) as { glyphId?: string; strokes?: Stroke[]; region?: string; displayName?: string; anonId?: string; sessionId?: string };
  const meta = body.glyphId ? CATALOG_BY_ID[body.glyphId] : undefined;
  if (!meta) return jsonRes({ ok: false, error: 'Invalid character selected.' }, 400);
  const strokeCheck = validateStrokes(body.strokes as Stroke[]);
  if (!strokeCheck.ok) return jsonRes({ ok: false, error: strokeCheck.reason }, 422);

  const cleanRegion = sanitizeRegion(body.region ?? 'other');
  const nowIso = new Date().toISOString();
  const effectiveAnon = await resolveAnonId(db, request, body.anonId);
  const anonKey = `anon_${effectiveAnon}`;
  const cleanSessionId = String(body.sessionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || null;
  const trimmedName = String(body.displayName || '').replace(/[\r\n\t<>]/g, ' ').trim().slice(0, 48);
  const publicName = trimmedName || 'Anonymous';

  if (cleanSessionId) {
    const dup = await db.prepare('SELECT id, matched_order FROM drawings WHERE session_id = ? AND owner_id = ? AND glyph_id = ? LIMIT 1')
      .bind(cleanSessionId, anonKey, meta.id).first<{ id: string; matched_order?: string }>();
    if (dup) {
      const existingRow = await db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>();
      const existingState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, nowIso);
      const freshStats = liveStatsCache?.stats || (await queryStatsSummary(db));
      const consensusKey = orderKeyFromArray(existingState.consensusOrder || []);
      return jsonRes({
        ok: true, accepted: true, deduplicated: true, glyph: toPublicGlyph(existingState), atlasEntry: toAtlasEntry(existingState),
        summary: { matchedOrder: dup.matched_order || consensusKey, consensusOrder: consensusKey, matchedConsensus: (dup.matched_order || consensusKey) === consensusKey, orderSwitched: false, dominantShare: existingState.dominantShare, avgDistance: 0 },
        stats: { ...freshStats, updatedAt: existingState.updatedAt || nowIso }, drawingId: dup.id, anonId: effectiveAnon, contributorName: publicName,
      }, 200, uidCookie(effectiveAnon, request));
    }
  }

  const cas = await applyDrawingWithCas(db, meta, body.strokes as Stroke[], { region: cleanRegion, nowIso, ownerId: anonKey, sessionId: cleanSessionId });
  if (!cas.accepted) return jsonRes({ ok: false, error: cas.reason }, 422);

  const drawingId = crypto.randomUUID();
  const cacheWarm = Boolean(liveStatsCache && Date.now() < liveStatsCache.expiresAt);
  const prevCredit = cacheWarm ? await db.prepare('SELECT region, drawing_count FROM wall_credits WHERE id = ?').bind(anonKey).first<{ region?: string; drawing_count?: number }>() : null;

  await db.batch([
    db.prepare(
      `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(id) DO UPDATE SET
         display_name = CASE WHEN excluded.is_anonymous = 0 THEN excluded.display_name ELSE wall_credits.display_name END,
         is_anonymous = CASE WHEN excluded.is_anonymous = 0 THEN 0 ELSE wall_credits.is_anonymous END,
         region = excluded.region, drawing_count = wall_credits.drawing_count + 1, updated_at = excluded.updated_at`
    ).bind(anonKey, publicName, trimmedName ? 0 : 1, cleanRegion, nowIso),
    db.prepare(
      `INSERT INTO drawings (id, owner_id, session_id, contributor_name, glyph_id, char, region, strokes_json, matched_order, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(drawingId, anonKey, cleanSessionId, publicName, meta.id, meta.char, cleanRegion, JSON.stringify(cas.summary.drawnNormalized), cas.summary.matchedOrder, nowIso),
  ]);

  let statsPayload: Record<string, unknown>;
  if (cacheWarm && liveStatsCache?.stats) {
    const s = liveStatsCache.stats;
    const nextBucket = normRegionBucket(cleanRegion);
    const prevCount = Number(prevCredit?.drawing_count) || 0;
    s.totalDrawings = Math.max(s.totalDrawings + 1, cas.nextState.drawingCount);
    if (cas.nextState.drawingCount === 1) s.uniqueDrawn = (Number(s.uniqueDrawn) || 0) + 1;
    if (prevCount <= 0) { s.totalContributors += 1; s.regionContributors[nextBucket] += 1; s.regionDrawings[nextBucket] += 1; }
    else {
      const prevBucket = normRegionBucket(prevCredit?.region);
      if (prevBucket !== nextBucket) {
        s.regionContributors[prevBucket] = Math.max(0, s.regionContributors[prevBucket] - 1);
        s.regionContributors[nextBucket] += 1;
        s.regionDrawings[prevBucket] = Math.max(0, s.regionDrawings[prevBucket] - prevCount);
        s.regionDrawings[nextBucket] += prevCount + 1;
      } else s.regionDrawings[nextBucket] += 1;
    }
    statsPayload = { totalDrawings: s.totalDrawings, totalContributors: s.totalContributors, uniqueDrawn: Number(s.uniqueDrawn) || 0, regionContributors: { ...s.regionContributors }, regionDrawings: { ...s.regionDrawings }, updatedAt: nowIso };
  } else {
    const fresh = await queryStatsSummary(db);
    setLiveStatsCache({ stats: fresh, expiresAt: Date.now() + LIVE_STATS_TTL_MS });
    statsPayload = { totalDrawings: Math.max(fresh.totalDrawings, cas.nextState.drawingCount), totalContributors: fresh.totalContributors, uniqueDrawn: fresh.uniqueDrawn, regionContributors: { ...fresh.regionContributors }, regionDrawings: { ...fresh.regionDrawings }, updatedAt: nowIso };
  }

  const publicGlyph = toPublicGlyph(cas.nextState);
  const glyphPath = `/api/glyphs/${encodeURIComponent(meta.id)}`;
  setIsoCacheEntry(glyphPath, JSON.stringify({ ok: true, glyph: publicGlyph }), 8000);
  const edge = getEdgeCache();
  if (edge && ctx?.waitUntil) ctx.waitUntil(edge.delete(edgeKey(glyphPath)));

  return jsonRes({ ok: true, accepted: true, glyph: publicGlyph, atlasEntry: cas.atlasEntry, summary: cas.summary, stats: statsPayload, drawingId, anonId: effectiveAnon, contributorName: publicName }, 201, uidCookie(effectiveAnon, request));
}
