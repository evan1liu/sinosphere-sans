import { ORIGIN_BY_ID } from '$lib/constants';
import type { ContributorEntry, DrawingRun, GlyphMeta, RegionId, ReplayPayload } from '$lib/types';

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
      const extra = (run.items || []).filter((it) => it?.id && !seenItems.has(it.id));
      if (extra.length > 0 && (existing.items?.length || 0) < 10) {
        const merged = [...extra, ...(existing.items || [])].slice(0, 10);
        next[idx] = { ...existing, items: merged, charCount: merged.length };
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
  if (items.length === 0) return null;
  const originKey: RegionId = ORIGIN_BY_ID[run.region] ? (run.region as RegionId) : 'other';
  return {
    originId: originKey,
    origin: ORIGIN_BY_ID[originKey],
    nickname: run.contributorName || '',
    items,
  };
}
