<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto, pushState, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { SITE_NAME } from '$lib/constants';
  import type { HistoricalScriptId } from '$lib/domain/catalogRanges';
  import { getAppState } from '$lib/state/appState.svelte';
  import { handleLegacyHomeHashes, buildHomeQueryUrl } from '$lib/utils/homeUrl';
  import { trackEvent } from '$lib/utils/telemetry';
  import type { AtlasEntry, GlyphDetail, GlyphMeta, GroupId, RecentFeedItem, RegionalReading } from '$lib/types';
  import SpecimenHero from '$lib/components/SpecimenHero.svelte';
  import MatrixGrid from '$lib/components/MatrixGrid.svelte';
  import DrawStudioModal from '$lib/components/DrawStudioModal.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  let activeGroup = $state<GroupId>(init.activeGroup);
  let activeScript = $state<HistoricalScriptId>(init.activeScript);
  let searchQuery = $state<string>(init.searchQuery);
  let items = $state<GlyphMeta[]>(init.items);
  let atlas = $state<Record<string, AtlasEntry>>({ ...init.atlas });
  let hasMore = $state<boolean>(init.hasMore);
  let loadingMore = $state(false);
  let recentFeed = $state<RecentFeedItem[]>(init.recentFeed);
  let liveUpdateNonce = $state<Record<string, number>>({});

  let initialModalGlyph = $state<GlyphMeta | null>(init.modalGlyph);
  let studioDetail = $state<GlyphDetail | null>(init.modalDetail);
  let studioReadings = $state<RegionalReading[]>(init.modalReadings);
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

  let queryVersion = 0;
  let searchTimer: ReturnType<typeof setTimeout> | null = null;
  const atlasInFlight = new Set<string>();
  const atlasRetries = new Map<string, number>();

  function mergeAtlasSafe(
    prev: Record<string, AtlasEntry>,
    incoming: Record<string, AtlasEntry>
  ): Record<string, AtlasEntry> {
    const next = { ...prev };
    for (const [id, entry] of Object.entries(incoming)) {
      const existing = prev[id];
      if (existing?.s?.length && !entry?.s?.length) {
        next[id] = { ...existing, n: Math.max(existing.n || 0, entry?.n || 0) };
      } else {
        next[id] = entry;
      }
    }
    return next;
  }

  async function recoverMissingStrokes(ids: string[]): Promise<void> {
    const candidates = ids.filter((id) => {
      const entry = atlas[id];
      return (entry?.n || 0) > 0 && !entry?.s?.length && !atlasInFlight.has(id) && (atlasRetries.get(id) || 0) < 2;
    }).slice(0, 60);
    if (candidates.length === 0) return;

    let maxAttempt = 0;
    for (const id of candidates) {
      atlasInFlight.add(id);
      const nextTry = (atlasRetries.get(id) || 0) + 1;
      atlasRetries.set(id, nextTry);
      if (nextTry > maxAttempt) maxAttempt = nextTry;
    }

    try {
      await new Promise((r) => setTimeout(r, maxAttempt === 1 ? 450 : 1500));
      const res = (await fetch(`/api/atlas?ids=${encodeURIComponent(candidates.join(','))}`).then((r) => r.json())) as {
        ok?: boolean; atlas?: Record<string, AtlasEntry>;
      };
      if (res?.ok && res.atlas) {
        atlas = mergeAtlasSafe(atlas, res.atlas);
        for (const [id, entry] of Object.entries(res.atlas)) {
          if (entry?.s?.length) atlasRetries.delete(id);
        }
      }
    } catch { /* non-blocking */ } finally {
      for (const id of candidates) atlasInFlight.delete(id);
    }
  }

  async function fetchCatalogSlice(
    group: GroupId,
    q: string,
    offset: number,
    append: boolean,
    script: HistoricalScriptId = activeScript
  ): Promise<void> {
    const v = ++queryVersion;
    loadingMore = true;
    try {
      const qs = new URLSearchParams({ group, q, offset: String(offset), limit: append ? '96' : '72' });
      if (group === 'historical') qs.set('script', script);
      const res = (await fetch(`/api/catalog-page?${qs}`).then((r) => r.json())) as {
        ok?: boolean; items?: GlyphMeta[]; atlas?: Record<string, AtlasEntry>; hasMore?: boolean;
      };
      if (v !== queryVersion || !res?.ok) return;
      if (append) {
        const seen = new Set(items.map((it) => it.id));
        items = [...items, ...(res.items || []).filter((it) => !seen.has(it.id))];
      } else {
        items = res.items || [];
      }
      if (res.atlas) atlas = mergeAtlasSafe(atlas, res.atlas);
      hasMore = Boolean(res.hasMore);
      const missingIds = (res.items || [])
        .map((it) => it.id)
        .filter((id) => (atlas[id]?.n || 0) > 0 && !atlas[id]?.s?.length);
      if (missingIds.length > 0) void recoverMissingStrokes(missingIds);
      if (!append && q.trim()) {
        trackEvent('search_query', { dim: (res.items || []).length > 0 ? 'hit' : 'miss', lang: appState.lang });
      }
    } catch { /* non-blocking */ } finally {
      if (v === queryVersion) loadingMore = false;
    }
  }

  function handleSelectGroup(next: GroupId): void {
    if (next === activeGroup) return;
    activeGroup = next;
    replaceState(buildHomeQueryUrl(next, searchQuery, activeScript), {});
    void fetchCatalogSlice(next, searchQuery, 0, false, activeScript);
  }

  function handleSelectScript(nextScript: HistoricalScriptId): void {
    if (nextScript === activeScript && activeGroup === 'historical') return;
    activeGroup = 'historical';
    activeScript = nextScript;
    replaceState(buildHomeQueryUrl('historical', searchQuery, nextScript), {});
    void fetchCatalogSlice('historical', searchQuery, 0, false, nextScript);
  }

  function handleSearchChange(nextQ: string): void {
    searchQuery = nextQ;
    replaceState(buildHomeQueryUrl(activeGroup, nextQ, activeScript), {});
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      void fetchCatalogSlice(activeGroup, nextQ, 0, false, activeScript);
    }, 180);
  }

  function handleOpenGlyph(meta: GlyphMeta): void {
    const plainMeta = $state.snapshot(meta);
    initialModalGlyph = null;
    studioDetail = null;
    studioReadings = [];
    initialModalRegion = null;
    const homeUrl = buildHomeQueryUrl(activeGroup, searchQuery, activeScript);
    pushState(`/char/${encodeURIComponent(plainMeta.char)}`, { modalGlyph: plainMeta, modalRegion: null, homeUrl });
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
    replaceState(target, { ...prevState, modalGlyph: plainMeta, modalRegion: r });
  }

  function handleCloseGlyph(): void {
    studioDetail = null;
    studioReadings = [];
    initialModalGlyph = null;
    initialModalRegion = null;
    if (page.state.modalGlyph) {
      window.history.back();
    } else {
      replaceState(buildHomeQueryUrl(activeGroup, searchQuery, activeScript), { modalGlyph: null, modalRegion: null });
    }
  }

  function handleGlyphLoaded(glyph: GlyphDetail, nextAtlas?: AtlasEntry): void {
    const entry: AtlasEntry = nextAtlas || {
      n: glyph.drawingCount, s: glyph.meanStrokes, o: glyph.consensusOrder, sh: glyph.dominantShare, u: glyph.updatedAt ?? null,
    };
    if (entry.s?.length || entry.n > 0) {
      const prevN = atlas[glyph.glyphId]?.n || 0;
      atlas = { ...atlas, [glyph.glyphId]: entry };
      if (entry.n > prevN) liveUpdateNonce = { ...liveUpdateNonce, [glyph.glyphId]: (liveUpdateNonce[glyph.glyphId] || 0) + 1 };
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
          if ((atlas[id]?.n || 0) > 0 && entry.n > (atlas[id]?.n || 0)) bumped[id] = (liveUpdateNonce[id] || 0) + 1;
        }
        atlas = mergeAtlasSafe(atlas, res.atlas);
        appState.mergeLogoAtlas(res.atlas);
        if (Object.keys(bumped).length > 0) liveUpdateNonce = { ...liveUpdateNonce, ...bumped };
      }
    } catch { /* non-blocking */ }
  }

  onMount(() => {
    const unsubDrawings = appState.onDrawingSaved((glyphId, entry) => {
      atlas = { ...atlas, [glyphId]: entry };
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

    const poll = setInterval(() => { if (document.visibilityState === 'visible') void pollBootstrap(); }, 60000);
    const onVisible = () => { if (document.visibilityState === 'visible') void pollBootstrap(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubDrawings();
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      if (searchTimer) clearTimeout(searchTimer);
    };
  });
</script>

<svelte:head>
  <title>{pageTitle}</title>
  <meta name="description" content={data.seo.description} />
  <link rel="canonical" href={data.seo.canonical} />
  <meta property="og:title" content={data.seo.title} />
  <meta property="og:description" content={data.seo.description} />
  <meta property="og:url" content={data.seo.canonical} />
  <meta property="og:type" content={data.seo.ogType} />
  <meta property="og:site_name" content="Sinosphere Sans · 漢字圈共書" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content={data.seo.title} />
  <meta name="twitter:description" content={data.seo.description} />
  {@html data.seo.jsonLdScript}
</svelte:head>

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
    {hasMore} {loadingMore} dict={appState.dict}
    onOpenGlyph={handleOpenGlyph}
    onLoadMore={() => { if (!loadingMore && hasMore) void fetchCatalogSlice(activeGroup, searchQuery, items.length, true, activeScript); }}
    onEnsureStrokes={(ids) => void recoverMissingStrokes(ids)}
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
      initialGlyphDetail={studioDetail} initialReadings={studioReadings} selectedRegion={studioRegion}
      onSelectRegion={handleSelectModalRegion}
      onGlyphLoaded={handleGlyphLoaded} onClose={handleCloseGlyph}
    />
  {/if}
</main>
