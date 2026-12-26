/**
 * Input validation, region normalization, and live crowd single-char atlas resolution for phrases.
 */
import { lookupPhrasePrompt } from '$lib/domain/phraseCatalog';
import type { PhraseStrokeInput } from '$lib/domain/phraseCodec';
import { normalizePointerType } from '$lib/domain/drawingMetaCodec';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { fetchAtlasBatch, getRequestBootstrap } from '$lib/server/upstream';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { AtlasEntry, GlyphMeta, Point, RegionId, Stroke } from '$lib/types';

export function normalizePhraseRegion(raw: unknown, fallbackPhrase?: string): RegionId {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'cn' || s === 'jp' || s === 'kr' || s === 'tw' || s === 'hk' || s === 'other') return s;
  if (s === 'tw_hk') return 'tw';
  if (fallbackPhrase) {
    const prompt = lookupPhrasePrompt(fallbackPhrase);
    if (prompt) return prompt.region;
  }
  return 'other';
}

export function sanitizePhraseStrokes(raw: unknown): PhraseStrokeInput[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 160) return null;
  const out: PhraseStrokeInput[] = [];
  let totalPts = 0;
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const rawPts = Array.isArray(rec.pts) ? rec.pts : Array.isArray(item) ? item : null;
    if (!rawPts || rawPts.length === 0 || rawPts.length > 4096) return null;
    const pts: Stroke = [];
    for (let k = 0; k < rawPts.length; k++) {
      const pt = rawPts[k];
      if (!Array.isArray(pt) || pt.length < 2) continue;
      const x = Number(pt[0]), y = Number(pt[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x, y] as Point);
    }
    if (pts.length === 0) return null;
    totalPts += pts.length;
    if (totalPts > 32_768) return null;
    const normArr = (v: unknown, min: number, max: number): number[] | undefined =>
      Array.isArray(v) && v.length === pts.length
        ? v.map((n) => (typeof n === 'number' && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : 0))
        : undefined;
    const dt = normArr(rec.dt, 0, 60_000);
    if (dt && dt.length > 0) dt[0] = 0;
    const p = normArr(rec.p, 0, 1000);
    const tx = normArr(rec.tx, -90, 90);
    const ty = normArr(rec.ty, -90, 90);
    const gapMs = i === 0 ? 0 : Math.max(0, Math.min(600_000, Math.round(Number(rec.gapMs) || 0)));
    out.push({
      pts,
      ...(dt ? { dt } : {}),
      ...(p ? { p } : {}),
      ...(tx && ty ? { tx, ty } : {}),
      gapMs,
      pointerType: normalizePointerType(rec.pointerType),
    });
  }
  return out;
}

export async function fetchSingleCharCrowdData(
  locals: App.Locals,
  chars: ReadonlyArray<string>
): Promise<{ singleCharAtlas: Record<string, AtlasEntry>; singleCharMeta: Record<string, GlyphMeta> }> {
  const uniqueChars = Array.from(new Set(chars.filter((c) => c && !/\s/.test(c)))).slice(0, 128);
  if (uniqueChars.length === 0) return { singleCharAtlas: {}, singleCharMeta: {} };
  const { byId, byChar } = lookupMetaMap([], uniqueChars);
  const requestedIds = Object.keys(byId);
  if (requestedIds.length === 0) return { singleCharAtlas: {}, singleCharMeta: byChar };

  const bootstrap = await getRequestBootstrap(locals);
  const counts = bootstrap.counts || {};
  const singleCharAtlas: Record<string, AtlasEntry> = {};
  const missing: string[] = [];

  for (const id of requestedIds) {
    const hit = bootstrap.atlas?.[id];
    const count = counts[id] ?? hit?.n ?? 0;
    if (hit?.s?.length) {
      const merged = mergeAtlasEntry(count > 0 ? { n: count } : undefined, hit);
      if (merged) singleCharAtlas[id] = merged;
    } else if (count > 0) {
      singleCharAtlas[id] = { n: count };
      missing.push(id);
    }
  }
  if (missing.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missing, locals.db, locals.ctx);
    for (const [id, entry] of Object.entries(fetched)) {
      if (entry?.s?.length) {
        const merged = mergeAtlasEntry(singleCharAtlas[id] ?? { n: counts[id] ?? 0 }, entry);
        if (merged) singleCharAtlas[id] = merged;
      }
    }
  }
  return { singleCharAtlas, singleCharMeta: byChar };
}
