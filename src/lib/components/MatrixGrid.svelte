<script lang="ts">
  import { untrack } from 'svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import type { AtlasEntry, GlyphMeta, GroupId } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';

  interface Props {
    items: GlyphMeta[];
    atlas: Record<string, AtlasEntry>;
    liveUpdateNonce: Record<string, number>;
    activeGroup: GroupId;
    hasMore: boolean;
    loadingMore: boolean;
    dict: Dict;
    onOpenGlyph: (meta: GlyphMeta) => void;
    onLoadMore: () => void;
    onEnsureStrokes?: (ids: string[]) => void;
  }

  let {
    items,
    atlas,
    liveUpdateNonce,
    activeGroup,
    hasMore,
    loadingMore,
    dict,
    onOpenGlyph,
    onLoadMore,
    onEnsureStrokes,
  }: Props = $props();

  const OVERSCAN_PX = 1200;
  const hasStrokes = (e: AtlasEntry | undefined): e is AtlasEntry & { s: NonNullable<AtlasEntry['s']> } =>
    Boolean(e && Array.isArray(e.s) && e.s.length > 0);

  let gridEl = $state<HTMLDivElement | null>(null);
  let sentinelEl = $state<HTMLDivElement | null>(null);
  let cols = $state(0);
  let cardH = $state(146);
  let gap = $state(14);
  let startRow = $state(0);
  let endRow = $state(9999);
  let revealedMap = $state<Record<string, number>>({});

  function measureGrid(): void {
    if (!gridEl || typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const w = gridEl.clientWidth || Math.max(240, Math.min(vw, 1140) - (vw >= 768 ? 56 : 32));
    if (vw < 560) {
      cols = 4;
      gap = 8;
      cardH = 112;
    } else if (vw < 768) {
      cardH = 126;
      gap = 12;
      cols = Math.max(1, Math.floor((w + gap) / (132 + gap)));
    } else {
      cardH = 146;
      gap = vw >= 1024 ? 14 : 12;
      const minW = vw >= 1024 ? 144 : 132;
      cols = Math.max(1, Math.floor((w + gap) / (minW + gap)));
    }
  }

  function syncVirtualWindow(): void {
    if (!gridEl || typeof window === 'undefined' || cols <= 0 || items.length <= 240) {
      startRow = 0;
      endRow = 9999;
      return;
    }
    const stride = cardH + gap;
    const totalRows = Math.ceil(items.length / cols);
    const rect = gridEl.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    const relTop = -(rect.top + 16);
    const nextStart = Math.max(0, Math.floor((relTop - OVERSCAN_PX) / stride));
    const nextEnd = Math.min(totalRows, Math.ceil((relTop + vh + OVERSCAN_PX) / stride));
    startRow = nextStart;
    endRow = Math.max(nextStart + 1, nextEnd);
  }

  $effect(() => {
    if (!gridEl || typeof window === 'undefined') return;
    untrack(() => {
      measureGrid();
      syncVirtualWindow();
    });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { measureGrid(); syncVirtualWindow(); }) : null;
    ro?.observe(gridEl);
    let rafId = 0;
    const onScroll = () => {
      if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; syncVirtualWindow(); });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  });

  $effect(() => {
    // Recompute window when items length changes
    void items.length;
    untrack(() => syncVirtualWindow());
  });

  // Seamless auto-pagination via IntersectionObserver (zero manual "+ 240" button!)
  $effect(() => {
    if (!hasMore || loadingMore || !sentinelEl || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) onLoadMore();
      },
      { rootMargin: '1200px' }
    );
    obs.observe(sentinelEl);
    return () => obs.disconnect();
  });

  // Single shared viewport observer so ALL visible cards (including top cards on reload!)
  // animate cleanly from stroke #1 on client viewport entry while keeping SSR HTML complete.
  const cardNodes = new Map<string, HTMLElement>();
  const inViewIds = new Set<string>();
  const revealedIds = new Set<string>();
  let sharedCardObs: IntersectionObserver | null = null;

  function flushReveals(): void {
    if (inViewIds.size === 0) return;
    const c = cols > 0 ? cols : 6;
    const ready: Array<{ id: string; idx: number }> = [];
    const missing: string[] = [];

    for (const id of inViewIds) {
      if (revealedIds.has(id)) {
        inViewIds.delete(id);
        continue;
      }
      const entry = atlas[id];
      if (!hasStrokes(entry)) {
        if ((entry?.n || 0) > 0) missing.push(id);
        continue;
      }
      const el = cardNodes.get(id);
      const idx = Number(el?.dataset.gridIdx) || 0;
      ready.push({ id, idx });
    }

    if (missing.length > 0) onEnsureStrokes?.(missing);
    if (ready.length === 0) return;

    let minRow = Infinity;
    for (const item of ready) {
      const row = Math.floor(item.idx / c);
      if (row < minRow) minRow = row;
    }
    const additions: Record<string, number> = {};
    for (const item of ready) {
      const col = item.idx % c;
      const rowOffset = Math.min(4, Math.max(0, Math.floor(item.idx / c) - minRow));
      additions[item.id] = Math.round(col * 75 + rowOffset * 55) / 1000;
      revealedIds.add(item.id);
      inViewIds.delete(item.id);
      const el = cardNodes.get(item.id);
      if (el) sharedCardObs?.unobserve(el);
    }
    revealedMap = { ...revealedMap, ...additions };
  }

  $effect(() => {
    void activeGroup;
    revealedIds.clear();
    inViewIds.clear();
    revealedMap = {};
    if (typeof IntersectionObserver === 'undefined') return;

    const obs = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.glyphId || '';
          if (!id || revealedIds.has(id)) continue;
          if (entry.isIntersecting) inViewIds.add(id);
          else inViewIds.delete(id);
        }
        flushReveals();
      },
      { threshold: 0.01 }
    );
    sharedCardObs = obs;
    for (const node of cardNodes.values()) obs.observe(node);

    return () => {
      obs.disconnect();
      if (sharedCardObs === obs) sharedCardObs = null;
    };
  });

  // Trigger wave cleanly when async strokes arrive for cards already in the viewport
  $effect(() => {
    void atlas;
    untrack(() => flushReveals());
  });

  function registerCard(id: string) {
    return (node: HTMLElement) => {
      cardNodes.set(id, node);
      if (!revealedIds.has(id)) sharedCardObs?.observe(node);
      return () => {
        if (cardNodes.get(id) === node) cardNodes.delete(id);
        inViewIds.delete(id);
        sharedCardObs?.unobserve(node);
      };
    };
  }

  const virtualizing = $derived(cols > 0 && items.length > 240);
  const totalRows = $derived(cols > 0 ? Math.ceil(items.length / cols) : 0);
  const startIdx = $derived(virtualizing ? startRow * cols : 0);
  const endIdx = $derived(virtualizing ? Math.min(items.length, endRow * cols) : items.length);
  const visibleItems = $derived(items.slice(startIdx, endIdx));
  const topSpacerPx = $derived(virtualizing && startRow > 0 ? startRow * (cardH + gap) : 0);
  const bottomSpacerPx = $derived(
    virtualizing && endRow < totalRows ? Math.max(0, totalRows - endRow) * (cardH + gap) : 0
  );
  const drawingsLabel = $derived(t(dict, 'drawings'));

  function handleCardClick(e: MouseEvent, g: GlyphMeta): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    onOpenGlyph(g);
  }
</script>

<div class="ex-container">
  <div
    bind:this={gridEl}
    class="museum-grid"
    aria-label="Sinosphere character matrix"
    style={topSpacerPx > 0 || bottomSpacerPx > 0
      ? `padding-top:${16 + topSpacerPx}px;padding-bottom:${40 + bottomSpacerPx}px;`
      : undefined}
  >
    {#each visibleItems as g, offset (g.id)}
      {const idx = $derived(startIdx + offset)}
      {const entry = $derived(atlas[g.id])}
      {const count = $derived(entry?.n || 0)}
      {const liveTick = $derived(liveUpdateNonce[g.id] || 0)}
      {const waveDelay = $derived(revealedMap[g.id])}
      <a
        {@attach registerCard(g.id)}
        href={`/char/${encodeURIComponent(g.char)}`}
        data-glyph-id={g.id}
        data-grid-idx={idx}
        class="m-card {count > 0 ? 'is-drawn' : ''} {g.id === 'U+611B' ? 'pinned-love' : ''} {g.tier === 4 || String(activeGroup).startsWith('historical') ? 'is-historical' : ''} {liveTick > 0 ? 'is-live-updated' : ''}"
        title={`${g.char} ${g.flags}`}
        onclick={(e) => handleCardClick(e, g)}
      >
        <div class="cell-flags-top"><span class="cell-flags">{g.flags}</span></div>
        <div class="cell-glyph-wrap">
          {#if hasStrokes(entry)}
            {#key `${g.id}-${liveTick}`}
              <GlyphSvg
                strokes={entry.s}
                order={entry.o ?? null}
                strokeWidth={STROKE_WIDTH.STANDARD}
                autoFit
                animateWave={liveTick > 0 || waveDelay !== undefined}
                waveOffsetSec={liveTick > 0 ? 0 : waveDelay ?? 0}
              />
            {/key}
          {:else}
            <span class="cell-ghost-char">{g.char}</span>
          {/if}
        </div>
        <div class="cell-count-bottom" title={count > 0 ? `${count} ${drawingsLabel}` : undefined}>
          {count > 0 ? count.toLocaleString() : '\u00a0'}
        </div>
      </a>
    {/each}
  </div>
</div>

{#if hasMore}
  <div bind:this={sentinelEl} class="matrix-load-more feed-load-more">
    <span class="feed-load-more-status" role="status" aria-live="polite">
      {loadingMore ? t(dict, 'loading') : '\u00a0'}
    </span>
  </div>
{/if}
