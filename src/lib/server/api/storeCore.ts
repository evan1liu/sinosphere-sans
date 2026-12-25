import {
  ALGO_VERSION,
  POINTS,
  PULL,
  applyDrawingToGlyph,
  fitBox,
  lineUpWithOrder,
  parseOrderKey,
  recomputeGlyphFromDrawings,
  resample,
  simplify,
} from '$lib/domain/averaging';
import { remapOrderVariantsAndTimeline, summarizeDominantOrderVariants } from '$lib/domain/averagingGroups';
import { OVERFLOW_ORDER_KEY, type GlyphState, type StrokeGroup } from '$lib/domain/averagingTypes';
import type { ApplyDrawingSummary } from '$lib/domain/averagingLive';
import type { AtlasEntry, GlyphDetail, GlyphMeta, Point, Stroke } from '$lib/types';
import type { D1Database, D1GlyphRow, ExecutionCtx } from './d1Types';

export const VALID_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const MAX_CAS_ATTEMPTS = 8;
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
  return { ...rest, dominantGroupKey: dominantGroupKey ?? undefined, orderVariants: filtered };
}

export function deserializeGlyphRow(row: D1GlyphRow, meta: Pick<GlyphMeta, 'id' | 'char'>): GlyphState {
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
    groups: safeJsonParse<Record<string, StrokeGroup>>(row.groups_json, {}),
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

export function buildGlyphRowValues(state: GlyphState, atlasEntry: StoredAtlasEntry, nowIso: string): unknown[] {
  return [
    state.char, state.drawingCount, state.strokeCount, state.dominantGroupKey || String(state.strokeCount || 0),
    JSON.stringify(state.meanStrokes || []), JSON.stringify(state.groups || {}), JSON.stringify(state.consensusOrder || []),
    typeof state.dominantShare === 'number' ? state.dominantShare : 100, JSON.stringify(state.orderVariants || {}),
    JSON.stringify(state.orderTimeline || []), JSON.stringify(atlasEntry), state.updatedAt || nowIso,
  ];
}

export function buildGlyphCasWriteStmt(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  existingRow: D1GlyphRow | null | undefined,
  nextState: GlyphState,
  atlasEntry: StoredAtlasEntry,
  nowIso: string
) {
  const vals = buildGlyphRowValues(nextState, atlasEntry, nowIso);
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

export async function persistHealedGlyph(db: D1Database, state: GlyphState, expectedVersion: number | undefined): Promise<boolean> {
  const nowIso = state.updatedAt || new Date().toISOString();
  const vals = buildGlyphRowValues(state, toAtlasEntry(state), nowIso);
  const writeRes = await runWithD1Retry(() =>
    db.prepare(
      `UPDATE glyphs SET char = ?, drawing_count = MAX(drawing_count, ?), stroke_count = ?, dominant_group_key = ?,
        mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
        order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
        version = version + 1 WHERE glyph_id = ? AND version = ?`
    ).bind(...vals, state.glyphId, Number(expectedVersion) || 0).run()
  );
  return (writeRes?.meta?.changes || 0) === 1;
}

/**
 * Merges a self-heal recompute into existing glyph state.
 * Only replaces lifetime orderVariants/orderTimeline when rawRows covered the complete history;
 * on partial windows (>= 200 or < drawingCount), performs a geometry-only heal and preserves
 * lifetime orderVariants/orderTimeline (remapping canonical stroke indices via Hungarian match
 * when strokeCount is unchanged so zero lifetime counts are ever wiped).
 */
export function applyHealToGlyphState(
  prevState: GlyphState,
  healed: GlyphState,
  isCompleteHistory: boolean
): GlyphState {
  if (healed.strokeCount <= 0 || healed.meanStrokes.length === 0) return prevState;
  if (isCompleteHistory) return healed;

  const hasExistingVariants = Object.keys(prevState.orderVariants || {}).length > 0;
  if (!hasExistingVariants) return healed;

  const drawingCount = Math.max(prevState.drawingCount || 0, healed.drawingCount || 0);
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
      orderVariants: remapped.orderVariants,
      orderTimeline: remapped.orderTimeline,
      consensusOrder: remapped.summary?.consensusOrder ?? healed.consensusOrder,
      dominantShare: remapped.summary?.dominantShare ?? healed.dominantShare,
    };
  }

  const existingSummary = summarizeDominantOrderVariants(prevState.orderVariants, healed.strokeCount);
  return {
    ...healed,
    drawingCount,
    orderVariants: prevState.orderVariants,
    orderTimeline: prevState.orderTimeline,
    consensusOrder: existingSummary?.consensusOrder ?? healed.consensusOrder,
    dominantShare: existingSummary?.dominantShare ?? healed.dominantShare,
  };
}

const activeHeals = new Set<string>();

/**
 * Offloads the 200-row drawings scan + recompute self-heal off the hot drawing write path
 * into ctx.waitUntil so POST /api/drawings never contends on read/write locks.
 */
export function scheduleDeferredGlyphHeal(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  ctx: ExecutionCtx | null | undefined
): void {
  if (!ctx?.waitUntil || activeHeals.has(meta.id)) return;
  activeHeals.add(meta.id);
  const task = (async () => {
    try {
      const [glyphRes, rawRes] = await db.batch([
        db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id),
        db.prepare(
          `SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id = ? AND owner_id != 'migrated' ORDER BY created_at DESC LIMIT 200`
        ).bind(meta.id),
      ]);
      const row = glyphRes.results?.[0] as unknown as D1GlyphRow | undefined;
      if (!row) return;
      const state = deserializeGlyphRow(row, meta);
      const rawRows = (rawRes.results || []) as Record<string, unknown>[];
      if (rawRows.length >= 3 && rawRows.length >= Math.min(20, Math.ceil(state.drawingCount * 0.5))) {
        const healed = recomputeGlyphFromDrawings(meta, [...rawRows].reverse(), { drawingCount: state.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
          const isCompleteHistory = rawRows.length < 200 && rawRows.length >= state.drawingCount;
          const merged = applyHealToGlyphState(state, healed, isCompleteHistory);
          await persistHealedGlyph(db, merged, row.version);
        }
      }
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
  }: {
    region: string;
    nowIso: string;
    ownerId?: string | null;
    sessionId?: string | null;
    ctx?: ExecutionCtx | null;
    deferHeal?: boolean;
  }
): Promise<{ accepted: false; reason: string } | { accepted: true; nextState: GlyphState; atlasEntry: StoredAtlasEntry; summary: ApplyDrawingSummary }> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const existingRow = await runWithD1Retry(() =>
      db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>()
    );
    const currentState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, null);
    const applied = applyDrawingToGlyph(currentState, strokes, { region, nowIso });
    if (!applied.accepted) return { accepted: false, reason: applied.reason };

    let nextState = applied.state;
    const needsHeal = shouldSelfHeal(nextState.drawingCount) || (nextState.drawingCount >= 3 && (currentState.algoVersion || 0) < ALGO_VERSION);
    if (needsHeal && !deferHeal) {
      const rawRes = await runWithD1Retry(() =>
        db.prepare(
          `SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id = ? AND owner_id != 'migrated' ORDER BY created_at DESC LIMIT 200`
        ).bind(meta.id).all<Record<string, unknown>>()
      );
      const rawRows = rawRes?.results || [];
      const combinedCount = rawRows.length + 1;
      if (combinedCount >= 3 && combinedCount >= Math.min(20, Math.ceil(nextState.drawingCount * 0.5))) {
        const combined = [...rawRows.reverse(), { ownerId, sessionId, region, strokes: applied.summary.drawnNormalized, createdAt: nowIso }];
        const healed = recomputeGlyphFromDrawings(meta, combined, { drawingCount: nextState.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) {
          const isCompleteHistory = rawRows.length < 200 && combined.length >= nextState.drawingCount;
          nextState = applyHealToGlyphState(nextState, healed, isCompleteHistory);
        }
      }
    }
    const atlasEntry = toAtlasEntry(nextState);
    const writeRes = await runWithD1Retry(() =>
      buildGlyphCasWriteStmt(db, meta, existingRow, nextState, atlasEntry, nowIso).run()
    );
    if ((writeRes?.meta?.changes || 0) === 1) {
      if (needsHeal && deferHeal) scheduleDeferredGlyphHeal(db, meta, ctx);
      return { accepted: true, nextState, atlasEntry, summary: applied.summary };
    }
    await new Promise((r) => setTimeout(r, 15 + Math.floor(Math.random() * 35)));
  }
  throw new Error('High contention saving glyph; please retry.');
}
