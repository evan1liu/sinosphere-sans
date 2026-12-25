import {
  ALGO_VERSION,
  POINTS,
  PULL,
  applyDrawingToGlyph,
  fitBox,
  parseOrderKey,
  recomputeGlyphFromDrawings,
  resample,
  simplify,
} from '$lib/domain/averaging';
import type { GlyphState, StrokeGroup } from '$lib/domain/averagingTypes';
import type { ApplyDrawingSummary } from '$lib/domain/averagingLive';
import type { AtlasEntry, GlyphDetail, GlyphMeta, Point, Stroke } from '$lib/types';
import type { D1Database, D1GlyphRow } from './d1Types';

export const VALID_REGIONS = new Set(['cn', 'jp', 'kr', 'tw', 'hk', 'tw_hk', 'other']);
const MAX_CAS_ATTEMPTS = 8;
const SELF_HEAL_MILESTONES = new Set([4, 8, 12, 16, 24, 36, 50]);
const shouldSelfHeal = (n: number): boolean => SELF_HEAL_MILESTONES.has(n) || (n > 50 && n % 25 === 0);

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
  const vc = Object.keys(state.orderVariants || {}).filter((k) => !sc || parseOrderKey(k).length === sc).length;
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
    Object.entries(orderVariants).filter(([k]) => !sc || parseOrderKey(k).length === sc)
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

function buildGlyphRowValues(state: GlyphState, atlasEntry: StoredAtlasEntry, nowIso: string): unknown[] {
  return [
    state.char, state.drawingCount, state.strokeCount, state.dominantGroupKey || String(state.strokeCount || 0),
    JSON.stringify(state.meanStrokes || []), JSON.stringify(state.groups || {}), JSON.stringify(state.consensusOrder || []),
    typeof state.dominantShare === 'number' ? state.dominantShare : 100, JSON.stringify(state.orderVariants || {}),
    JSON.stringify(state.orderTimeline || []), JSON.stringify(atlasEntry), state.updatedAt || nowIso,
  ];
}

export async function persistHealedGlyph(db: D1Database, state: GlyphState, expectedVersion: number | undefined): Promise<boolean> {
  const nowIso = state.updatedAt || new Date().toISOString();
  const vals = buildGlyphRowValues(state, toAtlasEntry(state), nowIso);
  const writeRes = await db.prepare(
    `UPDATE glyphs SET char = ?, drawing_count = MAX(drawing_count, ?), stroke_count = ?, dominant_group_key = ?,
      mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
      order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
      version = version + 1 WHERE glyph_id = ? AND version = ?`
  ).bind(...vals, state.glyphId, Number(expectedVersion) || 0).run();
  return (writeRes?.meta?.changes || 0) === 1;
}

export async function applyDrawingWithCas(
  db: D1Database,
  meta: Pick<GlyphMeta, 'id' | 'char'>,
  strokes: Stroke[],
  { region, nowIso, ownerId = null, sessionId = null }: { region: string; nowIso: string; ownerId?: string | null; sessionId?: string | null }
): Promise<{ accepted: false; reason: string } | { accepted: true; nextState: GlyphState; atlasEntry: StoredAtlasEntry; summary: ApplyDrawingSummary }> {
  for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
    const existingRow = await db.prepare('SELECT * FROM glyphs WHERE glyph_id = ?').bind(meta.id).first<D1GlyphRow>();
    const currentState = existingRow ? deserializeGlyphRow(existingRow, meta) : emptyGlyphState(meta, null);
    const applied = applyDrawingToGlyph(currentState, strokes, { region, nowIso });
    if (!applied.accepted) return { accepted: false, reason: applied.reason };

    let nextState = applied.state;
    const needsHeal = shouldSelfHeal(nextState.drawingCount) || (nextState.drawingCount >= 3 && (currentState.algoVersion || 0) < ALGO_VERSION);
    if (needsHeal) {
      const rawRes = await db.prepare(
        `SELECT owner_id, session_id, region, strokes_json, created_at FROM drawings WHERE glyph_id = ? AND owner_id != 'migrated' ORDER BY created_at DESC LIMIT 200`
      ).bind(meta.id).all<Record<string, unknown>>();
      const rawRows = rawRes?.results || [];
      const combinedCount = rawRows.length + 1;
      if (combinedCount >= 3 && combinedCount >= Math.min(20, Math.ceil(nextState.drawingCount * 0.5))) {
        const combined = [...rawRows.reverse(), { ownerId, sessionId, region, strokes: applied.summary.drawnNormalized, createdAt: nowIso }];
        const healed = recomputeGlyphFromDrawings(meta, combined, { drawingCount: nextState.drawingCount });
        if (healed.strokeCount > 0 && healed.meanStrokes.length > 0) nextState = healed;
      }
    }
    const atlasEntry = toAtlasEntry(nextState);
    const vals = buildGlyphRowValues(nextState, atlasEntry, nowIso);
    const writeRes = !existingRow
      ? await db.prepare(
          `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
            mean_strokes_json, groups_json, consensus_order_json, dominant_share,
            order_variants_json, order_timeline_json, atlas_json, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(glyph_id) DO NOTHING`
        ).bind(meta.id, ...vals).run()
      : await db.prepare(
          `UPDATE glyphs SET char = ?, drawing_count = ?, stroke_count = ?, dominant_group_key = ?,
            mean_strokes_json = ?, groups_json = ?, consensus_order_json = ?, dominant_share = ?,
            order_variants_json = ?, order_timeline_json = ?, atlas_json = ?, updated_at = ?,
            version = version + 1 WHERE glyph_id = ? AND version = ?`
        ).bind(...vals, meta.id, Number(existingRow.version) || 0).run();
    if ((writeRes?.meta?.changes || 0) === 1) return { accepted: true, nextState, atlasEntry, summary: applied.summary };
    await new Promise((r) => setTimeout(r, 10 + Math.floor(Math.random() * 25)));
  }
  throw new Error('High contention saving glyph; please retry.');
}
