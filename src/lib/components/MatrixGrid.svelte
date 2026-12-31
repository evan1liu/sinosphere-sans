<script lang="ts">
  import { untrack } from 'svelte';
  import { SvelteMap, SvelteSet } from 'svelte/reactivity';
  import { isHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import {
    LOAD_AHEAD_MARGIN_PX,
    OVERSCAN_PX,
    OVERSCAN_STROKE_LOOKAHEAD,
    VIRTUALIZE_MIN_ITEMS,
    computeVirtualWindowMetrics,
    computeWaveDelaySec,
    shouldAnimateCardOnReveal,
  } from '$lib/utils/matrixScroll';
  import type { AtlasEntry, GlyphDetail, GlyphMeta, GroupId } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';

  interface Props {
    items: GlyphMeta[];
    atlas: Record<string, AtlasEntry>;
    liveUpdateNonce: Record<string, number>;
    activeGroup: GroupId;
    hasMore: boolean;
    dict: Dict;
    onOpenGlyph: (meta: GlyphMeta) => void;
    onEnsureBuffer: (remainingRows: number) => void;
    onEnsureStrokes?: (ids: string[]) => void;
  }

  let {
    items,
    atlas,
    liveUpdateNonce,
    activeGroup,
    hasMore,
    dict,
    onOpenGlyph,
    onEnsureBuffer,
    onEnsureStrokes,
  }: Props = $props();

  const hasStrokes = (e: AtlasEntry | undefined): e is AtlasEntry & { s: NonNullable<AtlasEntry['s']> } =>
    Boolean(e && Array.isArray(e.s) && e.s.length > 0);

  let gridEl = $state<HTMLDivElement | null>(null);
  let sentinelEl = $state<HTMLDivElement | null>(null);
  let cols = $state(0);
  let cardH = $state(146);
  let gap = $state(14);
  let startRow = $state(0);
  let endRow = $state(24);
  let hasScrolled = false;
  let lastScrollAt = 0;
  let hoverPrefetchTimer: ReturnType<typeof setTimeout> | null = null;
  let modalChunkPreloaded = false;
  const waveDelayMap = new SvelteMap<string, number>();

  interface SharedCacheEntry<T> {
    data: T;
    expiresAt: number;
  }

  interface SharedModalCacheStore {
    glyphs: Map<string, SharedCacheEntry<GlyphDetail>>;
    glyphInFlight: Map<string, Promise<GlyphDetail | null>>;
    metas: Map<string, SharedCacheEntry<Record<string, unknown>>>;
    metaInFlight: Map<string, Promise<Record<string, unknown> | null>>;
  }

  const MODAL_CACHE_KEY = '__sinosphereModalCacheV1';
  const PREFETCH_TTL_MS = 60_000;
  const PREFETCH_MAX_ENTRIES = 64;
  const MAX_CONCURRENT_PREFETCH = 4;
  const HOVER_INTENT_MS = 85;
  const SCROLL_COOLDOWN_MS = 180;

  function getSharedModalCache(): SharedModalCacheStore {
    const g = globalThis as Record<string, unknown>;
    let store = g[MODAL_CACHE_KEY] as SharedModalCacheStore | undefined;
    if (!store) {
      store = {
        glyphs: new Map(),
        glyphInFlight: new Map(),
        metas: new Map(),
        metaInFlight: new Map(),
      };
      g[MODAL_CACHE_KEY] = store;
    }
    return store;
  }

  function putLru<T>(map: Map<string, SharedCacheEntry<T>>, key: string, data: T): void {
    if (map.size >= PREFETCH_MAX_ENTRIES && !map.has(key)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.delete(key);
    map.set(key, { data, expiresAt: Date.now() + PREFETCH_TTL_MS });
  }

  function prefetchGlyphForModal(id: string, includeMeta: boolean): void {
    if (typeof window === 'undefined' || !id) return;
    if (!modalChunkPreloaded) {
      modalChunkPreloaded = true;
      void import('./DrawStudioModal.svelte').catch(() => {
        modalChunkPreloaded = false;
      });
    }
    const store = getSharedModalCache();
    const now = Date.now();
    const gHit = store.glyphs.get(id);
    if ((!gHit || now >= gHit.expiresAt) && !store.glyphInFlight.has(id) && store.glyphInFlight.size < MAX_CONCURRENT_PREFETCH) {
      const req = fetch(`/api/glyphs/${encodeURIComponent(id)}`)
        .then((r) => r.json() as Promise<{ ok?: boolean; glyph?: GlyphDetail }>)
        .then((res) => {
          if (res?.ok && res.glyph) {
            putLru(store.glyphs, id, res.glyph);
            return res.glyph;
          }
          return null;
        })
        .catch(() => null)
        .finally(() => {
          if (store.glyphInFlight.get(id) === req) store.glyphInFlight.delete(id);
        });
      store.glyphInFlight.set(id, req);
    }
    if (includeMeta) {
      const mKey = `${id}|0`;
      const mHit = store.metas.get(mKey);
      if ((!mHit || now >= mHit.expiresAt) && !store.metaInFlight.has(mKey) && store.metaInFlight.size < MAX_CONCURRENT_PREFETCH) {
        const req = fetch(`/api/glyph-meta?ids=${encodeURIComponent(id)}&readings=1&related=1`)
          .then((r) => r.json() as Promise<Record<string, unknown>>)
          .then((res) => {
            if (res?.ok) {
              putLru(store.metas, mKey, res);
              return res;
            }
            return null;
          })
          .catch(() => null)
          .finally(() => {
            if (store.metaInFlight.get(mKey) === req) store.metaInFlight.delete(mKey);
          });
        store.metaInFlight.set(mKey, req);
      }
    }
  }

  function cancelHoverPrefetch(): void {
    if (hoverPrefetchTimer) {
      clearTimeout(hoverPrefetchTimer);
      hoverPrefetchTimer = null;
    }
  }

  function handleCardPointerDown(e: PointerEvent, g: GlyphMeta): void {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    cancelHoverPrefetch();
    prefetchGlyphForModal(g.id, true);
  }

  function handleCardPointerEnter(e: PointerEvent, g: GlyphMeta): void {
    if (e.pointerType !== 'mouse') return;
    if (Date.now() - lastScrollAt < SCROLL_COOLDOWN_MS) return;
    cancelHoverPrefetch();
    hoverPrefetchTimer = setTimeout(() => {
      hoverPrefetchTimer = null;
      if (Date.now() - lastScrollAt >= SCROLL_COOLDOWN_MS) {
        prefetchGlyphForModal(g.id, false);
      }
    }, HOVER_INTENT_MS);
  }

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

  function syncVirtualWindow(fromScroll = false): void {
    if (!gridEl || typeof window === 'undefined' || cols <= 0) return;
    const scrollY = window.scrollY || 0;
    if (fromScroll) hasScrolled = true;

    const metrics = computeVirtualWindowMetrics({
      itemCount: items.length,
      cols,
      cardH,
      gap,
      gridRectTop: gridEl.getBoundingClientRect().top,
      viewportHeight: window.innerHeight || 800,
      overscanPx: OVERSCAN_PX,
    });

    if (startRow !== metrics.startRow) startRow = metrics.startRow;
    if (endRow !== metrics.endRow) endRow = metrics.endRow;

    if (hasMore && metrics.needsMoreBuffer && (fromScroll || hasScrolled || scrollY > 0)) {
      onEnsureBuffer(metrics.remainingRows);
    }
  }

  $effect(() => {
    if (!gridEl || typeof window === 'undefined') return;
    untrack(() => {
      measureGrid();
      syncVirtualWindow(false);
    });
    const ro = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => { measureGrid(); syncVirtualWindow(false); })
      : null;
    ro?.observe(gridEl);
    let rafId = 0;
    const onScroll = () => {
      hasScrolled = true;
      lastScrollAt = Date.now();
      cancelHoverPrefetch();
      if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; syncVirtualWindow(true); });
    };
    const onResize = () => {
      if (!rafId) rafId = requestAnimationFrame(() => { rafId = 0; measureGrid(); syncVirtualWindow(false); });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    return () => {
      cancelHoverPrefetch();
      if (rafId) cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  });

  $effect(() => {
    // Recompute virtual window & runway buffer whenever new pages arrive
    void items.length;
    untrack(() => syncVirtualWindow(false));
  });

  // High-margin IntersectionObserver backup on a 1px invisible sentinel (zero visible "Loading..." text!)
  $effect(() => {
    if (!hasMore || !sentinelEl || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting) && (hasScrolled || window.scrollY > 0)) {
          onEnsureBuffer(0);
        }
      },
      { rootMargin: `${LOAD_AHEAD_MARGIN_PX}px` }
    );
    obs.observe(sentinelEl);
    return () => obs.disconnect();
  });

  // Single shared viewport observer so EVERY card (at any scroll position) animates smoothly
  // stroke-by-stroke from scratch once on viewport entry, while SSR HTML stays complete and
  // offscreen overscan cards defer SVG mount until reveal so scrolled cards never flicker.
  const cardNodes = new Map<string, HTMLElement>();
  const inViewIds = new Set<string>();
  const revealedIds = new SvelteSet<string>();
  let observerReady = $state(false);
  let sharedCardObs: IntersectionObserver | null = null;

  function flushReveals(): void {
    if (inViewIds.size === 0) return;
    const c = cols > 0 ? cols : 6;
    const scrollY = typeof window !== 'undefined' ? window.scrollY || 0 : 0;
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
      if (!shouldAnimateCardOnReveal(idx, scrollY)) {
        revealedIds.add(id);
        inViewIds.delete(id);
        if (el) sharedCardObs?.unobserve(el);
        continue;
      }
      ready.push({ id, idx });
    }

    if (missing.length > 0) onEnsureStrokes?.(missing);
    if (ready.length === 0) return;

    let minRow = Infinity;
    for (const item of ready) {
      const row = Math.floor(item.idx / c);
      if (row < minRow) minRow = row;
    }
    for (const item of ready) {
      const col = item.idx % c;
      const rowOffset = Math.min(4, Math.max(0, Math.floor(item.idx / c) - minRow));
      waveDelayMap.set(item.id, computeWaveDelaySec(col, rowOffset));
      revealedIds.add(item.id);
      inViewIds.delete(item.id);
      const el = cardNodes.get(item.id);
      if (el) sharedCardObs?.unobserve(el);
    }
  }

  $effect(() => {
    void activeGroup;
    let obs: IntersectionObserver | null = null;
    untrack(() => {
      revealedIds.clear();
      inViewIds.clear();
      waveDelayMap.clear();
      if (typeof IntersectionObserver === 'undefined') {
        observerReady = false;
        return;
      }
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      obs = new IntersectionObserver(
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
      observerReady = !prefersReducedMotion;
      for (const node of cardNodes.values()) obs.observe(node);
    });

    return () => {
      obs?.disconnect();
      if (obs && sharedCardObs === obs) {
        sharedCardObs = null;
        observerReady = false;
      }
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
      if (!untrack(() => revealedIds.has(id))) sharedCardObs?.observe(node);
      return () => {
        if (cardNodes.get(id) === node) cardNodes.delete(id);
        inViewIds.delete(id);
        waveDelayMap.delete(id);
        sharedCardObs?.unobserve(node);
      };
    };
  }

  const virtualizing = $derived(cols > 0 && items.length > VIRTUALIZE_MIN_ITEMS);
  const totalRows = $derived(cols > 0 ? Math.ceil(items.length / cols) : 0);
  const clampedEndRow = $derived(Math.min(totalRows, endRow));
  const startIdx = $derived(virtualizing ? Math.min(items.length, startRow * cols) : 0);
  const endIdx = $derived(virtualizing ? Math.min(items.length, clampedEndRow * cols) : items.length);
  const visibleItems = $derived(items.slice(startIdx, endIdx));
  const topSpacerPx = $derived(virtualizing && startRow > 0 ? startRow * (cardH + gap) : 0);
  const bottomSpacerPx = $derived(
    virtualizing && clampedEndRow < totalRows ? Math.max(0, totalRows - clampedEndRow) * (cardH + gap) : 0
  );
  const drawingsLabel = $derived(t(dict, 'drawings'));

  // Proactively prefetch missing strokes across the entire overscan window + lookahead ahead
  $effect(() => {
    if (!onEnsureStrokes || items.length === 0) return;
    const scanEnd = Math.min(items.length, endIdx + OVERSCAN_STROKE_LOOKAHEAD);
    const missing: string[] = [];
    for (let i = startIdx; i < scanEnd; i++) {
      const id = items[i].id;
      const entry = atlas[id];
      if ((entry?.n || 0) > 0 && !hasStrokes(entry)) missing.push(id);
    }
    if (missing.length > 0) untrack(() => onEnsureStrokes(missing));
  });

  function handleCardClick(e: MouseEvent, g: GlyphMeta): void {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    cancelHoverPrefetch();
    prefetchGlyphForModal(g.id, true);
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
      {const waveDelay = $derived(waveDelayMap.get(g.id))}
      {const isRevealed = $derived(revealedIds.has(g.id))}
      {const showStrokes = $derived(!observerReady || liveTick > 0 || waveDelay !== undefined || isRevealed)}
      <a
        {@attach registerCard(g.id)}
        href={`/char/${encodeURIComponent(g.char)}`}
        data-glyph-id={g.id}
        data-grid-idx={idx}
        class="m-card {count > 0 ? 'is-drawn' : ''} {g.id === 'U+611B' ? 'pinned-love' : ''} {isHistoricalGlyph(g) || String(activeGroup).startsWith('historical') ? 'is-historical' : ''} {liveTick > 0 ? 'is-live-updated' : ''}"
        title={`${g.char} ${g.flags}`}
        onpointerdown={(e) => handleCardPointerDown(e, g)}
        onpointerenter={(e) => handleCardPointerEnter(e, g)}
        onpointerleave={cancelHoverPrefetch}
        onfocus={() => prefetchGlyphForModal(g.id, true)}
        onclick={(e) => handleCardClick(e, g)}
      >
        <div class="cell-flags-top"><span class="cell-flags">{g.flags}</span></div>
        <div class="cell-glyph-wrap">
          {#if hasStrokes(entry)}
            {#if showStrokes}
              {#key `${g.id}-${liveTick}`}
                <GlyphSvg
                  strokes={entry.s}
                  order={entry.o ?? null}
                  glyphId={g.id}
                  strokeWidth={STROKE_WIDTH.STANDARD}
                  autoFit
                  animateWave={liveTick > 0 || waveDelay !== undefined}
                  waveOffsetSec={liveTick > 0 ? 0 : waveDelay ?? 0}
                />
              {/key}
            {/if}
          {:else}
            <span class="cell-ghost-char">{g.char}</span>
          {/if}
        </div>
        <div class="cell-count-bottom" title={count > 0 ? `${formatCount(count)} ${drawingsLabel}` : undefined}>
          {count > 0 ? formatCount(count) : '\u00a0'}
        </div>
      </a>
    {/each}
  </div>
</div>

{#if hasMore}
  <div bind:this={sentinelEl} style="height:1px;width:100%;" aria-hidden="true"></div>
{/if}
