<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    FLAG_POPULATION_ORDER,
    ORDER_PALETTE,
    ORDER_PALETTE_DARK,
    REGION_FLAG_MAP,
    SCRIPT_LABELS,
    parseOrderKey,
    sortFlagsByPopulation,
  } from '$lib/constants';
  import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
  import { getRegionalEntry } from '$lib/domain/regionalShowdown';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { ensureExtFontLoaded } from '$lib/domain/tofuGuard';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import { submitDrawingApi } from '$lib/utils/drawApi';
  import {
    hepburnToHiragana,
    resolveSpeechTarget,
    romanizedKoreanToHangul,
    speakRegionalReading,
    stopPronunciationSpeech,
  } from '$lib/utils/pronunciationAudio';
  import { isLikelyRawEnglish, pinyinToZhuyin } from '$lib/utils/zhuyin';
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
    AtlasEntry,
    GlyphDetail,
    GlyphDrawingItem,
    GlyphMeta,
    LangCode,
    OrderVariantEntry,
    RegionalReading,
    Stroke,
    SubmitDrawingParams,
    SubmitDrawingResult,
    TimelinePoint,
  } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import GlyphWritingsGallery from './GlyphWritingsGallery.svelte';
  import RegionalShowdownBar from './RegionalShowdownBar.svelte';
  import StrokeOrderVariants, { type VariantRow } from './StrokeOrderVariants.svelte';
  import Icon from './Icon.svelte';

  interface StrokeCountOrderPayload {
    ok: true;
    glyphId: string;
    char: string;
    strokeCount: number;
    totalDrawings: number;
    inlierCount: number;
    meanStrokes: Stroke[];
    consensusOrder: number[];
    dominantShare: number;
    orderVariants: Record<string, OrderVariantEntry>;
    orderTimeline: TimelinePoint[];
  }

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
  let ucdMeta = $state<UcdGlyphMeta | null>(null);
  let sealAncestor = $state<SmallSealAncestor | null>(null);
  let speakingIdx = $state<number | null>(null);

  const glyphId = $derived(glyphMeta.id);
  const glyphChar = $derived(glyphMeta.char);
  const glyphScriptType = $derived(glyphMeta.scriptType);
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

  const overflowOrderCount = $derived.by((): number => {
    if (activeRegionEntry) return 0;
    if (isViewingAltStyle) {
      const ov = activeStyleDetail?.orderVariants?.[OVERFLOW_ORDER_KEY] as { count?: number; strokeCount?: number } | undefined;
      if (!ov || !ov.count) return 0;
      const targetSc = activeStyleDetail?.strokeCount || selectedStrokeCount || 0;
      if (targetSc && ov.strokeCount && ov.strokeCount !== targetSc) return 0;
      return Number(ov.count) || 0;
    }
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
      const palette = appState.isDark ? ORDER_PALETTE_DARK : ORDER_PALETTE;
      return ordered.map((o, idx) => ({
        key: o.orderKey,
        count: o.count,
        share: Math.round((o.count / denom) * 100),
        regions: { [activeRegionEntry.region]: o.count },
        color: palette[idx % palette.length],
      }));
    }
    if (isViewingAltStyle) {
      if (!activeStyleDetail) return [];
      const targetSc = activeStyleDetail.strokeCount || selectedStrokeCount || 0;
      const entries = Object.entries(activeStyleDetail.orderVariants || {})
        .filter(([key]) => key !== OVERFLOW_ORDER_KEY && (!targetSc || parseOrderKey(key).length === targetSc))
        .map(([key, v]) => ({ key, count: v.count || 0, weight: v.weight || 0, regions: v.regions || {} }))
        .filter((e) => e.count > 0)
        .sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
      const total =
        Math.max(
          activeStyleDetail.inlierCount || 0,
          entries.reduce((s, e) => s + e.count, 0) + overflowOrderCount
        ) || 1;
      const palette = appState.isDark ? ORDER_PALETTE_DARK : ORDER_PALETTE;
      return entries.map((e, idx) => ({
        key: e.key,
        count: e.count,
        share: Math.round((e.count / total) * 100),
        regions: e.regions,
        color: palette[idx % palette.length],
      }));
    }
    const entries = Object.entries(glyphDetail?.orderVariants || {})
      .filter(([key]) => key !== OVERFLOW_ORDER_KEY && (!strokeCount || parseOrderKey(key).length === strokeCount))
      .map(([key, v]) => ({ key, count: v.count || 0, weight: v.weight || 0, regions: v.regions || {} }))
      .filter((e) => e.count > 0)
      .sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
    const total = entries.reduce((s, e) => s + e.count, 0) + overflowOrderCount || 1;
    const palette = appState.isDark ? ORDER_PALETTE_DARK : ORDER_PALETTE;
    return entries.map((e, idx) => ({
      key: e.key,
      count: e.count,
      share: Math.round((e.count / total) * 100),
      regions: e.regions,
      color: palette[idx % palette.length],
    }));
  });

  const activeOrderArray = $derived.by(() => {
    if (selectedOrderKey) {
      const parsed = parseOrderKey(selectedOrderKey);
      if (parsed.length === strokeCount) return parsed;
    }
    if (activeRegionEntry?.consensusOrder?.length === strokeCount) return activeRegionEntry.consensusOrder;
    if (glyphDetail?.consensusOrder?.length === strokeCount) return glyphDetail.consensusOrder;
    if (atlasEntry?.o?.length === strokeCount) return atlasEntry.o;
    return crowdStrokes.map((_, i) => i);
  });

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
  const activeStyleOrder = $derived.by(() => {
    if (activeStyleDetail?.meanStrokes?.length) {
      const len = activeStyleDetail.meanStrokes.length;
      if (activeStyleDetail.consensusOrder?.length === len) return activeStyleDetail.consensusOrder;
      return activeStyleDetail.meanStrokes.map((_, i) => i);
    }
    if (!activeStyleEntry?.meanStrokes?.length) return null;
    const len = activeStyleEntry.meanStrokes.length;
    if (activeStyleEntry.consensusOrder?.length === len) return activeStyleEntry.consensusOrder;
    return activeStyleEntry.meanStrokes.map((_, i) => i);
  });
  const isViewingSingle = $derived(Boolean(selectedDrawing && selectedDrawing.strokes.length > 0));
  const heroStrokes = $derived(
    isViewingSingle && selectedDrawing
      ? selectedDrawing.strokes
      : activeStyleStrokes ?? crowdStrokes
  );
  const heroStrokeCount = $derived(heroStrokes.length);
  const heroOrderArray = $derived.by(() => {
    if (isViewingSingle) return heroStrokes.map((_, i) => i);
    if (selectedOrderKey) {
      const parsed = parseOrderKey(selectedOrderKey);
      if (parsed.length === heroStrokeCount) return parsed;
    }
    if (activeStyleStrokes) {
      return activeStyleOrder ?? activeStyleStrokes.map((_, i) => i);
    }
    return activeOrderArray;
  });
  const shownVisibleCount = $derived(
    mounted ? Math.min(playStep, Math.max(1, heroStrokeCount)) : heroStrokeCount
  );
  const shownActiveStep = $derived(mounted && shownVisibleCount > 0 ? shownVisibleCount - 1 : -1);

  async function loadStrokeCountOrder(glyphId: string, targetStrokes: number): Promise<void> {
    const seq = ++styleOrderSeq;
    styleOrderController?.abort();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    styleOrderController = controller;
    styleOrderLoading = true;
    styleOrderError = false;
    try {
      const res = await fetch(
        `/api/glyphs/${encodeURIComponent(glyphId)}/stroke-order?strokes=${targetStrokes}`,
        { signal: controller?.signal, cache: 'no-cache' }
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as Partial<StrokeCountOrderPayload>;
      if (seq !== styleOrderSeq) return;
      if (!data?.ok || !Array.isArray(data.meanStrokes)) {
        throw new Error('Invalid stroke-order payload');
      }
      const payload: StrokeCountOrderPayload = {
        ok: true,
        glyphId: data.glyphId ?? glyphId,
        char: data.char ?? glyphMeta.char,
        strokeCount: Number(data.strokeCount) || targetStrokes,
        totalDrawings: Number(data.totalDrawings) || 0,
        inlierCount: Number(data.inlierCount) || 0,
        meanStrokes: data.meanStrokes,
        consensusOrder: Array.isArray(data.consensusOrder) ? data.consensusOrder : [],
        dominantShare: Number(data.dominantShare) || 0,
        orderVariants: data.orderVariants && typeof data.orderVariants === 'object' ? data.orderVariants : {},
        orderTimeline: Array.isArray(data.orderTimeline) ? data.orderTimeline : [],
      };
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
    void glyphId;
    speakingIdx = null;
    stopPronunciationSpeech();
    return () => {
      speakingIdx = null;
      stopPronunciationSpeech();
    };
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
    const id = glyphId;
    const ch = glyphChar;
    const scriptType = glyphScriptType;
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

  interface DisplayReading extends RegionalReading {
    speechItem: RegionalReading;
  }

  function convertSlashTokens(raw: string, fn: (tok: string) => string | null): string | null {
    const parts = raw.split('/').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    const converted = parts.map(fn);
    return converted.every((c): c is string => Boolean(c)) ? converted.join(' / ') : null;
  }

  function flagPopulationRank(flags: string): number {
    const idx = FLAG_POPULATION_ORDER.findIndex((f) => flags.includes(f));
    return idx === -1 ? 99 : idx;
  }

  function localizeSingleFlagReading(normFlags: string, reading: string, scriptType: string): string | null {
    if (lang === 'ja' && normFlags === '🇯🇵' && scriptType !== 'hiragana' && scriptType !== 'katakana') {
      return convertSlashTokens(reading, hepburnToHiragana);
    }
    if (lang === 'ko' && normFlags === '🇰🇷' && scriptType !== 'hangul_syllable' && scriptType !== 'hangul_jamo') {
      return convertSlashTokens(reading, romanizedKoreanToHangul);
    }
    return null;
  }

  const displayReadings = $derived.by((): DisplayReading[] => {
    const out: DisplayReading[] = [];
    for (const item of regionalReadings) {
      const normFlags = sortFlagsByPopulation(item.flags);
      if (lang === 'zh-TW' && glyphMeta.scriptType !== 'bopomofo' && normFlags.includes('🇹🇼')) {
        const zh = pinyinToZhuyin(item.reading);
        if (zh) {
          const otherFlags = sortFlagsByPopulation(normFlags.replace(/🇹🇼/g, ''));
          if (otherFlags) out.push({ flags: otherFlags, reading: item.reading, speechItem: { flags: otherFlags, reading: item.reading } });
          out.push({ flags: '🇹🇼', reading: zh, speechItem: { flags: '🇹🇼', reading: item.reading } });
          continue;
        }
      }
      const localized = localizeSingleFlagReading(normFlags, item.reading, glyphMeta.scriptType);
      const speechItem = localized ? item : { flags: normFlags, reading: item.reading };
      out.push({ flags: normFlags, reading: localized ?? item.reading, speechItem });
    }
    return out
      .map((entry, idx) => ({ entry, idx, rank: flagPopulationRank(entry.flags) }))
      .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx))
      .map((item) => item.entry);
  });

  const visibleUcdReading = $derived.by(() => {
    const raw = cleanVisibleUcdText(ucdMeta?.reading);
    if (!raw || lang !== 'zh-TW' || glyphMeta.scriptType === 'bopomofo') return raw;
    const isTw = Boolean(glyphMeta.groups?.includes('tw') || glyphMeta.groups?.includes('tw_hk') || glyphMeta.flags?.includes('🇹🇼'));
    return (isTw && pinyinToZhuyin(raw)) || raw;
  });

  const visibleUcdScript = $derived.by(() => {
    const raw = ucdMeta?.script?.trim() || '';
    return raw && lang !== 'en' && isLikelyRawEnglish(raw) ? (SCRIPT_LABELS[glyphMeta.scriptType]?.[lang] || raw) : raw;
  });

  const visibleUcdMeaning = $derived.by(() => {
    const raw = cleanVisibleUcdText(ucdMeta?.meaning);
    return raw && lang !== 'en' && isLikelyRawEnglish(raw) ? '' : raw;
  });

  function readingAudioLabel(item: DisplayReading): string {
    const { lang: speechLang } = resolveSpeechTarget(item.speechItem, glyphMeta.char, lang);
    return `Play ${glyphMeta.char} (${item.reading}, ${speechLang})`;
  }

  function handleSpeakReading(item: DisplayReading, idx: number): void {
    let ended = false;
    speakingIdx = idx;
    const started = speakRegionalReading(item.speechItem, glyphMeta.char, lang, {
      onStart: () => { if (!ended) speakingIdx = idx; },
      onEnd: () => {
        ended = true;
        if (speakingIdx === idx) speakingIdx = null;
      },
    });
    if (!started && speakingIdx === idx) speakingIdx = null;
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

{#if displayReadings.length > 0}
  <div class="regional-readings-bar" id="modal-regional-readings" aria-label="Pronunciation by region">
    {#each displayReadings as item, idx (`${item.flags}-${idx}`)}
      <button
        type="button"
        class="regional-reading-chip regional-reading-btn {speakingIdx === idx ? 'is-speaking' : ''}"
        onclick={() => handleSpeakReading(item, idx)}
        aria-label={readingAudioLabel(item)}
        title={readingAudioLabel(item)}
      >
        <span class="regional-reading-flags">{item.flags}</span>
        <span class="regional-reading-text">{item.reading}</span>
        <Icon name="volume-2" size={12} class="regional-reading-audio-icon" />
      </button>
    {/each}
  </div>
{/if}

{#if visibleUcdScript || visibleUcdReading || visibleUcdMeaning || ucdMeta?.sourceRef || ucdMeta?.modernHanzi || sealAncestor}
  <div class="char-ucd-meta-strip" id="char-ucd-meta-strip">
    {#if visibleUcdScript}
      <span class="char-ucd-chip">{visibleUcdScript}</span>
    {/if}
    {#if visibleUcdReading}
      <span class="char-ucd-chip char-ucd-mono">{visibleUcdReading}</span>
    {/if}
    {#if visibleUcdMeaning}
      <span class="char-ucd-chip">{visibleUcdMeaning}</span>
    {/if}
    {#if ucdMeta?.sourceRef}
      <span class="char-ucd-chip char-ucd-muted">{cleanVisibleUcdText(ucdMeta.sourceRef)}</span>
    {/if}
    {#if ucdMeta?.modernHanzi}
      {const modernChar = $derived(ucdMeta.modernHanzi)}
      <a
        href={`/char/${encodeURIComponent(modernChar)}`}
        class="seal-ancestor-link"
        id="modern-hanzi-cognate-link"
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal(modernChar);
        }}
      >
        <span>{t(dict, 'modernHanziCognate')}:</span>
        <span class="seal-ancestor-glyph">{modernChar}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
    {#if sealAncestor}
      {const sealChar = $derived(sealAncestor.sealChar)}
      <a
        href={`/char/${encodeURIComponent(sealChar)}`}
        class="seal-ancestor-link"
        id="seal-ancestor-link"
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal(sealChar);
        }}
      >
        <span>{t(dict, 'smallSealAncestor')}:</span>
        <span class="seal-ancestor-glyph">{sealChar}</span>
        <span aria-hidden="true">→</span>
      </a>
    {/if}
  </div>
{/if}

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

    {#if heroStrokeCount > 0 || showInlineDrawButton}
      <div style="display:flex;flex-direction:column;gap:8px;">
        <div class="char-detail-controls">
          <div class="char-detail-actions">
            {#if heroStrokeCount > 0}
              <button
                type="button"
                class="btn-ghost"
                id="hero-play-toggle"
                style="padding:6px 11px;font-size:12.5px;"
                onclick={() => { if (!playing && playStep >= heroStrokeCount) playStep = 1; playing = !playing; }}
              >
                <Icon name={playing ? 'pause' : 'play'} size={13} />
                <span>{playing ? t(dict, 'pause') : t(dict, 'play')}</span>
              </button>
            {/if}
            {#if isViewingSingle}
              <button
                type="button"
                class="btn-ghost"
                id="hero-reset-average"
                style="padding:6px 11px;font-size:12.5px;"
                onclick={resetToCrowdAverage}
              >
                <Icon name="rotate-ccw" size={13} />
                <span>{t(dict, 'backToAverage')}</span>
              </button>
            {/if}
            {#if showInlineDrawButton}
              <button type="button" class="btn-primary" id="char-direct-draw-btn" style="padding:6px 12px;font-size:12.5px;" onclick={openQuickDraw}>
                <Icon name="pen-tool" size={13} />
                <span>{t(dict, 'draw')}</span>
              </button>
            {/if}
          </div>

          {#if heroStrokeCount > 0}
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;font-family:var(--font-mono);color:var(--ink-muted);">
              <span>{t(dict, 'strokeProgress', { cur: Math.min(shownVisibleCount, heroStrokeCount), total: heroStrokeCount })}</span>
              {#if isViewingSingle && selectedDrawing}
                <span>{REGION_FLAG_MAP[selectedDrawing.region] || '🌐'} {t(dict, 'viewingSingleWriting')}</span>
              {:else if isViewingAltStyle && activeStrokeCountTotal > 0}
                <span>{formatCount(activeStrokeCountTotal)} {activeStrokeCountTotal === 1 ? t(dict, 'drawingSingular') : t(dict, 'drawings')}</span>
              {:else}
                <span>{formatCount(totalDrawings)} {totalDrawings === 1 ? t(dict, 'drawingSingular') : t(dict, 'drawings')}</span>
              {/if}
            </div>
          {/if}
        </div>

        {#if heroStrokeCount > 0}
          <input
            type="range" min={1} max={heroStrokeCount} value={Math.min(shownVisibleCount || 1, heroStrokeCount)}
            aria-label={t(dict, 'strokeOrderTitle')}
            oninput={(e) => { playing = false; playStep = Number(e.currentTarget.value); }}
            style="width:100%;accent-color:var(--seal);"
          />
        {/if}
      </div>
    {/if}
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
  .regional-reading-btn {
    appearance: none;
    cursor: pointer;
    line-height: 1.35;
    transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
  }

  .regional-reading-btn:hover {
    background: var(--surface);
    border-color: var(--hairline-strong);
  }

  .regional-reading-btn:hover .regional-reading-text {
    color: var(--ink);
  }

  .regional-reading-btn:active {
    transform: scale(0.97);
  }

  .regional-reading-btn:focus-visible {
    outline: 2px solid var(--seal);
    outline-offset: 2px;
  }

  .regional-reading-btn :global(.regional-reading-audio-icon) {
    color: var(--ink-muted);
    opacity: 0.55;
    flex-shrink: 0;
    margin-left: 1px;
    transition: opacity 0.14s ease, color 0.14s ease;
  }

  .regional-reading-btn:hover :global(.regional-reading-audio-icon) {
    opacity: 1;
    color: var(--ink);
  }

  .regional-reading-btn.is-speaking {
    background: var(--seal-soft);
    border-color: var(--seal);
    color: var(--seal);
    animation: readingSpeakPulse 1.15s ease-in-out infinite;
  }

  .regional-reading-btn.is-speaking .regional-reading-text,
  .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
    color: var(--seal);
    opacity: 1;
  }

  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking {
    background: rgba(196, 75, 62, 0.22);
    color: #f5978b;
  }

  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking .regional-reading-text,
  :global(:root[data-theme='dark']) .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
    color: #f5978b;
  }

  @media (prefers-color-scheme: dark) {
    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking {
      background: rgba(196, 75, 62, 0.22);
      color: #f5978b;
    }

    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking .regional-reading-text,
    :global(:root:not([data-theme='light'])) .regional-reading-btn.is-speaking :global(.regional-reading-audio-icon) {
      color: #f5978b;
    }
  }

  @keyframes readingSpeakPulse {
    0%, 100% { box-shadow: 0 0 0 0 var(--seal-soft); }
    50% { box-shadow: 0 0 0 3px var(--seal-soft); }
  }

  @media (prefers-reduced-motion: reduce) {
    .regional-reading-btn.is-speaking { animation: none; }
  }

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
