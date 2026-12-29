<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { getRegionalEntry } from '$lib/domain/regionalShowdown';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import {
    buildSortedVariants,
    computeOverflowOrderCount,
    fetchStrokeCountOrder,
    resolveActiveOrderArray,
    resolveHeroOrderArray,
    resolveStyleOrderArray,
    type StrokeCountOrderPayload,
  } from '$lib/utils/charDetailOrder';
  import { formatCount } from '$lib/utils/formatNumber';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import type {
    AtlasEntry,
    GlyphDetail,
    GlyphDrawingItem,
    GlyphMeta,
    LangCode,
    RegionalReading,
    SubmitDrawingParams,
    SubmitDrawingResult,
  } from '$lib/types';
  import CharDetailHeroControls from './CharDetailHeroControls.svelte';
  import CharDetailReadingsBar from './CharDetailReadingsBar.svelte';
  import GlyphSvg from './GlyphSvg.svelte';
  import GlyphWritingsGallery from './GlyphWritingsGallery.svelte';
  import RegionalShowdownBar from './RegionalShowdownBar.svelte';
  import StrokeOrderVariants from './StrokeOrderVariants.svelte';

  const appState = getAppState();

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    glyphDetail?: GlyphDetail | null;
    atlasEntry?: AtlasEntry | null;
    regionalReadings?: RegionalReading[];
    loading?: boolean;
    selectedRegion?: string | null;
    showInlineDrawButton?: boolean;
    externalQuickDrawOpen?: boolean;
    onQuickDrawChange?: (open: boolean) => void;
    onSelectRegion?: (region: string | null) => void;
    onGlyphUpdated?: (glyph: GlyphDetail, atlasEntry?: AtlasEntry, needsReload?: boolean) => void;
  }

  let {
    lang, dict, glyphMeta, glyphDetail = null, atlasEntry = null, regionalReadings = [],
    loading = false, selectedRegion = null, showInlineDrawButton = true,
    externalQuickDrawOpen = false, onQuickDrawChange, onSelectRegion, onGlyphUpdated,
  }: Props = $props();

  let internalRegion = $state<string | null>(null);
  let selectedOrderKey = $state<string | null>(null);
  let selectedStrokeCount = $state<number | null>(null);
  let styleOrderCache = $state<Record<number, StrokeCountOrderPayload>>({});
  let styleOrderLoading = $state(false);
  let styleOrderError = $state(false);
  let styleOrderRetryNonce = $state(0);
  let styleOrderController: AbortController | null = null;
  let styleOrderSeq = 0;
  let activeRightTab = $state<'order' | 'writings'>('order');
  let selectedDrawing = $state<GlyphDrawingItem | null>(null);
  let writingsReloadNonce = $state(0);
  let liveWritingsFloor = $state(0);
  let heroFrameEl = $state<HTMLDivElement | null>(null);
  let mounted = $state(false);
  let playing = $state(true);
  let playStep = $state(1);
  let internalQuickDraw = $state(false);
  let QuickDrawComp = $state<typeof import('./QuickDrawGlyphModal.svelte').default | null>(null);

  const glyphId = $derived(glyphMeta.id);
  const quickDrawOpen = $derived(externalQuickDrawOpen || internalQuickDraw);
  const activeRegion = $derived(onSelectRegion ? (selectedRegion ?? null) : internalRegion);
  const activeRegionEntry = $derived(getRegionalEntry(glyphDetail?.regionalShowdown, activeRegion));
  const crowdStrokes = $derived(
    activeRegionEntry?.meanStrokes?.length
      ? activeRegionEntry.meanStrokes
      : glyphDetail?.meanStrokes?.length
        ? glyphDetail.meanStrokes
        : atlasEntry?.s || []
  );
  const strokeCount = $derived(crowdStrokes.length);
  const isViewingAltStyle = $derived(
    !activeRegionEntry && selectedStrokeCount != null && selectedStrokeCount > 0 && selectedStrokeCount !== strokeCount
  );
  const activeStyleEntry = $derived(
    isViewingAltStyle
      ? glyphDetail?.strokeCountBreakdown?.find((b) => b.strokeCount === selectedStrokeCount) ?? null
      : null
  );
  const activeStyleDetail = $derived<StrokeCountOrderPayload | null>(
    isViewingAltStyle && selectedStrokeCount != null ? (styleOrderCache[selectedStrokeCount] ?? null) : null
  );

  const overflowOrderCount = $derived(
    computeOverflowOrderCount({
      activeRegionEntry,
      isViewingAltStyle,
      activeStyleDetail,
      selectedStrokeCount,
      glyphDetail,
      strokeCount,
    })
  );

  const sortedVariants = $derived(
    buildSortedVariants({
      activeRegionEntry,
      isViewingAltStyle,
      activeStyleDetail,
      selectedStrokeCount,
      glyphDetail,
      strokeCount,
      overflowOrderCount,
      isDark: appState.isDark,
    })
  );

  const activeOrderArray = $derived(
    resolveActiveOrderArray({
      selectedOrderKey,
      activeRegionEntry,
      glyphDetail,
      atlasEntry,
      crowdStrokes,
      strokeCount,
    })
  );

  const timeline = $derived(
    activeRegionEntry
      ? activeRegionEntry.orderTimeline || []
      : isViewingAltStyle
        ? activeStyleDetail?.orderTimeline || []
        : glyphDetail?.orderTimeline || []
  );
  const totalDrawings = $derived(activeRegionEntry?.drawingCount || glyphDetail?.drawingCount || atlasEntry?.n || 0);
  const writingsBadgeCount = $derived(Math.max(totalDrawings, liveWritingsFloor));
  const activeStrokeCountTotal = $derived(
    isViewingAltStyle ? (activeStyleDetail?.totalDrawings || activeStyleEntry?.count || 0) : 0
  );
  const activeInlierCount = $derived(
    activeRegionEntry
      ? (activeRegionEntry.inlierCount ?? null)
      : isViewingAltStyle
        ? (activeStyleDetail ? activeStyleDetail.inlierCount : null)
        : null
  );
  const variantsLoading = $derived(isViewingAltStyle ? styleOrderLoading : loading);
  const variantsError = $derived(isViewingAltStyle ? styleOrderError : false);
  const activeStyleStrokes = $derived(
    isViewingAltStyle
      ? activeStyleDetail?.meanStrokes?.length
        ? activeStyleDetail.meanStrokes
        : activeStyleEntry?.meanStrokes?.length
          ? activeStyleEntry.meanStrokes
          : null
      : null
  );
  const activeStyleOrder = $derived(resolveStyleOrderArray(activeStyleDetail, activeStyleEntry));
  const isViewingSingle = $derived(Boolean(selectedDrawing && selectedDrawing.strokes.length > 0));
  const heroStrokes = $derived(
    isViewingSingle && selectedDrawing
      ? selectedDrawing.strokes
      : activeStyleStrokes ?? crowdStrokes
  );
  const heroStrokeCount = $derived(heroStrokes.length);
  const heroOrderArray = $derived(
    resolveHeroOrderArray({
      isViewingSingle,
      heroStrokes,
      heroStrokeCount,
      selectedOrderKey,
      activeStyleStrokes,
      activeStyleOrder,
      activeOrderArray,
    })
  );
  const shownVisibleCount = $derived(
    mounted ? Math.min(playStep, Math.max(1, heroStrokeCount)) : heroStrokeCount
  );
  const shownActiveStep = $derived(mounted && shownVisibleCount > 0 ? shownVisibleCount - 1 : -1);

  async function loadStrokeCountOrder(targetGlyphId: string, targetStrokes: number): Promise<void> {
    const seq = ++styleOrderSeq;
    styleOrderController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    styleOrderController = controller;
    styleOrderLoading = true;
    styleOrderError = false;
    try {
      const payload = await fetchStrokeCountOrder(targetGlyphId, glyphMeta.char, targetStrokes, controller?.signal);
      if (seq !== styleOrderSeq) return;
      styleOrderCache = { ...styleOrderCache, [targetStrokes]: payload };
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError' || seq !== styleOrderSeq) return;
      styleOrderError = true;
    } finally {
      if (seq === styleOrderSeq) {
        if (styleOrderController === controller) styleOrderController = null;
        styleOrderLoading = false;
      }
    }
  }

  onMount(() => { mounted = true; playStep = 1; playing = true; });

  $effect(() => {
    if (externalQuickDrawOpen && !QuickDrawComp) {
      import('./QuickDrawGlyphModal.svelte').then((m) => (QuickDrawComp = m.default));
    }
  });

  $effect(() => {
    void glyphId;
    activeRightTab = 'order';
  });

  $effect(() => {
    void glyphId; void activeRegion;
    selectedOrderKey = null;
    selectedDrawing = null;
    selectedStrokeCount = null;
    liveWritingsFloor = 0;
    if (mounted) { playStep = 1; playing = true; }
  });

  $effect(() => {
    void glyphId;
    void activeRegion;
    void writingsReloadNonce;
    styleOrderSeq += 1;
    styleOrderController?.abort();
    styleOrderController = null;
    styleOrderCache = {};
    styleOrderLoading = false;
    styleOrderError = false;
  });

  $effect(() => {
    const id = glyphId;
    const target = selectedStrokeCount;
    const isRegion = Boolean(activeRegionEntry);
    const domCount = strokeCount;
    void writingsReloadNonce;
    void styleOrderRetryNonce;
    if (typeof window === 'undefined') return;
    if (!id || isRegion || target == null || target <= 0 || target === domCount) {
      styleOrderSeq += 1;
      styleOrderController?.abort();
      styleOrderController = null;
      styleOrderLoading = false;
      styleOrderError = false;
      return;
    }
    const cached = untrack(() => styleOrderCache[target]);
    if (cached) {
      styleOrderLoading = false;
      styleOrderError = false;
      return;
    }
    void loadStrokeCountOrder(id, target);
    return () => {
      styleOrderSeq += 1;
      styleOrderController?.abort();
      styleOrderController = null;
    };
  });

  $effect(() => {
    if (!mounted || !playing || heroStrokeCount === 0 || quickDrawOpen) return;
    const timer = setInterval(() => { playStep = playStep >= heroStrokeCount ? 1 : playStep + 1; }, 620);
    return () => clearInterval(timer);
  });

  function setQuickDraw(open: boolean): void {
    internalQuickDraw = open;
    onQuickDrawChange?.(open);
  }

  function handleRegionSelect(r: string | null): void {
    const clean = r && r !== 'all' ? r : null;
    trackEvent('showdown_region_click', { dim: clean || 'all', lang });
    if (onSelectRegion) onSelectRegion(clean); else internalRegion = clean;
  }

  function handleSelectDrawing(drawing: GlyphDrawingItem): void {
    const next = selectedDrawing?.id === drawing.id ? null : drawing;
    selectedDrawing = next;
    selectedStrokeCount = null;
    if (mounted) {
      playStep = 1;
      playing = true;
    }
    if (next && heroFrameEl && typeof heroFrameEl.getBoundingClientRect === 'function') {
      const rect = heroFrameEl.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        heroFrameEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }
  }

  function handleNewDrawings(addedCount: number): void {
    if (!Number.isFinite(addedCount) || addedCount <= 0) return;
    liveWritingsFloor = Math.max(liveWritingsFloor, totalDrawings) + Math.floor(addedCount);
  }

  function handleSelectStrokeCount(nextStrokeCount: number | null): void {
    const normalized = nextStrokeCount != null && nextStrokeCount !== strokeCount ? nextStrokeCount : null;
    if (normalized === selectedStrokeCount && !selectedDrawing && !selectedOrderKey) return;
    selectedDrawing = null;
    selectedOrderKey = null;
    selectedStrokeCount = normalized;
    if (mounted) {
      playStep = 1;
      playing = true;
    }
  }

  function handleRetryStyleOrder(): void {
    if (!isViewingAltStyle || selectedStrokeCount == null) return;
    styleOrderRetryNonce += 1;
  }

  function resetToCrowdAverage(): void {
    selectedDrawing = null;
    selectedStrokeCount = null;
    if (mounted) {
      playStep = 1;
      playing = true;
    }
  }

  async function openQuickDraw(): Promise<void> {
    if (!QuickDrawComp) QuickDrawComp = (await import('./QuickDrawGlyphModal.svelte')).default;
    trackEvent('quick_draw_opened', { dim: appState.selectedOriginId || 'other', lang });
    setQuickDraw(true);
  }

  async function handleQuickSubmit(params: SubmitDrawingParams): Promise<SubmitDrawingResult> {
    const res = await submitDrawingApi(params);
    if (res.ok) {
      trackEvent('quick_draw_submitted', { dim: params.region || 'other', lang });
      selectedDrawing = null;
      selectedStrokeCount = null;
      writingsReloadNonce += 1;
      if (res.stats) appState.mergeStats(res.stats);
      if (res.atlasEntry) appState.notifyDrawingSaved(params.glyphId, res.atlasEntry);
      if (res.glyph) {
        const merged: GlyphDetail =
          glyphDetail?.glyphId === res.glyph.glyphId && glyphDetail.regionalShowdown && !res.glyph.regionalShowdown
            ? { ...res.glyph, regionalShowdown: glyphDetail.regionalShowdown }
            : res.glyph;
        onGlyphUpdated?.(merged, res.atlasEntry, true);
      }
    }
    return res;
  }
</script>

<CharDetailReadingsBar {lang} {dict} {glyphMeta} {regionalReadings} />

<div class="studio-grid">
  <div style="display:flex;flex-direction:column;gap:12px;">
    <RegionalShowdownBar {dict} regionalShowdown={glyphDetail?.regionalShowdown} selectedRegion={activeRegion} onSelectRegion={handleRegionSelect} />

    <div class="inspect-hero-frame" id="stroke-order-hero" bind:this={heroFrameEl}>
      {#if loading && heroStrokeCount === 0}
        <div class="inspect-hero-empty">{t(dict, 'loading')}</div>
      {:else if heroStrokeCount > 0}
        {#key selectedDrawing?.id ?? (isViewingAltStyle ? `style-${selectedStrokeCount}` : 'crowd')}
          <GlyphSvg
            strokes={heroStrokes}
            order={heroOrderArray}
            glyphId={glyphMeta.id}
            strokeWidth={STROKE_WIDTH.STANDARD}
            colorByOrder
            darkMode={appState.isDark}
            showNumbers
            showGrid="tian"
            visibleCount={shownVisibleCount}
            activeStep={shownActiveStep}
            class="canvas-ink-svg"
          />
        {/key}
      {:else}
        <GlyphSvg strokes={[]} showGrid="tian" ghostChar={glyphMeta.char} class="canvas-ink-svg" />
      {/if}
    </div>

    <CharDetailHeroControls
      {dict}
      {heroStrokeCount}
      {shownVisibleCount}
      {playing}
      {isViewingSingle}
      selectedDrawingRegion={selectedDrawing?.region ?? null}
      {isViewingAltStyle}
      {activeStrokeCountTotal}
      {totalDrawings}
      {showInlineDrawButton}
      onTogglePlay={() => { if (!playing && playStep >= heroStrokeCount) playStep = 1; playing = !playing; }}
      onResetToAverage={resetToCrowdAverage}
      onOpenQuickDraw={openQuickDraw}
      onScrub={(step) => { playing = false; playStep = step; }}
    />
  </div>

  <div style="display:flex;flex-direction:column;gap:14px;">
    <div class="lab-panel char-right-panel">
      <div class="char-panel-tabs" role="tablist" aria-label={t(dict, 'strokeOrderTitle')}>
        <button
          type="button"
          role="tab"
          id="char-tab-order"
          class="char-panel-tab {activeRightTab === 'order' ? 'active' : ''}"
          aria-selected={activeRightTab === 'order'}
          aria-controls="char-panel-order"
          onclick={() => (activeRightTab = 'order')}
        >
          <span>{t(dict, 'tabStrokeOrder')}</span>
        </button>
        <button
          type="button"
          role="tab"
          id="char-tab-writings"
          class="char-panel-tab {activeRightTab === 'writings' ? 'active' : ''}"
          aria-selected={activeRightTab === 'writings'}
          aria-controls="char-panel-writings"
          onclick={() => (activeRightTab = 'writings')}
        >
          <span>{t(dict, 'tabWritings')}</span>
          <span class="char-panel-tab-count">{formatCount(writingsBadgeCount)}</span>
        </button>
      </div>

      {#if activeRightTab === 'order'}
        <div id="char-panel-order" role="tabpanel" aria-labelledby="char-tab-order">
          <StrokeOrderVariants
            {lang}
            {dict}
            char={glyphMeta.char}
            loading={variantsLoading}
            error={variantsError}
            {strokeCount}
            {totalDrawings}
            inlierCount={activeInlierCount}
            overflowCount={overflowOrderCount}
            {sortedVariants}
            {selectedOrderKey}
            {timeline}
            strokeCountBreakdown={activeRegionEntry ? undefined : glyphDetail?.strokeCountBreakdown}
            {selectedStrokeCount}
            activeStrokeCount={isViewingAltStyle ? selectedStrokeCount : null}
            activeStrokeCountTotal={isViewingAltStyle ? activeStrokeCountTotal : null}
            embedded
            onSelectOrder={(key) => { selectedDrawing = null; selectedOrderKey = key; playStep = 1; playing = true; }}
            onSelectStrokeCount={handleSelectStrokeCount}
            onRetry={isViewingAltStyle ? handleRetryStyleOrder : undefined}
          />
        </div>
      {:else}
        <div id="char-panel-writings" role="tabpanel" aria-labelledby="char-tab-writings">
          <GlyphWritingsGallery
            {dict}
            glyphId={glyphMeta.id}
            region={activeRegion}
            reloadNonce={writingsReloadNonce}
            selectedDrawingId={selectedDrawing?.id ?? null}
            onSelectDrawing={handleSelectDrawing}
            onNewDrawings={handleNewDrawings}
          />
        </div>
      {/if}
    </div>
  </div>
</div>

{#if quickDrawOpen && QuickDrawComp}
  <QuickDrawComp
    {lang} {dict} {glyphMeta} expectedStrokeCount={strokeCount > 0 ? strokeCount : glyphMeta.expectedStrokeCount ?? null}
    initialRegion={appState.selectedOriginId} submitLabelKey="addToTypeface" surface="quick_draw"
    onSelectRegion={(rid) => (appState.selectedOriginId = rid)}
    onSubmitDrawing={handleQuickSubmit}
    onClose={(res) => {
      setQuickDraw(false);
      if (res?.ok) { selectedOrderKey = null; selectedDrawing = null; selectedStrokeCount = null; playStep = 1; playing = true; }
    }}
  />
{/if}

<style>
  .char-right-panel {
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .char-panel-tabs {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
    padding: 3px;
    background: var(--paper);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
  }

  .char-panel-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    min-width: 0;
    padding: 6px 10px;
    border: 1px solid transparent;
    border-radius: 5px;
    background: transparent;
    color: var(--ink-muted);
    font-size: 13px;
    font-weight: 500;
    line-height: 1.25;
    white-space: nowrap;
    transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
  }

  .char-panel-tab:hover {
    color: var(--ink);
  }

  .char-panel-tab.active {
    background: var(--surface);
    border-color: var(--hairline-strong);
    color: var(--ink);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(22, 22, 20, 0.05);
  }

  .char-panel-tab-count {
    font-family: var(--font-mono);
    font-size: 11.5px;
    font-weight: 500;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  .char-panel-tab.active .char-panel-tab-count {
    color: var(--ink-soft);
  }
</style>
