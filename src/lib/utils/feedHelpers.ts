import { ORIGIN_BY_ID } from '$lib/constants';
import type { ContributorEntry, DrawingRun, GlyphDrawingItem, GlyphMeta, RegionId, ReplayPayload } from '$lib/types';

export const WRITING_WAVE_COL_MS = 65;
export const WRITING_WAVE_ROW_MS = 50;
export const WRITING_WAVE_MAX_ROW_OFFSET = 4;
export const WRITING_WAVE_MAX_DELAY_MS = 420;

export function computeWritingWaveDelaySec(col: number, rowOffset: number): number {
  const c = Math.max(0, Number.isFinite(col) ? col : 0);
  const r = Math.min(WRITING_WAVE_MAX_ROW_OFFSET, Math.max(0, Number.isFinite(rowOffset) ? rowOffset : 0));
  const ms = Math.min(WRITING_WAVE_MAX_DELAY_MS, c * WRITING_WAVE_COL_MS + r * WRITING_WAVE_ROW_MS);
  return Math.round(ms) / 1000;
}

export function prependUniqueDrawings(
  existing: GlyphDrawingItem[],
  incoming: GlyphDrawingItem[]
): { items: GlyphDrawingItem[]; added: GlyphDrawingItem[] } {
  if (!Array.isArray(incoming) || incoming.length === 0) return { items: existing, added: [] };
  const seen = new Set(existing.map((it) => it.id));
  const added: GlyphDrawingItem[] = [];
  for (const item of incoming) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    added.push(item);
  }
  if (added.length === 0) return { items: existing, added: [] };
  return { items: [...added, ...existing], added };
}

export function mergeRuns(prev: DrawingRun[], incoming: DrawingRun[]): DrawingRun[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const next = [...prev];
  const indexById = new Map(next.map((r, i) => [r.id, i]));
  for (const run of incoming) {
    if (!run?.id) continue;
    const idx = indexById.get(run.id);
    if (idx === undefined) {
      indexById.set(run.id, next.length);
      next.push(run);
    } else {
      const existing = next[idx];
      const seenItems = new Set((existing.items || []).map((it) => it.id));
      const extraItems = (run.items || []).filter((it) => it?.id && !seenItems.has(it.id));
      const mergedItems =
        extraItems.length > 0 && (existing.items?.length || 0) < 10
          ? [...extraItems, ...(existing.items || [])].slice(0, 10)
          : existing.items || [];
      const existingPhrases = existing.phrases || [];
      const seenPhrases = new Set(existingPhrases.map((p) => p.id));
      const extraPhrases = (run.phrases || []).filter((p) => p?.id && !seenPhrases.has(p.id));
      const mergedPhrases = extraPhrases.length > 0 ? [...existingPhrases, ...extraPhrases] : existingPhrases;
      if (mergedItems !== existing.items || extraPhrases.length > 0) {
        next[idx] = {
          ...existing,
          items: mergedItems,
          ...(mergedPhrases.length > 0 ? { phrases: mergedPhrases } : {}),
          charCount: mergedItems.length + mergedPhrases.length,
        };
      }
    }
  }
  return next;
}

export function mergeContributors(
  prev: ContributorEntry[],
  incoming: ContributorEntry[]
): ContributorEntry[] {
  if (!Array.isArray(incoming) || incoming.length === 0) return prev;
  const seen = new Set(prev.map((c) => c.id));
  const added = incoming.filter((c) => c?.id && !seen.has(c.id));
  return added.length > 0 ? [...prev, ...added] : prev;
}

export function buildReplayFromRun(
  run: DrawingRun,
  metaById: Record<string, GlyphMeta>
): ReplayPayload | null {
  const items = (run.items || [])
    .filter((it) => Array.isArray(it.strokes) && it.strokes.length > 0)
    .map((it) => ({
      glyphId: it.glyphId,
      meta: metaById[it.glyphId] || {
        id: it.glyphId,
        char: it.char,
        flags: '',
        groups: [],
        scriptType: 'hanzi_shared',
      },
      strokes: it.strokes!,
    }));
  const phrases = (run.phrases || []).filter((p) => Array.isArray(p.strokes) && p.strokes.length > 0);
  if (items.length === 0 && phrases.length === 0) return null;
  const originKey: RegionId = ORIGIN_BY_ID[run.region] ? (run.region as RegionId) : 'other';
  return {
    originId: originKey,
    origin: ORIGIN_BY_ID[originKey],
    nickname: run.contributorName || '',
    items,
    ...(phrases.length > 0 ? { phrases } : {}),
  };
}
