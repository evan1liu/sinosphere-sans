<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import { computeWritingWaveDelaySec, prependUniqueDrawings } from '$lib/utils/feedHelpers';
  import { formatCompactTimeAgo, formatRelativeTime } from '$lib/utils/timeAgo';
  import type { GlyphDrawingItem, GlyphDrawingsResponse } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';

  const PAGE_LIMIT = 24;
  const POLL_LIMIT = 8;
  const POLL_INTERVAL_MS = 8_000;
  const TIME_REFRESH_MS = 10_000;
  const LIVE_HIGHLIGHT_MS = 1_800;

  interface Props {
    dict: Dict;
    glyphId: string;
    region?: string | null;
    reloadNonce?: number;
    selectedDrawingId?: string | null;
    onSelectDrawing: (drawing: GlyphDrawingItem) => void;
    onNewDrawings?: (addedCount: number) => void;
  }

  let {
    dict,
    glyphId,
    region = null,
    reloadNonce = 0,
    selectedDrawingId = null,
    onSelectDrawing,
    onNewDrawings,
  }: Props = $props();

  let items = $state<GlyphDrawingItem[]>([]);
  let nextCursor = $state<string | null>(null);
  let hasMore = $state(false);
  let loadingInitial = $state(true);
  let loadingMore = $state(false);
  let loadError = $state(false);
  let nowMs = $state(Date.now());
  let scrollEl = $state<HTMLDivElement | null>(null);
  let gridEl = $state<HTMLDivElement | null>(null);
  let sentinelEl = $state<HTMLDivElement | null>(null);

  const revealedMap = new SvelteMap<string, number>();
  const liveNewIds = new SvelteSet<string>();
  const tileNodes = new Map<string, HTMLElement>();
  const liveTimers = new Map<string, ReturnType<typeof setTimeout>>();

  let tileObs: IntersectionObserver | null = null;
  let activeController: AbortController | null = null;
  let pollController: AbortController | null = null;
  let requestSeq = 0;
  let pollSeq = 0;

  function buildFeedUrl(id: string, reg: string | null, cursor: string | null, limit = PAGE_LIMIT): string {
    const params = new URLSearchParams({ limit: String(limit) });
    if (reg && reg !== 'all') params.set('region', reg);
    if (cursor) params.set('cursor', cursor);
    return `/api/glyphs/${encodeURIComponent(id)}/drawings?${params.toString()}`;
  }

  function buildPollUrl(id: string, reg: string | null): string {
    return `/api/glyphs/${encodeURIComponent(id)}/drawings?limit=${POLL_LIMIT}${reg && reg !== 'all' ? `&region=${encodeURIComponent(reg)}` : ''}`;
  }

  function tileAriaLabel(item: GlyphDrawingItem): string {
    const parts = [
      t(dict, `region_${item.region}`),
      t(dict, 'strokesUnit', { n: item.strokeCount }),
      formatRelativeTime(item.createdAt, dict, nowMs),
    ];
    return parts.filter(Boolean).join(', ');
  }

  function clearLiveHighlights(): void {
    for (const timer of liveTimers.values()) clearTimeout(timer);
    liveTimers.clear();
    liveNewIds.clear();
  }

  function markLiveNew(id: string): void {
    liveNewIds.add(id);
    const existing = liveTimers.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      liveTimers.delete(id);
      liveNewIds.delete(id);
    }, LIVE_HIGHLIGHT_MS);
    liveTimers.set(id, timer);
  }

  function measureColumns(): number {
    if (gridEl && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const template = window.getComputedStyle(gridEl).gridTemplateColumns;
      if (template && template !== 'none') {
        const count = template.trim().split(/\s+/).filter(Boolean).length;
        if (count > 0) return count;
      }
    }
    return typeof window !== 'undefined' && window.innerWidth >= 960 ? 4 : 3;
  }

  async function fetchPage(reset: boolean): Promise<void> {
    if (!glyphId) return;
    if (!reset && (!nextCursor || loadingInitial || loadingMore)) return;

    const seq = ++requestSeq;
    if (reset) {
      activeController?.abort();
      pollSeq += 1;
      pollController?.abort();
      pollController = null;
      items = [];
      nextCursor = null;
      hasMore = false;
      loadingInitial = true;
      loadingMore = false;
      loadError = false;
      revealedMap.clear();
      clearLiveHighlights();
    } else {
      loadingMore = true;
      loadError = false;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    activeController = controller;
    try {
      const res = await fetch(buildFeedUrl(glyphId, region ?? null, reset ? null : nextCursor, PAGE_LIMIT), {
        signal: controller?.signal,
        cache: 'no-cache',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<GlyphDrawingsResponse>;
      if (seq !== requestSeq) return;
      if (!data?.ok || !Array.isArray(data.drawings)) throw new Error('Invalid drawings payload');

      if (reset) {
        items = data.drawings;
      } else {
        const seen = new Set(items.map((it) => it.id));
        const added = data.drawings.filter((it) => it?.id && !seen.has(it.id));
        if (added.length > 0) items = [...items, ...added];
      }
      nextCursor = data.nextCursor || null;
      hasMore = Boolean(data.hasMore && data.nextCursor);
      nowMs = Date.now();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || seq !== requestSeq) return;
      loadError = true;
    } finally {
      if (seq === requestSeq) {
        if (activeController === controller) activeController = null;
        loadingInitial = false;
        loadingMore = false;
      }
    }
  }

  async function pollLatest(): Promise<void> {
    if (!glyphId || loadingInitial || loadError) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

    const seq = requestSeq;
    const pSeq = ++pollSeq;
    pollController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    pollController = controller;
    try {
      const res = await fetch(buildPollUrl(glyphId, region ?? null), {
        signal: controller?.signal,
        cache: 'no-cache',
      });
      if (!res.ok) return;
      const data = (await res.json()) as Partial<GlyphDrawingsResponse>;
      if (seq !== requestSeq || pSeq !== pollSeq) return;
      if (!data?.ok || !Array.isArray(data.drawings)) return;

      const merged = prependUniqueDrawings(items, data.drawings);
      if (merged.added.length > 0) {
        for (const item of merged.added) {
          revealedMap.set(item.id, 0);
          markLiveNew(item.id);
        }
        items = merged.items;
        onNewDrawings?.(merged.added.length);
      }
      nowMs = Date.now();
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    } finally {
      if (pollController === controller) pollController = null;
    }
  }

  function registerTile(id: string) {
    return (node: HTMLElement) => {
      tileNodes.set(id, node);
      if (!untrack(() => revealedMap.has(id))) tileObs?.observe(node);
      return () => {
        if (tileNodes.get(id) === node) tileNodes.delete(id);
        tileObs?.unobserve(node);
      };
    };
  }

  $effect(() => {
    void glyphId;
    void region;
    void reloadNonce;
    if (typeof window === 'undefined') return;
    void fetchPage(true);
    return () => {
      requestSeq += 1;
      pollSeq += 1;
      activeController?.abort();
      activeController = null;
      pollController?.abort();
      pollController = null;
      clearLiveHighlights();
    };
  });

  $effect(() => {
    void glyphId;
    void region;
    void reloadNonce;
    if (typeof window === 'undefined' || !glyphId) return;

    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') void pollLatest();
    }, POLL_INTERVAL_MS);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void pollLatest();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      pollSeq += 1;
      pollController?.abort();
      pollController = null;
    };
  });

  $effect(() => {
    if (typeof window === 'undefined') return;
    const tick = setInterval(() => { nowMs = Date.now(); }, TIME_REFRESH_MS);
    return () => clearInterval(tick);
  });

  $effect(() => {
    const root = scrollEl;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        const entering: Array<{ id: string; idx: number; el: HTMLElement }> = [];
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const el = entry.target as HTMLElement;
          const id = el.dataset.drawingId || '';
          if (!id || revealedMap.has(id)) {
            obs.unobserve(el);
            continue;
          }
          entering.push({ id, idx: Number(el.dataset.tileIdx) || 0, el });
        }
        if (entering.length === 0) return;

        const cols = measureColumns();
        let minRow = Infinity;
        for (const item of entering) {
          const row = Math.floor(item.idx / cols);
          if (row < minRow) minRow = row;
        }
        for (const item of entering) {
          const col = item.idx % cols;
          const rowOffset = Math.max(0, Math.floor(item.idx / cols) - minRow);
          revealedMap.set(item.id, computeWritingWaveDelaySec(col, rowOffset));
          obs.unobserve(item.el);
        }
      },
      { root, threshold: 0.05 }
    );
    tileObs = obs;
    untrack(() => {
      for (const [id, node] of tileNodes) {
        if (!revealedMap.has(id)) obs.observe(node);
      }
    });
    return () => {
      obs.disconnect();
      if (tileObs === obs) tileObs = null;
    };
  });

  $effect(() => {
    const root = scrollEl;
    const el = sentinelEl;
    const canLoad = hasMore && !loadingInitial && !loadingMore && !loadError;
    if (!canLoad || !el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) void fetchPage(false); },
      { root: root || null, rootMargin: '180px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  });
</script>

{#if loadingInitial}
  <div class="writings-status" role="status" aria-live="polite">{t(dict, 'loading')}</div>
{:else if loadError && items.length === 0}
  <div class="writings-empty">
    <button type="button" class="btn-ghost" onclick={() => fetchPage(true)}>{t(dict, 'retry')}</button>
  </div>
{:else if items.length === 0}
  <div class="writings-empty">{t(dict, 'noWritingsYet')}</div>
{:else}
  <div class="writings-scroll" bind:this={scrollEl}>
    <div class="writings-grid" id="glyph-writings-grid" bind:this={gridEl}>
      {#each items as item, idx (item.id)}
        {const isSelected = $derived(selectedDrawingId === item.id)}
        {const waveDelay = $derived(revealedMap.get(item.id))}
        {const isLiveNew = $derived(liveNewIds.has(item.id))}
        <button
          {@attach registerTile(item.id)}
          type="button"
          data-drawing-id={item.id}
          data-tile-idx={idx}
          class="writing-tile {isSelected ? 'active' : ''} {isLiveNew ? 'is-live-new' : ''}"
          aria-pressed={isSelected}
          aria-label={tileAriaLabel(item)}
          onclick={() => onSelectDrawing(item)}
        >
          <span class="writing-tile-glyph">
            <GlyphSvg
              strokes={item.strokes}
              {glyphId}
              strokeWidth={STROKE_WIDTH.STANDARD}
              color="var(--glyph-ink, #161614)"
              autoFit
              animateWave={waveDelay !== undefined}
              waveOffsetSec={waveDelay ?? 0}
            />
          </span>
          <span class="writing-tile-footer">
            <span class="writing-tile-flag" aria-hidden="true">{REGION_FLAG_MAP[item.region] || '🌐'}</span>
            <span class="writing-tile-time">{formatCompactTimeAgo(item.createdAt, nowMs)}</span>
          </span>
        </button>
      {/each}
    </div>

    {#if hasMore || loadingMore || loadError}
      <div class="writings-load-more" bind:this={sentinelEl}>
        {#if loadingMore}
          <span class="writings-load-status" role="status" aria-live="polite">{t(dict, 'loading')}</span>
        {:else if loadError}
          <button type="button" class="btn-ghost" onclick={() => fetchPage(false)}>{t(dict, 'retry')}</button>
        {:else}
          <button type="button" class="btn-ghost" onclick={() => fetchPage(false)}>{t(dict, 'loadMore')}</button>
        {/if}
      </div>
    {/if}
  </div>
{/if}

<style>
  .writings-status { padding: 24px 12px; text-align: center; color: var(--ink-muted); font-size: 13px; }
  .writings-empty { padding: 22px 14px; text-align: center; background: var(--paper); border-radius: var(--radius-sm); border: 1px solid var(--hairline); color: var(--ink-muted); font-size: 13px; }
  .writings-scroll { max-height: 430px; overflow-y: auto; padding-right: 2px; }
  @media (max-width: 820px) { .writings-scroll { max-height: 360px; } }
  .writings-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  @media (min-width: 960px) { .writings-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
  .writing-tile {
    display: flex; flex-direction: column; align-items: center; justify-content: space-between; gap: 4px;
    width: 100%; padding: 7px 6px 6px; background: var(--paper); border: 1px solid var(--hairline);
    border-radius: var(--radius-sm); color: var(--ink); text-align: center;
    transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
  }
  .writing-tile:hover { border-color: var(--ink-muted); background: var(--surface); }
  .writing-tile.active { background: var(--surface); border-color: var(--seal); box-shadow: 0 0 0 1px var(--seal); }
  .writing-tile.is-live-new:not(.active) { animation: writingLiveArrive 1.4s ease-out; }
  @keyframes writingLiveArrive {
    0% { border-color: var(--seal); box-shadow: 0 0 0 2.5px var(--seal-soft); }
    100% { border-color: var(--hairline); box-shadow: none; }
  }
  @media (prefers-reduced-motion: reduce) {
    .writing-tile.is-live-new:not(.active) { animation: none; }
  }
  .writing-tile-glyph { width: 100%; aspect-ratio: 1 / 1; display: flex; align-items: center; justify-content: center; padding: 2px; }
  .writing-tile-footer { width: 100%; display: flex; align-items: center; justify-content: space-between; gap: 4px; padding: 0 2px; line-height: 1; min-height: 15px; }
  .writing-tile-flag { font-size: 12px; line-height: 1; flex-shrink: 0; }
  .writing-tile-time { font-family: var(--font-mono); font-size: 10.5px; color: var(--ink-muted); font-variant-numeric: tabular-nums; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .writings-load-more { display: flex; justify-content: center; align-items: center; padding: 12px 4px 4px; }
  .writings-load-status { font-family: var(--font-mono); font-size: 12px; color: var(--ink-muted); padding: 6px 12px; }
</style>
