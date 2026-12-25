<script lang="ts">
  import { onMount } from 'svelte';
  import { ORDER_PALETTE, parseOrderKey } from '$lib/constants';
  import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
  import { getRegionalEntry } from '$lib/domain/regionalShowdown';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { ensureExtFontLoaded } from '$lib/domain/tofuGuard';
  import { t, type Dict } from '$lib/i18n';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import { trackEvent } from '$lib/utils/telemetry';
  import {
    cleanVisibleUcdText,
    fetchSmallSealAncestor,
    fetchUcdGlyphMeta,
    type SmallSealAncestor,
    type UcdGlyphMeta,
  } from '$lib/utils/ucdMeta';
  import { getAppState } from '$lib/state/appState.svelte';
  import type {
    AtlasEntry, GlyphDetail, GlyphMeta, LangCode, RegionalReading, SubmitDrawingParams, SubmitDrawingResult,
  } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import RegionalShowdownBar from './RegionalShowdownBar.svelte';
  import StrokeOrderVariants, { type VariantRow } from './StrokeOrderVariants.svelte';
  import Icon from './Icon.svelte';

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
  let mounted = $state(false);
  let playing = $state(true);
  let playStep = $state(1);
  let internalQuickDraw = $state(false);
  let QuickDrawComp = $state<typeof import('./QuickDrawGlyphModal.svelte').default | null>(null);
  let ucdMeta = $state<UcdGlyphMeta | null>(null);
  let sealAncestor = $state<SmallSealAncestor | null>(null);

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

  const overflowOrderCount = $derived.by((): number => {
    if (activeRegionEntry) return 0;
    const ov = glyphDetail?.orderVariants?.[OVERFLOW_ORDER_KEY] as { count?: number; strokeCount?: number } | undefined;
    if (!ov || !ov.count) return 0;
    if (strokeCount && ov.strokeCount && ov.strokeCount !== strokeCount) return 0;
    return Number(ov.count) || 0;
  });

  const sortedVariants = $derived.by((): VariantRow[] => {
    if (activeRegionEntry?.topOrders?.length) {
      const ordered = [...activeRegionEntry.topOrders].sort((a, b) => b.count - a.count);
      const denom =
        Math.max(
          activeRegionEntry.inlierCount ?? 0,
          ordered.reduce((s, o) => s + o.count, 0)
        ) || 1;
      return ordered.map((o, idx) => ({
        key: o.orderKey,
        count: o.count,
        share: Math.round((o.count / denom) * 100),
        regions: { [activeRegionEntry.region]: o.count },
        color: ORDER_PALETTE[idx % ORDER_PALETTE.length],
      }));
    }
    const entries = Object.entries(glyphDetail?.orderVariants || {})
      .filter(([key]) => key !== OVERFLOW_ORDER_KEY && (!strokeCount || parseOrderKey(key).length === strokeCount))
      .map(([key, v]) => ({ key, count: v.count || 0, weight: v.weight || 0, regions: v.regions || {} }))
      .filter((e) => e.count > 0)
      .sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
    const total = entries.reduce((s, e) => s + e.count, 0) + overflowOrderCount || 1;
    return entries.map((e, idx) => ({
      key: e.key,
      count: e.count,
      share: Math.round((e.count / total) * 100),
      regions: e.regions,
      color: ORDER_PALETTE[idx % ORDER_PALETTE.length],
    }));
  });

  const activeOrderArray = $derived.by(() => {
    if (selectedOrderKey) return parseOrderKey(selectedOrderKey);
    if (activeRegionEntry?.consensusOrder?.length === strokeCount) return activeRegionEntry.consensusOrder;
    if (glyphDetail?.consensusOrder?.length === strokeCount) return glyphDetail.consensusOrder;
    if (atlasEntry?.o?.length === strokeCount) return atlasEntry.o;
    return crowdStrokes.map((_, i) => i);
  });

  const timeline = $derived(activeRegionEntry ? activeRegionEntry.orderTimeline || [] : glyphDetail?.orderTimeline || []);
  const totalDrawings = $derived(activeRegionEntry?.drawingCount || glyphDetail?.drawingCount || atlasEntry?.n || 0);
  const shownVisibleCount = $derived(mounted ? playStep : strokeCount);
  const shownActiveStep = $derived(mounted && playStep > 0 ? playStep - 1 : -1);

  onMount(() => { mounted = true; playStep = 1; playing = true; });

  $effect(() => {
    if (externalQuickDrawOpen && !QuickDrawComp) {
      import('./QuickDrawGlyphModal.svelte').then((m) => (QuickDrawComp = m.default));
    }
  });

  $effect(() => {
    void glyphMeta.id; void activeRegion;
    selectedOrderKey = null;
    if (mounted) { playStep = 1; playing = true; }
  });

  $effect(() => {
    const id = glyphMeta.id;
    const ch = glyphMeta.char;
    const scriptType = glyphMeta.scriptType;
    ucdMeta = null;
    sealAncestor = null;
    if (typeof window === 'undefined') return;
    let cancelled = false;
    void fetchUcdGlyphMeta(id, ch).then((meta) => {
      if (!cancelled && meta) ucdMeta = meta;
    });
    void fetchSmallSealAncestor(id, scriptType).then((anc) => {
      if (!cancelled && anc) {
        sealAncestor = anc;
        void ensureExtFontLoaded(anc.sealChar);
      }
    });
    return () => { cancelled = true; };
  });

  $effect(() => {
    if (!mounted || !playing || strokeCount === 0 || quickDrawOpen) return;
    const timer = setInterval(() => { playStep = playStep >= strokeCount ? 1 : playStep + 1; }, 620);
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

  async function openQuickDraw(): Promise<void> {
    if (!QuickDrawComp) QuickDrawComp = (await import('./QuickDrawGlyphModal.svelte')).default;
    trackEvent('quick_draw_opened', { dim: appState.selectedOriginId || 'other', lang });
    setQuickDraw(true);
  }

  async function handleQuickSubmit(params: SubmitDrawingParams): Promise<SubmitDrawingResult> {
    const res = await submitDrawingApi(params);
    if (res.ok) {
      trackEvent('quick_draw_submitted', { dim: params.region || 'other', lang });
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

{#if regionalReadings.length > 0}
  <div class="regional-readings-bar" id="modal-regional-readings" aria-label="Pronunciation by region">
    {#each regionalReadings as item, idx (`${item.flags}-${idx}`)}
      <span class="regional-reading-chip">
        <span class="regional-reading-flags">{item.flags}</span>
        <span class="regional-reading-text">{item.reading}</span>
      </span>
    {/each}
  </div>
{/if}

{#if ucdMeta || sealAncestor}
  <div class="char-ucd-meta-strip" id="char-ucd-meta-strip">
    {#if ucdMeta?.script}
      <span class="char-ucd-chip">{ucdMeta.script}</span>
    {/if}
    {#if ucdMeta?.reading}
      <span class="char-ucd-chip char-ucd-mono">{cleanVisibleUcdText(ucdMeta.reading)}</span>
    {/if}
    {#if ucdMeta?.meaning}
      <span class="char-ucd-chip">{cleanVisibleUcdText(ucdMeta.meaning)}</span>
    {/if}
    {#if ucdMeta?.sourceRef}
      <span class="char-ucd-chip char-ucd-muted">{cleanVisibleUcdText(ucdMeta.sourceRef)}</span>
    {/if}
    {#if ucdMeta?.modernHanzi}
      <a
        href={`/char/${encodeURIComponent(ucdMeta.modernHanzi)}`}
        class="seal-ancestor-link"
        id="modern-hanzi-cognate-link"
      >
        <span>{t(dict, 'modernHanziCognate')}:</span>
        <span class="seal-ancestor-glyph">{ucdMeta.modernHanzi}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
    {#if sealAncestor}
      <a
        href={`/char/${encodeURIComponent(sealAncestor.sealChar)}`}
        class="seal-ancestor-link"
        id="seal-ancestor-link"
      >
        <span>{t(dict, 'smallSealAncestor')}:</span>
        <span class="seal-ancestor-glyph">{sealAncestor.sealChar}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
  </div>
{/if}

<div class="studio-grid">
  <div style="display:flex;flex-direction:column;gap:12px;">
    <RegionalShowdownBar {dict} regionalShowdown={glyphDetail?.regionalShowdown} selectedRegion={activeRegion} onSelectRegion={handleRegionSelect} />

    <div class="inspect-hero-frame" id="stroke-order-hero">
      {#if loading && strokeCount === 0}
        <div class="inspect-hero-empty">{t(dict, 'loading')}</div>
      {:else if strokeCount > 0}
        <GlyphSvg strokes={crowdStrokes} order={activeOrderArray} strokeWidth={STROKE_WIDTH.STANDARD} colorByOrder showNumbers showGrid="tian" visibleCount={shownVisibleCount} activeStep={shownActiveStep} class="canvas-ink-svg" />
      {:else}
        <GlyphSvg strokes={[]} showGrid="tian" ghostChar={glyphMeta.char} class="canvas-ink-svg" />
      {/if}
    </div>

    {#if strokeCount > 0 || showInlineDrawButton}
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="char-detail-controls">
          <div class="char-detail-actions">
            {#if strokeCount > 0}
              <button type="button" class="btn-ghost" id="hero-play-toggle" style="padding:6px 11px;font-size:12.5px;" onclick={() => { if (!playing && playStep >= strokeCount) playStep = 1; playing = !playing; }}>
                <Icon name={playing ? 'pause' : 'play'} size={13} />
                <span>{playing ? t(dict, 'pause') : t(dict, 'play')}</span>
              </button>
            {/if}
            {#if showInlineDrawButton}
              <button type="button" class="btn-primary" id="char-direct-draw-btn" style="padding:6px 12px;font-size:12.5px;" onclick={openQuickDraw}>
                <Icon name="pen-tool" size={13} />
                <span>{t(dict, 'draw')}</span>
              </button>
            {/if}
          </div>

          {#if strokeCount > 0}
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;font-family:var(--font-mono);color:var(--ink-muted);">
              <span>{t(dict, 'strokeProgress', { cur: Math.min(shownVisibleCount, strokeCount), total: strokeCount })}</span>
              <span>{totalDrawings.toLocaleString()} {totalDrawings === 1 ? t(dict, 'drawingSingular') : t(dict, 'drawings')}</span>
            </div>
          {/if}
        </div>

        {#if strokeCount > 0}
          <input
            type="range" min={1} max={strokeCount} value={Math.min(shownVisibleCount || 1, strokeCount)}
            aria-label={t(dict, 'strokeOrderTitle')}
            oninput={(e) => { playing = false; playStep = Number(e.currentTarget.value); }}
            style="width:100%;accent-color:var(--seal);"
          />
        {/if}
      </div>
    {/if}
  </div>

  <div style="display:flex;flex-direction:column;gap:14px;">
    <StrokeOrderVariants
      {lang} {dict} char={glyphMeta.char} {loading} {strokeCount} {totalDrawings}
      inlierCount={activeRegionEntry?.inlierCount ?? null}
      overflowCount={overflowOrderCount}
      {sortedVariants} {selectedOrderKey} {timeline}
      onSelectOrder={(key) => { selectedOrderKey = key; playStep = 1; playing = true; }}
    />
  </div>
</div>

{#if quickDrawOpen && QuickDrawComp}
  <QuickDrawComp
    {lang} {dict} {glyphMeta} expectedStrokeCount={strokeCount > 0 ? strokeCount : glyphMeta.expectedStrokeCount ?? null}
    initialRegion={appState.selectedOriginId} submitLabelKey="addToTypeface"
    onSelectRegion={(rid) => (appState.selectedOriginId = rid)}
    onSubmitDrawing={handleQuickSubmit}
    onClose={(res) => {
      setQuickDraw(false);
      if (res?.ok) { selectedOrderKey = null; playStep = 1; playing = true; }
    }}
  />
{/if}
