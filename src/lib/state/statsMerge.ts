import type { AtlasEntry, SiteStats } from '$lib/types';

function parseTimestampMs(value: string | null | undefined): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function mergeRegionMap(
  prev: Record<string, number> | undefined,
  next: Record<string, number> | undefined
): Record<string, number> | undefined {
  if (!next) return prev;
  const merged: Record<string, number> = { ...(prev || {}), ...next };
  if (prev) {
    for (const k of Object.keys(merged)) {
      merged[k] = Math.max(prev[k] || 0, next[k] || 0);
    }
  }
  return merged;
}

/**
 * Merges an incoming SiteStats snapshot without regressing monotonic counters
 * or letting a stale isolate/edge bootstrap snapshot clobber a fresher `onlineNow`.
 */
export function mergeStatsSnapshot(
  prev: SiteStats,
  next: Partial<SiteStats> | null | undefined
): SiteStats {
  if (!next) return prev;

  const prevTotal = prev.totalDrawings || 0;
  const hasIncomingTotal = typeof next.totalDrawings === 'number' && Number.isFinite(next.totalDrawings);
  const incomingTotal = hasIncomingTotal ? next.totalDrawings! : prevTotal;

  const prevTs = parseTimestampMs(prev.updatedAt);
  const nextTs = parseTimestampMs(next.updatedAt);

  const hasLowerDrawings = hasIncomingTotal && incomingTotal < prevTotal;
  const hasOlderTimestamp = prevTs !== null && nextTs !== null && nextTs < prevTs;
  const isProvablyStale = hasLowerDrawings || hasOlderTimestamp;

  const prevOnline = typeof prev.onlineNow === 'number' && Number.isFinite(prev.onlineNow) ? prev.onlineNow : 0;
  const hasValidIncomingOnline =
    typeof next.onlineNow === 'number' && Number.isFinite(next.onlineNow) && next.onlineNow > 0;

  let mergedOnline = prevOnline;
  if (hasValidIncomingOnline && !isProvablyStale) {
    const incomingOnline = next.onlineNow!;
    if (incomingOnline >= prevOnline) {
      mergedOnline = incomingOnline;
    } else {
      // Only allow onlineNow to decrease when the incoming snapshot is genuinely as fresh or newer.
      const timestampFresh =
        prevTs !== null
          ? nextTs !== null && nextTs >= prevTs
          : nextTs !== null || (hasIncomingTotal && incomingTotal > prevTotal) || prevOnline === 0;
      const drawingsFresh = !hasIncomingTotal || incomingTotal >= prevTotal;
      if (timestampFresh && drawingsFresh) {
        mergedOnline = incomingOnline;
      }
    }
  }

  let mergedUpdatedAt = prev.updatedAt;
  if (!hasLowerDrawings && nextTs !== null && (prevTs === null || nextTs >= prevTs)) {
    mergedUpdatedAt = next.updatedAt;
  }

  const mergedRegionContributors = mergeRegionMap(prev.regionContributors, next.regionContributors);
  const mergedRegionDrawings = mergeRegionMap(prev.regionDrawings, next.regionDrawings);

  return {
    ...prev,
    ...next,
    totalDrawings: Math.max(prevTotal, incomingTotal),
    totalContributors: Math.max(prev.totalContributors || 0, next.totalContributors ?? 0),
    uniqueDrawn: Math.max(prev.uniqueDrawn || 0, next.uniqueDrawn ?? 0),
    coreDrawn: Math.max(prev.coreDrawn || 0, next.coreDrawn ?? 0),
    extDrawn: Math.max(prev.extDrawn || 0, next.extDrawn ?? 0),
    onlineNow: mergedOnline,
    ...(mergedUpdatedAt !== undefined ? { updatedAt: mergedUpdatedAt } : {}),
    ...(mergedRegionContributors ? { regionContributors: mergedRegionContributors } : {}),
    ...(mergedRegionDrawings ? { regionDrawings: mergedRegionDrawings } : {}),
  };
}

/**
 * Monotonically merges an incoming AtlasEntry without regressing drawing counts
 * or overwriting richer strokes with a stroke-less or older snapshot.
 */
export function mergeAtlasEntry(
  prev: AtlasEntry | undefined,
  incoming: AtlasEntry | null | undefined
): AtlasEntry | undefined {
  if (!incoming) return prev;
  if (!prev) return incoming;
  const prevN = prev.n || 0;
  const incN = incoming.n || 0;
  const prevHasStrokes = Boolean(prev.s?.length);
  const incHasStrokes = Boolean(incoming.s?.length);
  if (prevHasStrokes && !incHasStrokes) {
    return incN > prevN || prev.n !== prevN ? { ...prev, n: Math.max(prevN, incN) } : prev;
  }
  if (prevHasStrokes && incHasStrokes && incN < prevN) {
    return prev;
  }
  return { ...incoming, n: Math.max(prevN, incN) };
}

/**
 * Monotonically merges a map of AtlasEntry records, preserving existing references
 * when no key advances (avoiding unnecessary reactivity churn on stale polls).
 */
export function mergeAtlasMap(
  prev: Record<string, AtlasEntry>,
  incoming: Record<string, AtlasEntry> | null | undefined
): Record<string, AtlasEntry> {
  if (!incoming) return prev;
  const entries = Object.entries(incoming);
  if (entries.length === 0) return prev;
  let next: Record<string, AtlasEntry> | null = null;
  for (const [id, entry] of entries) {
    const existing = prev[id];
    const merged = mergeAtlasEntry(existing, entry);
    if (merged && merged !== existing) {
      if (!next) next = { ...prev };
      next[id] = merged;
    }
  }
  return next ?? prev;
}
