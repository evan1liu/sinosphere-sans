import {
  ALGO_VERSION,
  POINTS,
  PULL,
  fitBox,
  lineUpWithOrder,
  parseOrderKey,
  resample,
  simplify,
} from '$lib/domain/averaging';
import { applyDrawingToGlyphFast, recomputeGlyphFromDrawingsFast } from '$lib/server/wasmCore';
import {
  groupSupport,
  remapOrderVariantsAndTimeline,
  simplifySumToStrokes,
  summarizeDominantOrderVariants,
} from '$lib/domain/averagingGroups';
import { OVERFLOW_ORDER_KEY, linesOf, type GlyphState, type OrderVariantRecord, type StrokeGroup } from '$lib/domain/averagingTypes';
import {
  decodeGroupsPayload,
  encodeGroupsPayload,
  slimOrderTimelineForStorage,
} from '$lib/domain/strokeCodec';
import type { ApplyDrawingSummary } from '$lib/domain/averagingLive';
import type { AtlasEntry, GlyphDetail, GlyphMeta, Point, Stroke, StrokeCountStyleSummary } from '$lib/types';
import type { D1Database, D1GlyphRow, ExecutionCtx } from './d1Types';

export const VALID_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
export const PINNED_ATLAS_IDS = new Set(['U+611B', 'U+6F22', 'U+5B57', 'U+5708', 'U+5171', 'U+66F8']);
export const DISTINCT_NON_MIGRATED_OWNER_SQL = `COALESCE(NULLIF(owner_id, ''), id)`;
const MAX_CAS_ATTEMPTS = 8;

/**
 * Computes idempotent spam-corrected drawingCount:
 * - On V<=9 -> V10 upgrade, subtracts historical repeat-owner `spamExcess` while preserving any
 *   legitimate pre-D1 migrated counts (`>= distinctNonMigrated`).
 * - Once already at V10+, repeat writes never inflate `glyphs.drawing_count`, so never subtracts again.
 */
export function computeHonestDrawingCount(
  storedCount: number,
  algoVersion: number,
  rawNonMigrated: number,
  distinctNonMigrated: number
): { honestDrawingCount: number; spamExcess: number; allowCountDecrease: boolean } {
  const spamExcess = Math.max(0, rawNonMigrated - distinctNonMigrated);
  const wasPreV10 = (algoVersion || 0) < ALGO_VERSION;
  if (wasPreV10 && spamExcess > 0) {
    const honestDrawingCount = Math.max(distinctNonMigrated, storedCount - spamExcess);
    return { honestDrawingCount, spamExcess, allowCountDecrease: honestDrawingCount < storedCount };
  }
  return {
    honestDrawingCount: Math.max(distinctNonMigrated, storedCount),
    spamExcess,
    allowCountDecrease: false,
  };
}
const SELF_HEAL_MILESTONES = new Set([4, 8, 12, 16, 24, 36, 50, 100, 180]);
export const shouldSelfHeal = (n: number): boolean => SELF_HEAL_MILESTONES.has(n);

export function isRetryableD1Error(err: unknown): boolean {
  const msg = String((err as Error)?.message || err || '');
  return /overloaded|7429|SQLITE_BUSY|database is locked|timeout|temporarily unavailable|long-running import/i.test(msg);
}

export async function runWithD1Retry<T>(fn: () => Promise<T>, maxRetries = 3, baseMs = 120): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (!isRetryableD1Error(err) || attempt >= maxRetries) throw err;
      attempt++;
      const jitter = Math.floor(Math.random() * 80);
      await new Promise((r) => setTimeout(r, baseMs * Math.pow(2, attempt - 1) + jitter));
    }
  }
}

export interface StoredAtlasEntry extends AtlasEntry {
  v?: number;
}

export const sanitizeRegion = (region: unknown): string =>
  VALID_REGIONS.has(String(region || '')) ? String(region) : 'other';

export function sanitizeAnonId(raw: unknown): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  return cleaned.length >= 6 ? cleaned : `guest_${Math.random().toString(36).slice(2, 12)}`;
}

export function safeJsonParse<T>(str: unknown, fallback: T): T {
  if (!str || typeof str !== 'string') return fallback;
  try { return JSON.parse(str) as T; } catch { return fallback; }
}

export function emptyGlyphState(meta: Pick<GlyphMeta, 'id' | 'char'>, nowIso: string | null = null): GlyphState {
  return {
    glyphId: meta.id, char: meta.char, drawingCount: 0, strokeCount: 0,
    dominantGroupKey: '0', groups: {}, meanStrokes: [], consensusOrder: [],
    dominantShare: 100, orderVariants: {}, orderTimeline: [],
    algoVersion: ALGO_VERSION, updatedAt: nowIso,
  };
}

export function toAtlasEntry(state: GlyphState): StoredAtlasEntry {
  const compactStrokes: Stroke[] = (state.meanStrokes || []).map((s) =>
    s.map(([x, y]): Point => [Math.round(x), Math.round(y)])
  );
  const sc = state.strokeCount || compactStrokes.length;
  const vc = Object.keys(state.orderVariants || {}).filter(
    (k) => k !== OVERFLOW_ORDER_KEY && (!sc || parseOrderKey(k).length === sc)
  ).length;
  const v = Number(state.algoVersion) || 0;
  return {
    n: state.drawingCount, s: compactStrokes, o: state.consensusOrder, sh: state.dominantShare, vc,
    ...(v > 0 ? { v } : {}), u: state.updatedAt,
  };
}

export function compactAtlasEntry(entry: StoredAtlasEntry | null): AtlasEntry | null {
  if (!entry || !Array.isArray(entry.s)) return entry;
  const { v: _v, ...rest } = entry;
  return {
    ...rest,
    s: entry.s.map((st) => simplify(st, 10).map(([x, y]): Point => [Math.round(x), Math.round(y)])),
  };
}

export function buildStrokeCountBreakdown(
  state: GlyphState,
  dbStrokeCounts?: ReadonlyArray<{ strokeCount: number; count: number }> | null,
  opts: { allowLegacySingleFallback?: boolean } = {}
): StrokeCountStyleSummary[] {
  const domSc = state.strokeCount || (state.meanStrokes || []).length;
  const groupBySc = new Map<number, { totalCount: number; bestGroup: StrokeGroup; bestSupport: number }>();

  for (const [key, g] of Object.entries(state.groups || {})) {
    if (!g || !(g.n > 0) || !Array.isArray(g.sum)) continue;
    const sc = linesOf(key);
    if (!Number.isFinite(sc) || sc <= 0 || g.sum.length !== sc) continue;
    const sup = groupSupport(g);
    const existing = groupBySc.get(sc);
    if (!existing) {
      groupBySc.set(sc, { totalCount: sup, bestGroup: g, bestSupport: sup });
    } else {
      existing.totalCount += sup;
      if (sup > existing.bestSupport || (sup === existing.bestSupport && g.n > existing.bestGroup.n)) {
        existing.bestGroup = g;
        existing.bestSupport = sup;
      }
    }
  }

  const resolveStyle = (sc: number, count: number): StrokeCountStyleSummary => {
    const grp = groupBySc.get(sc);
    let meanStrokes: Stroke[] | undefined;
    if (sc === domSc && Array.isArray(state.meanStrokes) && state.meanStrokes.length === sc) {
      meanStrokes = state.meanStrokes;
    } else if (grp) {
      meanStrokes = simplifySumToStrokes(grp.bestGroup.sum, grp.bestGroup.n);
    }

    let consensusOrder: number[] | undefined;
    if (sc === domSc && Array.isArray(state.consensusOrder) && state.consensusOrder.length === sc) {
      consensusOrder = state.consensusOrder;
    } else {
      const varSummary = summarizeDominantOrderVariants(state.orderVariants, sc);
      if (varSummary && varSummary.consensusOrder.length === sc) {
        consensusOrder = varSummary.consensusOrder;
      } else if (meanStrokes && meanStrokes.length === sc) {
        consensusOrder = Array.from({ length: sc }, (_, i) => i);
      }
    }

    return {
      strokeCount: sc,
      count,
      ...(meanStrokes && meanStrokes.length === sc ? { meanStrokes } : {}),
      ...(consensusOrder && consensusOrder.length === sc ? { consensusOrder } : {}),
    };
  };

  const dbRows = Array.isArray(dbStrokeCounts)
    ? dbStrokeCounts
        .map((r) => ({ strokeCount: Math.trunc(Number(r.strokeCount) || 0), count: Math.trunc(Number(r.count) || 0) }))
        .filter((r) => r.strokeCount > 0 && r.count > 0)
    : [];

  if (dbRows.length > 0) {
    const merged = new Map<number, number>();
    for (const r of dbRows) merged.set(r.strokeCount, (merged.get(r.strokeCount) || 0) + r.count);
    return Array.from(merged.entries())
      .sort((a, b) => b[1] - a[1] || b[0] - a[0])
      .slice(0, 32)
      .map(([sc, cnt]) => resolveStyle(sc, cnt));
  }

  if (groupBySc.size > 0) {
    return Array.from(groupBySc.entries())
      .map(([sc, info]) => [sc, Math.max(1, Math.round(info.totalCount))] as const)
      .sort((a, b) => b[1] - a[1] || b[0] - a[0])
      .slice(0, 32)
      .map(([sc, cnt]) => resolveStyle(sc, cnt));
  }

  if (opts.allowLegacySingleFallback && domSc > 0 && (state.drawingCount || 0) > 0) {
    return [resolveStyle(domSc, state.drawingCount)];
  }

  return [];
}

export function toPublicGlyph(state: GlyphState): GlyphDetail {
  const { groups: _g, algoVersion: _v, orderVariants = {}, dominantGroupKey, ...rest } = state;
  const sc = state.strokeCount || (state.meanStrokes || []).length;
  const filtered = Object.fromEntries(
    Object.entries(orderVariants).filter(([k, v]) => {
      if (k === OVERFLOW_ORDER_KEY) {
        return (v?.count || 0) > 0 && (!sc || !v?.strokeCount || v.strokeCount === sc);
      }
      return !sc || parseOrderKey(k).length === sc;
    })
  );
  const breakdown = buildStrokeCountBreakdown(state);
  return {
    ...rest,
    dominantGroupKey: dominantGroupKey ?? undefined,
    orderVariants: filtered,
    ...(breakdown.length > 0 ? { strokeCountBreakdown: breakdown } : {}),
  };
}

export async function deserializeGlyphRow(row: D1GlyphRow, meta: Pick<GlyphMeta, 'id' | 'char'>): Promise<GlyphState> {
  const meanStrokes = safeJsonParse<Stroke[]>(row.mean_strokes_json, []);
  const consensusOrder = safeJsonParse<number[]>(row.consensus_order_json, []);
  const atlas = safeJsonParse<StoredAtlasEntry | null>(row.atlas_json, null);
  return {
    glyphId: row.glyph_id || meta.id,
    char: row.char || meta.char,
    drawingCount: Number(row.drawing_count) || 0,
    strokeCount: Number(row.stroke_count) || meanStrokes.length,
    dominantGroupKey: row.dominant_group_key || String(meanStrokes.length),
    meanStrokes,
    groups: await decodeGroupsPayload(row.groups_json),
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

export function reconstructGroupsFromPublicGlyph(glyph: Partial<GlyphState>): Record<string, StrokeGroup> {
  if (glyph.groups && typeof glyph.groups === 'object' && Object.keys(glyph.groups).length > 0) return glyph.groups;
  const meanStrokes = Array.isArray(glyph.meanStrokes) ? glyph.meanStrokes : [];
  if (meanStrokes.length === 0) return {};
  const count = Math.max(1, Number(glyph.drawingCount) || 1);
  const weight = Math.round(((1 - Math.pow(1 - PULL, count)) / PULL) * 10000) / 10000;
  const resampled = fitBox(meanStrokes).map((s) => resample(s, POINTS));
  const key = glyph.dominantGroupKey || String(meanStrokes.length);
  return {
    [key]: {
      n: weight,
      sum: resampled.map((line) => line.map(([x, y]): Point => [Math.round(x * weight * 10) / 10, Math.round(y * weight * 10) / 10])),
    },
  };
}

export function buildSlimAtlasJson(state: Pick<GlyphState, 'algoVersion'>): string {
  const v = Number(state.algoVersion) || 0;
  return v > 0 ? JSON.stringify({ v }) : '{}';
}

export function buildAtlasJsonForStorage(
  state: Pick<GlyphState, 'glyphId' | 'algoVersion'>,
  atlasEntry: StoredAtlasEntry,
  binaryWrites = false
): string {
  return binaryWrites || !PINNED_ATLAS_IDS.has(state.glyphId)
    ? buildSlimAtlasJson(state)
    : JSON.stringify(atlasEntry);
}

export function buildGlyphRowValues(state: GlyphState, atlasEntry: StoredAtlasEntry, nowIso: string): unknown[] {
  return [
    state.char, state.drawingCount, state.strokeCount, state.dominantGroupKey || String(state.strokeCount || 0),
    JSON.stringify(state.meanStrokes || []), JSON.stringify(state.groups || {}), JSON.stringify(state.consensusOrder || []),
    typeof state.dominantShare === 'number' ? state.dominantShare : 100, JSON.stringify(state.orderVariants || {}),
    JSON.stringify(slimOrderTimelineForStorage(state.orderTimeline)), buildAtlasJsonForStorage(state, atlasEntry, false), state.updatedAt || nowIso,
  ];
}

export async function buildGlyphRowValuesAsync(
  state: GlyphState,
  atlasEntry: StoredAtlasEntry,
  nowIso: string,
  binaryWrites = false
): Promise<unknown[]> {
  return [
    state.char, state.drawingCount, state.strokeCount, state.dominantGroupKey || String(state.strokeCount || 0),
    JSON.stringify(state.meanStrokes || []), await encodeGroupsPayload(state.groups || {}, binaryWrites), JSON.stringify(state.consensusOrder || []),
    typeof state.dominantShare === 'number' ? state.dominantShare : 100, JSON.stringify(state.orderVariants || {}),
    JSON.stringify(slimOrderTimelineForStorage(state.orderTimeline)), buildAtlasJsonForStorage(state, atlasEntry, binaryWrites), state.updatedAt || nowIso,
  ];
}

export async function buildGlyphCasWriteStmt(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  existingRow: D1GlyphRow | null | undefined,
  nextState: GlyphState,
  atlasEntry: StoredAtlasEntry,
  nowIso: string,
  binaryWrites = false
) {
  const vals = await buildGlyphRowValuesAsync(nextState, atlasEntry, nowIso, binaryWrites);
  return !existingRow
    ? db.prepare(
        `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
          mean_strokes_json, groups_json, consensus_order_json, dominant_share,
          order_variants_json, order_timeline_json, atlas_json, version, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(glyph_id) DO NOTHING`
      ).bind(meta.id, ...vals)
    : db.prepare(
        `UPDATE glyphs SET char = ?, drawing_count = ?, stroke_count = ?, dominant_group_key = ?,
          mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
          order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
          version = version + 1 WHERE glyph_id = ? AND version = ?`
      ).bind(...vals, meta.id, Number(existingRow.version) || 0);
}

export async function persistHealedGlyph(
  db: D1Database,
  state: GlyphState,
  expectedVersion: number | undefined,
  binaryWrites = false,
  allowCountDecrease = false
): Promise<boolean> {
  const nowIso = state.updatedAt || new Date().toISOString();
  const vals = await buildGlyphRowValuesAsync(state, toAtlasEntry(state), nowIso, binaryWrites);
  const countExpr = allowCountDecrease ? '?' : 'MAX(drawing_count, ?)';
  const writeRes = await runWithD1Retry(() =>
    db.prepare(
      `UPDATE glyphs SET char = ?, drawing_count = ${countExpr}, stroke_count = ?, dominant_group_key = ?,
        mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
        order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
        version = version + 1 WHERE glyph_id = ? AND version = ?`
    ).bind(...vals, state.glyphId, Number(expectedVersion) || 0).run()
  );
  return (writeRes?.meta?.changes || 0) === 1;
}

/**
 * Merges a self-heal recompute into existing glyph state.
 * Only replaces lifetime orderVariants/orderTimeline when rawRows covered the complete history
 * or when the winning stroke count itself changed; on partial windows (>= 200 or < drawingCount)
 * with the same strokeCount, performs a geometry-only heal and preserves lifetime
 * orderVariants/orderTimeline (remapping canonical stroke indices via Hungarian match so zero
 * lifetime counts are ever wiped).
 */
export function applyHealToGlyphState(
  prevState: GlyphState,
  healed: GlyphState,
  isCompleteHistory: boolean,
  allowCountDecrease = false
): GlyphState {
  if (healed.strokeCount <= 0 || healed.meanStrokes.length === 0) return prevState;
  if (isCompleteHistory) return healed;

  const hasExistingVariants = Object.keys(prevState.orderVariants || {}).length > 0;
  if (!hasExistingVariants) return healed;

  const mergeAltSideOrderVariants = (
    base: Record<string, OrderVariantRecord>,
    fromExtra: Record<string, OrderVariantRecord>,
    domSc: number
  ): Record<string, OrderVariantRecord> => {
    const out: Record<string, OrderVariantRecord> = { ...base };
    const existingSideStrokeCounts = new Set(
      Object.keys(out)
        .filter((k) => k !== OVERFLOW_ORDER_KEY)
        .map((k) => parseOrderKey(k).length)
        .filter((len) => len > 0 && len !== domSc)
    );
    let sideCount = Object.keys(out).filter((k) => k !== OVERFLOW_ORDER_KEY && parseOrderKey(k).length !== domSc).length;
    for (const [k, v] of Object.entries(fromExtra || {})) {
      if (sideCount >= 24) break;
      if (k === OVERFLOW_ORDER_KEY || !v) continue;
      const len = parseOrderKey(k).length;
      if (len <= 0 || len === domSc || existingSideStrokeCounts.has(len) || out[k]) continue;
      out[k] = { ...v, regions: { ...(v.regions || {}) } };
      sideCount++;
    }
    return out;
  };

  const drawingCount = allowCountDecrease
    ? (healed.drawingCount || 0)
    : Math.max(prevState.drawingCount || 0, healed.drawingCount || 0);
  const oldMean = prevState.meanStrokes || [];
  if (healed.strokeCount === prevState.strokeCount && oldMean.length === healed.strokeCount && oldMean.length > 0) {
    const oldResampled = fitBox(oldMean).map((s) => resample(s, POINTS));
    const newResampled = fitBox(healed.meanStrokes).map((s) => resample(s, POINTS));
    const match = lineUpWithOrder(oldResampled, newResampled, false, true);
    const remapped = remapOrderVariantsAndTimeline(
      prevState.orderVariants,
      prevState.orderTimeline,
      match.drawnOrderOfCanonical,
      healed.strokeCount
    );
    return {
      ...healed,
      drawingCount,
      orderVariants: mergeAltSideOrderVariants(remapped.orderVariants, healed.orderVariants, healed.strokeCount),
      orderTimeline: remapped.orderTimeline,
      consensusOrder: remapped.summary?.consensusOrder ?? healed.consensusOrder,
      dominantShare: remapped.summary?.dominantShare ?? healed.dominantShare,
    };
  }

  // Winning strokeCount changed (e.g. stale 3-stroke majority -> 4-stroke majority): adopt healed's
  // canonically indexed dominant orderVariants, timeline, consensusOrder, and dominantShare while
  // keeping healed's freshly aligned alt-group orders and any non-conflicting prior side variants.
  return {
    ...healed,
    drawingCount,
    orderVariants: mergeAltSideOrderVariants(healed.orderVariants, prevState.orderVariants, healed.strokeCount),
    orderTimeline: healed.orderTimeline,
    consensusOrder: healed.consensusOrder,
    dominantShare: healed.dominantShare,
  };
}

const activeHeals = new Set<string>();

/**
 * Recomputes and persists a glyph from the latest 200 distinct owners' newest drawings.
 * Used by both deferred background heals and repeat-owner vote updates.
 */
export async function runGlyphHealFromDb(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  { binaryWrites = false, forceMinRows = 3 }: { binaryWrites?: boolean; forceMinRows?: number } = {}
): Promise<{ state: GlyphState; persisted: boolean; allowCountDecrease: boolean } | null> {
  const [glyphRes, rawRes, cntRes] = await runWithD1Retry(() =>
    db.batch([
      db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id),
      db
        .prepare(
          `SELECT owner_id, session_id, region, strokes_json, MAX(created_at) AS created_at
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
           ORDER BY created_at DESC LIMIT 200`
        )
        .bind(meta.id),
      db
        .prepare(
          `SELECT COUNT(*) AS raw_cnt, COUNT(DISTINCT ${DISTINCT_NON_MIGRATED_OWNER_SQL}) AS distinct_cnt
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'`
        )
        .bind(meta.id),
    ])
  );
  const row = glyphRes.results?.[0] as unknown as D1GlyphRow | undefined;
  if (!row) return null;
  const state = await deserializeGlyphRow(row, meta);
  const rawRows = (rawRes.results || []) as Record<string, unknown>[];
  const cntRow = (cntRes.results?.[0] || {}) as { raw_cnt?: number; distinct_cnt?: number };
  const rawNonMigrated = Number(cntRow.raw_cnt) || rawRows.length;
  const distinctNonMigrated = Number(cntRow.distinct_cnt) || rawRows.length;
  const { honestDrawingCount, spamExcess, allowCountDecrease } = computeHonestDrawingCount(
    state.drawingCount,
    state.algoVersion || 0,
    rawNonMigrated,
    distinctNonMigrated
  );
  const minWindow = Math.min(20, Math.ceil(honestDrawingCount * 0.5));
  const qualifies =
    (rawRows.length >= forceMinRows && rawRows.length >= minWindow) ||
    (allowCountDecrease && rawRows.length >= 1);
  if (!qualifies) return { state, persisted: false, allowCountDecrease: false };

  const healed = recomputeGlyphFromDrawingsFast(meta, [...rawRows].reverse(), { drawingCount: honestDrawingCount });
  if (healed.strokeCount <= 0 || healed.meanStrokes.length === 0) {
    return { state, persisted: false, allowCountDecrease: false };
  }
  const isCompleteHistory =
    (rawRows.length < 200 && rawRows.length >= honestDrawingCount) ||
    (allowCountDecrease && spamExcess > 0 && rawRows.length < 200);
  const merged = applyHealToGlyphState(state, healed, isCompleteHistory, allowCountDecrease);
  const persisted = await persistHealedGlyph(db, merged, row.version, binaryWrites, allowCountDecrease);
  return { state: merged, persisted, allowCountDecrease };
}

/**
 * Offloads the 200-row distinct-owner drawings scan + recompute self-heal off the hot drawing write path
 * into ctx.waitUntil so POST /api/drawings never contends on read/write locks.
 */
export function scheduleDeferredGlyphHeal(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  ctx: ExecutionCtx | null | undefined,
  binaryWrites = false,
  opts: { forceMinRows?: number; onHealed?: (state: GlyphState, allowCountDecrease: boolean) => void } = {}
): void {
  if (!ctx?.waitUntil || activeHeals.has(meta.id)) return;
  activeHeals.add(meta.id);
  const task = (async () => {
    try {
      const res = await runGlyphHealFromDb(db, meta, { binaryWrites, forceMinRows: opts.forceMinRows ?? 3 });
      if (res?.persisted && opts.onHealed) opts.onHealed(res.state, res.allowCountDecrease);
    } catch { /* non-fatal background self-heal */ } finally {
      activeHeals.delete(meta.id);
    }
  })();
  ctx.waitUntil(task);
}

export async function applyDrawingWithCas(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  strokes: Stroke[],
  {
    region,
    nowIso,
    ownerId = null,
    sessionId = null,
    ctx = null,
    deferHeal = Boolean(ctx?.waitUntil),
    binaryWrites = false,
  }: {
    region: string;
    nowIso: string;
    ownerId?: string | null;
    sessionId?: string | null;
    ctx?: ExecutionCtx | null;
    deferHeal?: boolean;
    binaryWrites?: boolean;
  }
): Promise<{ accepted: false; reason: string } | { accepted: true; nextState: GlyphState; atlasEntry: StoredAtlasEntry; summary: ApplyDrawingSummary }> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const existingRow = await runWithD1Retry(() =>
      db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>()
    );
    const currentState = existingRow ? await deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, null);
    const applied = applyDrawingToGlyphFast(currentState, strokes, { region, nowIso });
    if (!applied.accepted) return { accepted: false, reason: applied.reason };

    let nextState = applied.state;
    const needsHeal = shouldSelfHeal(nextState.drawingCount) || (nextState.drawingCount >= 3 && (currentState.algoVersion || 0) < ALGO_VERSION);
    if (needsHeal && !deferHeal) {
      const rawRes = await runWithD1Retry(() =>
        db.prepare(
          `SELECT owner_id, session_id, region, strokes_json, MAX(created_at) AS created_at
           FROM drawings
           WHERE glyph_id = ? AND owner_id != 'migrated'
           GROUP BY ${DISTINCT_NON_MIGRATED_OWNER_SQL}
           ORDER BY created_at DESC LIMIT 200`
        ).bind(meta.id).all<Record<string, unknown>>()
      );
      const rawRows = rawRes?.results || [];
      const combinedCount = rawRows.length + 1;
      if (combinedCount >= 3 && combinedCount >= Math.min(20, Math.ceil(nextState.drawingCount * 0.5))) {
        const combined = [...rawRows.reverse(), { ownerId, sessionId, region, strokes: applied.summary.drawnNormalized, createdAt: nowIso }];
        const healed = recomputeGlyphFromDrawingsFast(meta, combined, { drawingCount: nextState.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
          const isCompleteHistory = rawRows.length < 200 && combined.length >= nextState.drawingCount;
          nextState = applyHealToGlyphState(nextState, healed, isCompleteHistory);
        }
      }
    }
    const atlasEntry = toAtlasEntry(nextState);
    const stmt = await buildGlyphCasWriteStmt(db, meta, existingRow, nextState, atlasEntry, nowIso, binaryWrites);
    const writeRes = await runWithD1Retry(() => stmt.run());
    if ((writeRes?.meta?.changes || 0) === 1) {
      if (needsHeal && deferHeal) scheduleDeferredGlyphHeal(db, meta, ctx, binaryWrites);
      return { accepted: true, nextState, atlasEntry, summary: applied.summary };
    }
    await new Promise((r) => setTimeout(r, 15 + Math.floor(Math.random() * 35)));
  }
  throw new Error('High contention saving glyph; please retry.');
}
