<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto, pushState, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { SITE_NAME } from '$lib/constants';
  import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { getAppState } from '$lib/state/appState.svelte';
  import { mergeAtlasEntry, mergeAtlasMap } from '$lib/state/statsMerge';
  import { handleLegacyHomeHashes, buildHomeQueryUrl } from '$lib/utils/homeUrl';
  import {
    CATALOG_APPEND_LIMIT,
    CATALOG_INITIAL_LIMIT,
    IDLE_PREWARM_DELAY_MS,
    IDLE_PREWARM_PAGES,
    MAX_CONCURRENT_CATALOG_PAGES,
    RUNWAY_ROWS_THRESHOLD,
    createAtlasBatchScheduler,
    createCatalogPagePump,
  } from '$lib/utils/matrixScroll';
  import { recordShallowNavigation } from '$lib/utils/navigation';
  import { trackEvent } from '$lib/utils/telemetry';
  import type { AtlasEntry, GlyphDetail, GlyphMeta, GroupId, RecentFeedItem, RegionalReading } from '$lib/types';
  import SpecimenHero from '$lib/components/SpecimenHero.svelte';
  import MatrixGrid from '$lib/components/MatrixGrid.svelte';
  import DrawStudioModal from '$lib/components/DrawStudioModal.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  const initNav = untrack(() => ({
    group: page.state.homeGroup ?? init.activeGroup,
    script: page.state.homeScript ?? init.activeScript,
    query: page.state.homeQuery ?? init.searchQuery,
  }));
  let activeGroup = $state<GroupId>(initNav.group);
  let activeScript = $state<HistoricalScriptId>(initNav.script);
  let searchQuery = $state<string>(initNav.query);
  let items = $state.raw<GlyphMeta[]>(init.items);
  let atlas = $state.raw<Record<string, AtlasEntry>>({ ...init.atlas });
  let hasMore = $state<boolean>(init.hasMore);
  let recentFeed = $state<RecentFeedItem[]>(init.recentFeed);
  let liveUpdateNonce = $state<Record<string, number>>({});

  let initialModalGlyph = $state<GlyphMeta | null>(init.modalGlyph);
  let studioDetail = $state<GlyphDetail | null>(init.modalDetail);
  let studioReadings = $state<RegionalReading[]>(init.modalReadings);
  let studioRelated = $state<GlyphMeta[]>(init.modalRelated || []);
  let initialModalRegion = $state<string | null>(init.modalRegion);
  let DesktopQrComp = $state<typeof import('$lib/components/DesktopQrDialog.svelte').default | null>(null);
  let qrDismissed = $state(false);

  // Shallow-routed modal driven cleanly by SvelteKit page.state (so Back/Forward preserves scroll!)
  const studioGlyph = $derived(page.state.modalGlyph !== undefined ? page.state.modalGlyph : initialModalGlyph);
  const studioRegion = $derived(page.state.modalRegion !== undefined ? page.state.modalRegion : initialModalRegion);
  const pageTitle = $derived(
    studioGlyph
      ? `${studioGlyph.char} (${studioGlyph.id}) Stroke Order & Crowd Shape — ${SITE_NAME}`
      : data.homeTitle || data.seo.title
  );

  let sliceGen = 0;
  let initialLoading = false;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  let prewarmRaf = 0;
  let prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  let initialFetchController: AbortController | null = null;
  const appendControllers = new Map<number, AbortController>();
  const pagePump = createCatalogPagePump({
    initialOffset: init.items.length,
    total: init.total,
    hasMore: init.hasMore,
  });
  let lastDataRef = init;
  let loadedSliceKey = `${init.activeGroup}|${init.activeScript}|${init.searchQuery.trim()}`;

  const atlasScheduler = createAtlasBatchScheduler({
    getAtlas: () => atlas,
    fetchBatch: async (ids) => {
      const res = (await fetch(`/api/atlas?ids=${encodeURIComponent(ids.join(','))}`).then((r) => r.json())) as {
        ok?: boolean;
        atlas?: Record<string, AtlasEntry>;
      };
      return res?.ok && res.atlas ? res.atlas : null;
    },
    onMerged: (incoming) => {
      atlas = mergeAtlasSafe(atlas, incoming);
    },
  });

  function cancelPendingPrewarm(): void {
    if (prewarmRaf) { cancelAnimationFrame(prewarmRaf); prewarmRaf = 0; }
    if (prewarmTimer) { clearTimeout(prewarmTimer); prewarmTimer = null; }
  }

  function abortInFlightCatalogFetches(): void {
    initialFetchController?.abort();
    initialFetchController = null;
    for (const ctrl of appendControllers.values()) ctrl.abort();
    appendControllers.clear();
  }

  function resetCatalogPipeline(next: { initialOffset: number; total?: number; hasMore: boolean }): number {
    cancelPendingPrewarm();
    abortInFlightCatalogFetches();
    atlasScheduler.clearPending();
    sliceGen += 1;
    initialLoading = false;
    pagePump.reset(next);
    return sliceGen;
  }

  function scheduleIdlePrewarm(): void {
    if (typeof window === 'undefined' || !hasMore || initialLoading) return;
    cancelPendingPrewarm();
    const gen = sliceGen;
    prewarmRaf = requestAnimationFrame(() => {
      prewarmRaf = 0;
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null;
        if (gen !== sliceGen || !hasMore || initialLoading) return;
        pumpCatalogPages(IDLE_PREWARM_PAGES);
      }, IDLE_PREWARM_DELAY_MS);
    });
  }

  // Sync homepage tab / historical script / search query on browser Back/Forward & route re-entry
  $effect(() => {
    const currentData = data;
    const stateGroup = page.state.homeGroup;
    const stateScript = page.state.homeScript;
    const stateQuery = page.state.homeQuery;

    if (currentData !== lastDataRef) {
      lastDataRef = currentData;
      if (stateGroup === undefined) {
        if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
        resetCatalogPipeline({
          initialOffset: currentData.items.length,
          total: currentData.total,
          hasMore: currentData.hasMore,
        });
        activeGroup = currentData.activeGroup;
        activeScript = currentData.activeScript;
        searchQuery = currentData.searchQuery;
        items = currentData.items;
        atlas = mergeAtlasSafe(untrack(() => atlas), currentData.atlas);
        hasMore = currentData.hasMore;
        recentFeed = currentData.recentFeed;
        initialModalGlyph = currentData.modalGlyph;
        studioDetail = currentData.modalDetail;
        studioReadings = currentData.modalReadings;
        studioRelated = currentData.modalRelated || [];
        initialModalRegion = currentData.modalRegion;
        loadedSliceKey = `${currentData.activeGroup}|${currentData.activeScript}|${currentData.searchQuery.trim()}`;
        scheduleIdlePrewarm();
        return;
      }
    }

    const targetGroup = stateGroup ?? currentData.activeGroup;
    const targetScript = stateScript ?? currentData.activeScript;
    const targetQuery = stateQuery ?? currentData.searchQuery;
    const targetKey = `${targetGroup}|${targetScript}|${targetQuery.trim()}`;
    if (targetKey === loadedSliceKey) return;

    if (searchTimer) { clearTimeout(searchTimer); searchTimer = null; }
    activeGroup = targetGroup;
    activeScript = targetScript;
    if (untrack(() => searchQuery).trim() !== targetQuery.trim()) {
      searchQuery = targetQuery;
    }
    loadedSliceKey = targetKey;
    void fetchInitialCatalogSlice(targetGroup, targetQuery, targetScript);
  });

  function mergeAtlasSafe(
    prev: Record<string, AtlasEntry>,
    incoming: Record<string, AtlasEntry> | null | undefined
  ): Record<string, AtlasEntry> {
    return mergeAtlasMap(prev, incoming);
  }

  function recoverMissingStrokes(ids: string[]): void {
    atlasScheduler.enqueue(ids);
  }

  function queueMissingFromItems(list: GlyphMeta[]): void {
    const missingIds: string[] = [];
    for (let i = 0; i < list.length; i++) {
      const id = list[i].id;
      const entry = atlas[id];
      if ((entry?.n || 0) > 0 && !entry?.s?.length) missingIds.push(id);
    }
    if (missingIds.length > 0) recoverMissingStrokes(missingIds);
  }

  function pumpCatalogPages(maxToSchedule = MAX_CONCURRENT_CATALOG_PAGES): void {
    if (!hasMore || initialLoading) return;
    const offsets = pagePump.takeNextOffsets(maxToSchedule);
    if (offsets.length === 0) return;

    const gen = sliceGen;
    const group = activeGroup;
    const script = activeScript;
    const q = searchQuery;

    for (const offset of offsets) {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (ctrl) appendControllers.set(offset, ctrl);
      const qs = new URLSearchParams({ group, q, offset: String(offset), limit: String(CATALOG_APPEND_LIMIT) });
      if (group === 'historical') qs.set('script', script);

      void (async () => {
        try {
          const response = await fetch(`/api/catalog-page?${qs}`, ctrl ? { signal: ctrl.signal } : undefined);
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const res = (await response.json()) as {
            ok?: boolean; items?: GlyphMeta[]; atlas?: Record<string, AtlasEntry>; hasMore?: boolean; total?: number;
          };
          if (gen !== sliceGen) return;
          if (!res?.ok) { pagePump.markFailed(offset); return; }
          if (res.atlas) atlas = mergeAtlasSafe(atlas, res.atlas);
          const { flushedItems, hasMore: nextHasMore, cancelOffsets } = pagePump.resolvePage(offset, {
            items: res.items || [],
            hasMore: Boolean(res.hasMore),
            total: res.total,
          });
          for (const cancelOff of cancelOffsets) {
            appendControllers.get(cancelOff)?.abort();
            appendControllers.delete(cancelOff);
          }
          if (flushedItems.length > 0) {
            const seen = new Set(items.map((it) => it.id));
            const unique = flushedItems.filter((it) => {
              if (seen.has(it.id)) return false;
              seen.add(it.id);
              return true;
            });
            if (unique.length > 0) items = [...items, ...unique];
            queueMissingFromItems(flushedItems);
          }
          hasMore = nextHasMore;
        } catch {
          if (gen === sliceGen && !ctrl?.signal.aborted) pagePump.markFailed(offset);
        } finally {
          if (appendControllers.get(offset) === ctrl) appendControllers.delete(offset);
        }
      })();
    }
  }

  function handleEnsureBuffer(remainingRows: number): void {
    if (!hasMore || initialLoading) return;
    if (remainingRows < RUNWAY_ROWS_THRESHOLD) pumpCatalogPages(MAX_CONCURRENT_CATALOG_PAGES);
  }

  async function fetchInitialCatalogSlice(
    group: GroupId,
    q: string,
    script: HistoricalScriptId = activeScript
  ): Promise<void> {
    const gen = resetCatalogPipeline({ initialOffset: 0, total: 0, hasMore: false });
    initialLoading = true;
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    initialFetchController = ctrl;
    try {
      const qs = new URLSearchParams({ group, q, offset: '0', limit: String(CATALOG_INITIAL_LIMIT) });
      if (group === 'historical') qs.set('script', script);
      const res = (await fetch(`/api/catalog-page?${qs}`, ctrl ? { signal: ctrl.signal } : undefined).then((r) => r.json())) as {
        ok?: boolean; items?: GlyphMeta[]; atlas?: Record<string, AtlasEntry>; hasMore?: boolean; total?: number;
      };
      if (gen !== sliceGen || !res?.ok) return;
      const nextItems = res.items || [];
      items = nextItems;
      if (res.atlas) atlas = mergeAtlasSafe(atlas, res.atlas);
      hasMore = Boolean(res.hasMore);
      pagePump.reset({ initialOffset: nextItems.length, total: res.total ?? 0, hasMore });
      initialLoading = false;
      queueMissingFromItems(nextItems);
      if (q.trim()) {
        trackEvent('search_query', { dim: nextItems.length > 0 ? 'hit' : 'miss', lang: appState.lang });
      }
      if (hasMore) pumpCatalogPages(IDLE_PREWARM_PAGES);
    } catch { /* non-blocking */ } finally {
      if (gen === sliceGen) {
        initialLoading = false;
        if (initialFetchController === ctrl) initialFetchController = null;
      }
    }
  }

  function handleSelectGroup(next: GroupId): void {
    if (next === activeGroup) return;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    activeGroup = next;
    const trimmedQ = searchQuery.trim();
    loadedSliceKey = `${next}|${activeScript}|${trimmedQ}`;
    const nextUrl = buildHomeQueryUrl(next, searchQuery, activeScript);
    pushState(nextUrl, {
      homeGroup: next,
      homeScript: activeScript,
      homeQuery: trimmedQ,
    });
    recordShallowNavigation('push', nextUrl);
    void fetchInitialCatalogSlice(next, searchQuery, activeScript);
  }

  function handleSelectScript(nextScript: HistoricalScriptId): void {
    if (nextScript === activeScript && activeGroup === 'historical') return;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    activeGroup = 'historical';
    activeScript = nextScript;
    const trimmedQ = searchQuery.trim();
    loadedSliceKey = `historical|${nextScript}|${trimmedQ}`;
    const nextUrl = buildHomeQueryUrl('historical', searchQuery, nextScript);
    pushState(nextUrl, {
      homeGroup: 'historical',
      homeScript: nextScript,
      homeQuery: trimmedQ,
    });
    recordShallowNavigation('push', nextUrl);
    void fetchInitialCatalogSlice('historical', searchQuery, nextScript);
  }

  function handleSearchChange(nextQ: string, immediate = false): void {
    searchQuery = nextQ;
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }
    const run = () => {
      searchTimer = null;
      const trimmedQ = nextQ.trim();
      loadedSliceKey = `${activeGroup}|${activeScript}|${trimmedQ}`;
      const nextUrl = buildHomeQueryUrl(activeGroup, nextQ, activeScript);
      if (typeof window !== 'undefined') {
        const curUrl = `${window.location.pathname}${window.location.search}`;
        if (curUrl !== nextUrl || page.state.homeQuery !== trimmedQ) {
          const prevState = $state.snapshot(page.state);
          replaceState(nextUrl, {
            ...prevState,
            homeGroup: activeGroup,
            homeScript: activeScript,
            homeQuery: trimmedQ,
          });
          recordShallowNavigation('replace', nextUrl);
        }
      }
      void fetchInitialCatalogSlice(activeGroup, nextQ, activeScript);
    };
    if (immediate) run();
    else searchTimer = setTimeout(run, 180);
  }

  function handleOpenGlyph(meta: GlyphMeta): void {
    const plainMeta = $state.snapshot(meta);
    const nextDepth = (studioGlyph ? (page.state.modalDepth ?? (page.state.modalPushed ? 1 : 0)) : 0) + 1;
    initialModalGlyph = null;
    studioDetail = null;
    studioReadings = [];
    studioRelated = [];
    initialModalRegion = null;
    const homeUrl = page.state.homeUrl || buildHomeQueryUrl(activeGroup, searchQuery, activeScript);
    const targetUrl = `/char/${encodeURIComponent(plainMeta.char)}`;
    pushState(targetUrl, {
      modalGlyph: plainMeta,
      modalRegion: null,
      modalPushed: true,
      modalDepth: nextDepth,
      homeUrl,
      homeGroup: activeGroup,
      homeScript: activeScript,
      homeQuery: searchQuery.trim(),
    });
    recordShallowNavigation('push', targetUrl);
  }

  async function handleOpenCharById(char: string, glyphId: string): Promise<void> {
    const existing = items.find((it) => it.id === glyphId);
    if (existing) { handleOpenGlyph(existing); return; }
    try {
      const res = (await fetch(`/api/glyph-meta?ids=${encodeURIComponent(glyphId)}`).then((r) => r.json())) as { byId?: Record<string, GlyphMeta> };
      if (res?.byId?.[glyphId]) { handleOpenGlyph(res.byId[glyphId]); return; }
    } catch { /* fallback below */ }
    void goto(`/char/${encodeURIComponent(char)}`);
  }

  function handleSelectModalRegion(r: string | null): void {
    if (!studioGlyph) return;
    const plainMeta = $state.snapshot(studioGlyph);
    const prevState = $state.snapshot(page.state);
    const target = `/char/${encodeURIComponent(plainMeta.char)}${r ? `?region=${encodeURIComponent(r)}` : ''}`;
    replaceState(target, {
      ...prevState,
      modalGlyph: plainMeta,
      modalRegion: r,
      homeGroup: activeGroup,
      homeScript: activeScript,
      homeQuery: searchQuery.trim(),
    });
    recordShallowNavigation('replace', target);
  }

  function handleCloseGlyph(): void {
    studioDetail = null;
    studioReadings = [];
    studioRelated = [];
    initialModalGlyph = null;
    initialModalRegion = null;
    if (page.state.modalPushed) {
      const depth = page.state.modalDepth ?? 1;
      if (depth <= 1) window.history.back();
      else window.history.go(-depth);
    } else {
      const homeUrl = buildHomeQueryUrl(activeGroup, searchQuery, activeScript);
      replaceState(homeUrl, {
        modalGlyph: null,
        modalRegion: null,
        modalPushed: false,
        modalDepth: 0,
        homeGroup: activeGroup,
        homeScript: activeScript,
        homeQuery: searchQuery.trim(),
      });
      recordShallowNavigation('replace', homeUrl);
    }
  }

  function handleGlyphLoaded(glyph: GlyphDetail, nextAtlas?: AtlasEntry): void {
    const entry: AtlasEntry = nextAtlas || {
      n: glyph.drawingCount, s: glyph.meanStrokes, o: glyph.consensusOrder, sh: glyph.dominantShare, u: glyph.updatedAt ?? null,
    };
    if (entry.s?.length || entry.n > 0) {
      const prevEntry = atlas[glyph.glyphId];
      const prevN = prevEntry?.n || 0;
      const merged = mergeAtlasEntry(prevEntry, entry);
      if (merged && merged !== prevEntry) {
        atlas = { ...atlas, [glyph.glyphId]: merged };
      }
      if ((merged?.n || 0) > prevN) {
        liveUpdateNonce = { ...liveUpdateNonce, [glyph.glyphId]: (liveUpdateNonce[glyph.glyphId] || 0) + 1 };
      }
      appState.mergeLogoAtlas({ [glyph.glyphId]: entry });
    }
  }

  async function pollBootstrap(): Promise<void> {
    try {
      const res = (await fetch('/api/bootstrap').then((r) => r.json())) as {
        ok?: boolean; stats?: typeof appState.stats; atlas?: Record<string, AtlasEntry>; recentFeed?: RecentFeedItem[];
      };
      if (!res?.ok) return;
      if (res.stats) appState.mergeStats(res.stats);
      if (Array.isArray(res.recentFeed)) recentFeed = res.recentFeed;
      if (res.atlas) {
        const bumped: Record<string, number> = {};
        for (const [id, entry] of Object.entries(res.atlas)) {
          if ((atlas[id]?.n || 0) > 0 && (entry?.n || 0) > (atlas[id]?.n || 0)) {
            bumped[id] = (liveUpdateNonce[id] || 0) + 1;
          }
        }
        atlas = mergeAtlasSafe(atlas, res.atlas);
        appState.mergeLogoAtlas(res.atlas);
        if (Object.keys(bumped).length > 0) liveUpdateNonce = { ...liveUpdateNonce, ...bumped };
      }
    } catch { /* non-blocking */ }
  }

  onMount(() => {
    const unsubDrawings = appState.onDrawingSaved((glyphId, entry) => {
      atlas = mergeAtlasSafe(atlas, { [glyphId]: entry });
      liveUpdateNonce = { ...liveUpdateNonce, [glyphId]: (liveUpdateNonce[glyphId] || 0) + 1 };
    });

    if (handleLegacyHomeHashes((payload) => appState.openReplay(payload))) {
      return () => unsubDrawings();
    }

    try {
      if (window.sessionStorage.getItem('sinosphere_qr_dismissed') === '1') qrDismissed = true;
      else if (window.matchMedia('(min-width: 821px) and (pointer: fine)').matches && !studioGlyph) {
        import('$lib/components/DesktopQrDialog.svelte').then((m) => (DesktopQrComp = m.default));
      }
    } catch { /* ignore */ }

    scheduleIdlePrewarm();

    const poll = setInterval(() => { if (document.visibilityState === 'visible') void pollBootstrap(); }, 60000);
    const onVisible = () => { if (document.visibilityState === 'visible') void pollBootstrap(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubDrawings();
      cancelPendingPrewarm();
      abortInFlightCatalogFetches();
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      if (searchTimer) clearTimeout(searchTimer);
    };
  });
</script>

<svelte:head>
  <title>{pageTitle}</title>
</svelte:head>
<SeoHead seo={data.seo} omitTitle />

<main style="flex:1;">
  <h1 class="sr-only">{data.seo.title}</h1>
  <SpecimenHero
    lang={appState.lang} dict={appState.dict} stats={appState.stats} {recentFeed} {activeGroup} {activeScript} {searchQuery}
    onSelectGroup={handleSelectGroup} onSelectScript={handleSelectScript} onSearchChange={handleSearchChange}
    onStartDrawing={() => appState.openSession('matrix', activeGroup === 'historical' ? activeScript : null)}
    onStartHistoricalDrawing={() => appState.openSession('historical', activeScript)}
    onOpenChar={handleOpenCharById}
  />

  <MatrixGrid
    {items} {atlas} {liveUpdateNonce} activeGroup={activeGroup === 'historical' ? (`historical:${activeScript}` as GroupId) : activeGroup}
    {hasMore} dict={appState.dict}
    onOpenGlyph={handleOpenGlyph}
    onEnsureBuffer={handleEnsureBuffer}
    onEnsureStrokes={recoverMissingStrokes}
  />

  {#if DesktopQrComp && !qrDismissed && !studioGlyph && !appState.sessionOpen && !appState.sharedReplay}
    <DesktopQrComp
      dict={appState.dict}
      onDismiss={() => {
        qrDismissed = true;
        trackEvent('qr_banner_dismiss', { dim: 'dismiss', lang: appState.lang });
        try { window.sessionStorage.setItem('sinosphere_qr_dismissed', '1'); } catch { /* ignore */ }
      }}
    />
  {/if}

  {#if studioGlyph}
    <DrawStudioModal
      lang={appState.lang} dict={appState.dict} glyphMeta={studioGlyph}
      atlasEntry={atlas[studioGlyph.id] ?? null}
      atlasMap={atlas}
      initialGlyphDetail={studioDetail} initialReadings={studioReadings} initialRelated={studioRelated} selectedRegion={studioRegion}
      onSelectRegion={handleSelectModalRegion}
      onSelectGlyph={handleOpenGlyph}
      onAtlasMerge={(incoming) => (atlas = mergeAtlasSafe(atlas, incoming))}
      onGlyphLoaded={handleGlyphLoaded} onClose={handleCloseGlyph}
    />
  {/if}
</main>
