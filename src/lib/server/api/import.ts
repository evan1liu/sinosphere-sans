import { CATALOG_BY_ID } from '$lib/server/catalog';
import { validateStrokes } from '$lib/domain/averaging';
import type { GlyphState } from '$lib/domain/averagingTypes';
import {
  decodeStrokesPayload,
  encodeGroupsPayload,
  encodeStrokesPayload,
  slimOrderTimelineForStorage,
} from '$lib/domain/strokeCodec';
import type { Stroke } from '$lib/types';
import type { D1Database, D1PreparedStatement } from './d1Types';
import {
  applyDrawingWithCas,
  buildAtlasJsonForStorage,
  reconstructGroupsFromPublicGlyph,
  sanitizeRegion,
  toAtlasEntry,
} from './storeCore';

export async function runAdminImport(
  db: D1Database,
  rawBody: unknown,
  binaryWrites = false
): Promise<Record<string, unknown> | null> {
  const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Record<string, unknown>;
  const mode = String(body.mode || 'snapshot');
  const nowIso = new Date().toISOString();

  if (mode === 'snapshot') {
    const stmts: D1PreparedStatement[] = [];
    const updatedGlyphIds: string[] = [];
    let importedGlyphs = 0;

    for (const rawG of Array.isArray(body.glyphs) ? body.glyphs : []) {
      const g = rawG as Partial<GlyphState> & { glyphId?: string };
      const meta = g.glyphId ? CATALOG_BY_ID[g.glyphId] : undefined;
      if (!meta || !(Number(g.drawingCount) > 0)) continue;
      const meanStrokes: Stroke[] = Array.isArray(g.meanStrokes) ? g.meanStrokes : [];
      const state: GlyphState = {
        glyphId: meta.id, char: meta.char, drawingCount: Number(g.drawingCount),
        strokeCount: Number(g.strokeCount) || meanStrokes.length,
        dominantGroupKey: g.dominantGroupKey || String(meanStrokes.length),
        meanStrokes, groups: reconstructGroupsFromPublicGlyph(g),
        consensusOrder: Array.isArray(g.consensusOrder) && g.consensusOrder.length === meanStrokes.length ? g.consensusOrder : meanStrokes.map((_, i) => i),
        dominantShare: typeof g.dominantShare === 'number' ? g.dominantShare : 100,
        orderVariants: g.orderVariants || {}, orderTimeline: Array.isArray(g.orderTimeline) ? g.orderTimeline : [],
        algoVersion: Number(g.algoVersion) || 0,
        updatedAt: g.updatedAt || nowIso,
      };
      stmts.push(
        db.prepare(
          `INSERT INTO glyphs (glyph_id, char, drawing_count, stroke_count, dominant_group_key,
            mean_strokes_json, groups_json, consensus_order_json, dominant_share,
            order_variants_json, order_timeline_json, atlas_json, version, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT(glyph_id) DO UPDATE SET
            drawing_count = MAX(glyphs.drawing_count, excluded.drawing_count), stroke_count = excluded.stroke_count,
            dominant_group_key = excluded.dominant_group_key, mean_strokes_json = excluded.mean_strokes_json,
            groups_json = excluded.groups_json, consensus_order_json = excluded.consensus_order_json,
            dominant_share = excluded.dominant_share, order_variants_json = excluded.order_variants_json,
            order_timeline_json = excluded.order_timeline_json, atlas_json = excluded.atlas_json,
            version = glyphs.version + 1, updated_at = excluded.updated_at`
        ).bind(
          state.glyphId, state.char, state.drawingCount, state.strokeCount, state.dominantGroupKey,
          JSON.stringify(state.meanStrokes), await encodeGroupsPayload(state.groups, binaryWrites), JSON.stringify(state.consensusOrder),
          state.dominantShare, JSON.stringify(state.orderVariants), JSON.stringify(slimOrderTimelineForStorage(state.orderTimeline)),
          buildAtlasJsonForStorage(state, toAtlasEntry(state), binaryWrites), state.updatedAt
        )
      );
      updatedGlyphIds.push(state.glyphId);
      importedGlyphs++;
    }

    const wallCredits = Array.isArray(body.wallCredits) ? body.wallCredits : [];
    for (const rawC of wallCredits) {
      const c = rawC as { id?: string; displayName?: string; isAnonymous?: boolean; region?: string; drawingCount?: number; updatedAt?: string };
      if (!c?.id) continue;
      stmts.push(
        db.prepare(
          `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
            display_name = excluded.display_name, is_anonymous = excluded.is_anonymous,
            region = excluded.region, drawing_count = MAX(wall_credits.drawing_count, excluded.drawing_count),
            updated_at = excluded.updated_at`
        ).bind(String(c.id), String(c.displayName || 'Anonymous').slice(0, 48), c.isAnonymous ? 1 : 0, sanitizeRegion(c.region), Number(c.drawingCount) || 0, c.updatedAt || nowIso)
      );
    }

    const recentActivity = Array.isArray(body.recentActivity) ? body.recentActivity : [];
    for (const rawAct of recentActivity) {
      const act = rawAct as { id?: string; ownerId?: string; contributorName?: string; glyphId?: string; char?: string; region?: string; matchedOrder?: string; createdAt?: string };
      if (!act?.id || !act?.glyphId) continue;
      stmts.push(
        db.prepare(
          `INSERT OR IGNORE INTO drawings (id, owner_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          String(act.id), String(act.ownerId || 'migrated'), String(act.contributorName || 'Anonymous').slice(0, 48),
          String(act.glyphId), String(act.char || CATALOG_BY_ID[act.glyphId]?.char || ''), sanitizeRegion(act.region),
          '[]', 0, String(act.matchedOrder || ''), act.createdAt || nowIso
        )
      );
    }

    for (let i = 0; i < stmts.length; i += 40) await db.batch(stmts.slice(i, i + 40));

    const targetContributors = Number(body.totalContributors) || 0;
    if (targetContributors > 0) {
      const cntRow = await db.prepare('SELECT COUNT(*) AS cnt FROM wall_credits WHERE drawing_count > 0').first<{ cnt?: number }>();
      const offset = Math.max(0, targetContributors - (Number(cntRow?.cnt) || 0));
      await db.prepare(
        `INSERT INTO meta_offsets (key, int_value, updated_at) VALUES ('contributors_offset', ?, ?)
         ON CONFLICT(key) DO UPDATE SET int_value = excluded.int_value, updated_at = excluded.updated_at`
      ).bind(offset, nowIso).run();
    }
    return { ok: true, mode: 'snapshot', importedGlyphs, updatedGlyphIds, importedCredits: wallCredits.length };
  }

  if (mode === 'drawings') {
    let imported = 0, skipped = 0, rejected = 0;
    for (const rawItem of Array.isArray(body.drawings) ? body.drawings : []) {
      const item = rawItem as { id?: string; glyphId?: string; strokesJson?: string; strokes?: Stroke[]; region?: string; createdAt?: string; ownerId?: string; contributorName?: string };
      const id = String(item.id || '').trim();
      const meta = item.glyphId ? CATALOG_BY_ID[item.glyphId] : undefined;
      if (!id || !meta) { rejected++; continue; }
      if (await db.prepare('SELECT 1 FROM drawings WHERE id = ?').bind(id).first()) { skipped++; continue; }
      const strokes = item.strokesJson != null ? decodeStrokesPayload(item.strokesJson) : (item.strokes ?? null);
      if (!strokes || !validateStrokes(strokes).ok) { rejected++; continue; }
      const region = sanitizeRegion(item.region);
      const createdAt = item.createdAt || nowIso;
      const ownerId = String(item.ownerId || `anon_mig_${id.slice(0, 12)}`);
      const contributorName = String(item.contributorName || 'Anonymous').slice(0, 48);
      const cas = await applyDrawingWithCas(db, meta, strokes, { region, nowIso: createdAt, binaryWrites });
      if (!cas.accepted) { rejected++; continue; }
      await db.batch([
        db.prepare(
          `INSERT INTO wall_credits (id, display_name, is_anonymous, region, drawing_count, updated_at) VALUES (?, ?, ?, ?, 1, ?)
           ON CONFLICT(id) DO UPDATE SET
            display_name = CASE WHEN excluded.is_anonymous = 0 THEN excluded.display_name ELSE wall_credits.display_name END,
            is_anonymous = CASE WHEN excluded.is_anonymous = 0 THEN 0 ELSE wall_credits.is_anonymous END,
            region = excluded.region, drawing_count = wall_credits.drawing_count + 1, updated_at = MAX(wall_credits.updated_at, excluded.updated_at)`
        ).bind(ownerId, contributorName, contributorName === 'Anonymous' ? 1 : 0, region, createdAt),
        db.prepare(
          `INSERT OR IGNORE INTO drawings (id, owner_id, contributor_name, glyph_id, char, region, strokes_json, stroke_count, matched_order, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(id, ownerId, contributorName, meta.id, meta.char, region, encodeStrokesPayload(cas.summary.drawnNormalized, binaryWrites), cas.summary.drawnNormalized.length, cas.summary.matchedOrder, createdAt),
      ]);
      imported++;
    }
    return { ok: true, mode: 'drawings', imported, skipped, rejected };
  }
  return null;
}
