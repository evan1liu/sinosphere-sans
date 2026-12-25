import type { AtlasEntry, GlyphMeta } from '$lib/types';

export const CATALOG_INITIAL_LIMIT = 72;
export const CATALOG_APPEND_LIMIT = 240;
export const CATALOG_PAGE_MAX_LIMIT = 240;
export const MAX_CONCURRENT_CATALOG_PAGES = 3;
export const MAX_BUFFERED_CATALOG_PAGES = 4;
export const IDLE_PREWARM_PAGES = 2;
export const IDLE_PREWARM_DELAY_MS = 120;
export const CATALOG_FAILED_RETRY_COOLDOWN_MS = 1200;
export const RUNWAY_ROWS_THRESHOLD = 60;
export const LOAD_AHEAD_MARGIN_PX = 6000;
export const OVERSCAN_PX = 2400;
export const OVERSCAN_STROKE_LOOKAHEAD = 120;
export const VIRTUALIZE_MIN_ITEMS = 240;
export const ATLAS_BATCH_SIZE = 120;
export const ATLAS_MAX_CONCURRENT_BATCHES = 2;
export const ATLAS_RETRY_DELAY_MS = 900;
export const ATLAS_MAX_ATTEMPTS = 2;
export const INITIAL_WAVE_MAX_IDX = 48;
export const INITIAL_WAVE_SCROLL_Y_MAX = 80;

/**
 * Only initial above-the-fold cards on load/reload (before scrolling past the hero) play the
 * 1x stroke-draw wave. All scrolled-down cards render complete strokes on frame 1.
 */
export function shouldAnimateInitialWave(idx: number, scrollY: number, hasScrolledPastTop = false): boolean {
  return !hasScrolledPastTop && scrollY <= INITIAL_WAVE_SCROLL_Y_MAX && idx >= 0 && idx < INITIAL_WAVE_MAX_IDX;
}

export function computeWaveDelaySec(col: number, rowOffset: number): number {
  return Math.round(Math.max(0, col) * 75 + Math.min(4, Math.max(0, rowOffset)) * 55) / 1000;
}

export interface VirtualWindowMetrics {
  totalRows: number;
  startRow: number;
  endRow: number;
  visibleEndRow: number;
  remainingRows: number;
  remainingPx: number;
  needsMoreBuffer: boolean;
}

export function computeVirtualWindowMetrics(input: {
  itemCount: number; cols: number; cardH: number; gap: number;
  gridRectTop: number; viewportHeight: number;
  overscanPx?: number; runwayRowsThreshold?: number; loadAheadMarginPx?: number;
}): VirtualWindowMetrics {
  const cols = Math.max(1, Math.floor(input.cols));
  const stride = Math.max(1, input.cardH + input.gap);
  const totalRows = Math.ceil(Math.max(0, input.itemCount) / cols);
  const vh = input.viewportHeight > 0 ? input.viewportHeight : 800;
  const overscanPx = input.overscanPx ?? OVERSCAN_PX;
  const relTop = -(input.gridRectTop + 16);
  const startRow = Math.max(0, Math.floor((relTop - overscanPx) / stride));
  const endRow = Math.max(startRow + 1, Math.ceil((relTop + vh + overscanPx) / stride));
  const visibleEndRow = Math.min(totalRows, Math.max(0, Math.ceil((relTop + vh) / stride)));
  const remainingRows = Math.max(0, totalRows - visibleEndRow);
  const remainingPx = remainingRows * stride;
  const needsMoreBuffer =
    remainingRows < (input.runwayRowsThreshold ?? RUNWAY_ROWS_THRESHOLD) ||
    remainingPx < (input.loadAheadMarginPx ?? LOAD_AHEAD_MARGIN_PX);
  return { totalRows, startRow, endRow, visibleEndRow, remainingRows, remainingPx, needsMoreBuffer };
}

export interface CatalogPageChunk { items: GlyphMeta[]; hasMore: boolean; total?: number }

/**
 * Deterministic concurrent multi-page lookahead pump.
 * Schedules canonical offsets (`initialOffset + k * 240`) up to 3 in parallel,
 * buffers out-of-order responses, and flushes contiguous pages in exact catalog order.
 */
export function createCatalogPagePump(opts: {
  initialOffset: number; total?: number; hasMore: boolean;
  pageSize?: number; maxConcurrent?: number; maxBuffered?: number; retryCooldownMs?: number;
}) {
  const pageSize = opts.pageSize ?? CATALOG_APPEND_LIMIT;
  const maxConcurrent = opts.maxConcurrent ?? MAX_CONCURRENT_CATALOG_PAGES;
  const maxBuffered = opts.maxBuffered ?? MAX_BUFFERED_CATALOG_PAGES;
  const retryCooldownMs = opts.retryCooldownMs ?? CATALOG_FAILED_RETRY_COOLDOWN_MS;
  const state = {
    nextCommitOffset: Math.max(0, opts.initialOffset),
    hasMore: Boolean(opts.hasMore),
    knownTotal: Math.max(0, opts.total ?? 0),
    terminalOffset: opts.hasMore ? null : (Math.max(0, opts.initialOffset) as number | null),
    inFlightOffsets: new Set<number>(),
    appendBuffer: new Map<number, CatalogPageChunk>(),
    retryAfterMs: new Map<number, number>(),
  };

  function reset(next: { initialOffset: number; total?: number; hasMore: boolean }): void {
    state.nextCommitOffset = Math.max(0, next.initialOffset);
    state.hasMore = Boolean(next.hasMore);
    state.knownTotal = Math.max(0, next.total ?? 0);
    state.terminalOffset = next.hasMore ? null : state.nextCommitOffset;
    state.inFlightOffsets.clear();
    state.appendBuffer.clear();
    state.retryAfterMs.clear();
  }

  function takeNextOffsets(maxToSchedule = maxConcurrent, nowMs = Date.now()): number[] {
    if (!state.hasMore) return [];
    const budget = Math.min(
      maxToSchedule,
      maxConcurrent - state.inFlightOffsets.size,
      maxBuffered - (state.inFlightOffsets.size + state.appendBuffer.size)
    );
    if (budget <= 0) return [];
    const scheduled: number[] = [];
    let cursor = state.nextCommitOffset;
    for (let step = 0; step < maxBuffered + maxConcurrent + 2 && scheduled.length < budget; step++) {
      if (state.terminalOffset !== null && cursor >= state.terminalOffset) break;
      if (state.knownTotal > 0 && cursor >= state.knownTotal) break;
      if (state.inFlightOffsets.has(cursor) || state.appendBuffer.has(cursor)) { cursor += pageSize; continue; }
      if ((state.retryAfterMs.get(cursor) ?? 0) > nowMs) break;
      state.retryAfterMs.delete(cursor);
      state.inFlightOffsets.add(cursor);
      scheduled.push(cursor);
      cursor += pageSize;
    }
    return scheduled;
  }

  function resolvePage(offset: number, chunk: CatalogPageChunk) {
    state.inFlightOffsets.delete(offset);
    state.retryAfterMs.delete(offset);
    if (typeof chunk.total === 'number' && Number.isFinite(chunk.total) && chunk.total >= 0) state.knownTotal = chunk.total;
    const receivedItems = Array.isArray(chunk.items) ? chunk.items : [];
    const pageHasMore = Boolean(chunk.hasMore) && receivedItems.length > 0;
    const pageEndOffset = offset + receivedItems.length;
    if (!pageHasMore && (state.terminalOffset === null || pageEndOffset < state.terminalOffset)) state.terminalOffset = pageEndOffset;
    if (offset >= state.nextCommitOffset) state.appendBuffer.set(offset, { items: receivedItems, hasMore: pageHasMore, total: chunk.total });

    const flushedItems: GlyphMeta[] = [];
    while (state.appendBuffer.has(state.nextCommitOffset)) {
      const ready = state.appendBuffer.get(state.nextCommitOffset)!;
      state.appendBuffer.delete(state.nextCommitOffset);
      for (let i = 0; i < ready.items.length; i++) flushedItems.push(ready.items[i]);
      if (!ready.hasMore || ready.items.length === 0) {
        state.nextCommitOffset += ready.items.length;
        state.hasMore = false;
        state.terminalOffset = state.nextCommitOffset;
        break;
      }
      state.nextCommitOffset += pageSize;
      if (state.knownTotal > 0 && state.nextCommitOffset >= state.knownTotal) {
        state.hasMore = false;
        state.terminalOffset = state.nextCommitOffset;
        break;
      }
    }

    const cancelOffsets: number[] = [];
    if (state.terminalOffset !== null) {
      for (const off of Array.from(state.inFlightOffsets)) {
        if (off >= state.terminalOffset) { state.inFlightOffsets.delete(off); cancelOffsets.push(off); }
      }
      for (const off of Array.from(state.appendBuffer.keys())) {
        if (off >= state.terminalOffset) state.appendBuffer.delete(off);
      }
    }
    return { flushedItems, hasMore: state.hasMore, cancelOffsets };
  }

  function markFailed(offset: number, nowMs = Date.now()): void {
    state.inFlightOffsets.delete(offset);
    state.retryAfterMs.set(offset, nowMs + retryCooldownMs);
  }

  return { state, reset, takeNextOffsets, resolvePage, markFailed };
}

/**
 * Concurrent `/api/atlas` stroke hydration queue:
 * 0ms delay on attempt 1, 900ms backoff only on retry attempt 2, up to 2 concurrent 120-ID batches.
 */
export function createAtlasBatchScheduler(opts: {
  getAtlas: () => Record<string, AtlasEntry>;
  fetchBatch: (ids: string[]) => Promise<Record<string, AtlasEntry> | null>;
  onMerged: (incoming: Record<string, AtlasEntry>) => void;
  batchSize?: number; maxConcurrent?: number; retryDelayMs?: number; maxAttempts?: number;
  delay?: (ms: number) => Promise<void>;
}) {
  const batchSize = opts.batchSize ?? ATLAS_BATCH_SIZE;
  const maxConcurrent = opts.maxConcurrent ?? ATLAS_MAX_CONCURRENT_BATCHES;
  const retryDelayMs = opts.retryDelayMs ?? ATLAS_RETRY_DELAY_MS;
  const maxAttempts = opts.maxAttempts ?? ATLAS_MAX_ATTEMPTS;
  const wait = opts.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pendingQueue: string[] = [];
  const pendingSet = new Set<string>();
  const inFlight = new Set<string>();
  const retries = new Map<string, number>();
  let activeCount = 0;
  const needsStrokes = (id: string) => { const e = opts.getAtlas()[id]; return (e?.n || 0) > 0 && !e?.s?.length; };

  function drain(): void {
    while (activeCount < maxConcurrent && pendingQueue.length > 0) {
      const batch: string[] = [];
      while (batch.length < batchSize && pendingQueue.length > 0) {
        const id = pendingQueue.shift()!;
        pendingSet.delete(id);
        if (!inFlight.has(id) && (retries.get(id) || 0) < maxAttempts && needsStrokes(id)) batch.push(id);
      }
      if (batch.length === 0) break;
      let maxAttempt = 1;
      for (const id of batch) {
        inFlight.add(id);
        const nextTry = (retries.get(id) || 0) + 1;
        retries.set(id, nextTry);
        if (nextTry > maxAttempt) maxAttempt = nextTry;
      }
      activeCount += 1;
      void (async () => {
        try {
          if (maxAttempt > 1 && retryDelayMs > 0) await wait(retryDelayMs);
          const incoming = await opts.fetchBatch(batch);
          if (incoming) {
            opts.onMerged(incoming);
            for (const [id, entry] of Object.entries(incoming)) if (entry?.s?.length) retries.delete(id);
          }
        } catch { /* non-blocking */ } finally {
          for (const id of batch) inFlight.delete(id);
          activeCount -= 1;
          drain();
        }
      })();
    }
  }

  return {
    enqueue(ids: string[]): void {
      let added = false;
      for (const id of ids) {
        if (!id || inFlight.has(id) || pendingSet.has(id) || (retries.get(id) || 0) >= maxAttempts || !needsStrokes(id)) continue;
        pendingSet.add(id);
        pendingQueue.push(id);
        added = true;
      }
      if (added) drain();
    },
    clearPending(): void { pendingQueue.length = 0; pendingSet.clear(); },
    getActiveCount: () => activeCount,
  };
}
