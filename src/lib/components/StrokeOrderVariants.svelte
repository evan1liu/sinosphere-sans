<script lang="ts">
  import { ORDER_PALETTE, REGION_FLAG_MAP } from '$lib/constants';
  import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { LangCode, StrokeCountStyleSummary, TimelinePoint } from '$lib/types';

  export interface VariantRow {
    key: string;
    count: number;
    share: number;
    regions: Record<string, number>;
    color: string;
  }

  interface Props {
    lang: LangCode;
    dict: Dict;
    char: string;
    loading: boolean;
    error?: boolean;
    strokeCount: number;
    totalDrawings: number;
    inlierCount?: number | null;
    overflowCount?: number;
    sortedVariants: VariantRow[];
    selectedOrderKey: string | null;
    timeline: TimelinePoint[];
    strokeCountBreakdown?: StrokeCountStyleSummary[];
    selectedStrokeCount?: number | null;
    activeStrokeCount?: number | null;
    activeStrokeCountTotal?: number | null;
    embedded?: boolean;
    onSelectOrder: (key: string) => void;
    onSelectStrokeCount?: (strokeCount: number | null) => void;
    onRetry?: () => void;
  }

  let {
    lang,
    dict,
    char,
    loading,
    error = false,
    strokeCount,
    totalDrawings,
    inlierCount = null,
    overflowCount = 0,
    sortedVariants,
    selectedOrderKey,
    timeline,
    strokeCountBreakdown = undefined,
    selectedStrokeCount = null,
    activeStrokeCount = null,
    activeStrokeCountTotal = null,
    embedded = false,
    onSelectOrder,
    onSelectStrokeCount,
    onRetry,
  }: Props = $props();

  let otherExpanded = $state(false);

  const clickableVariants = $derived(
    sortedVariants
      .filter((v) => v.key !== OVERFLOW_ORDER_KEY && v.count > 0)
      .slice()
      .sort((a, b) => b.count - a.count)
  );
  const inlineOverflow = $derived(
    sortedVariants
      .filter((v) => v.key === OVERFLOW_ORDER_KEY)
      .reduce((sum, v) => sum + (Number(v.count) || 0), 0)
  );
  const rawVariantSum = $derived(
    clickableVariants.reduce((sum, v) => sum + v.count, 0) + Math.max(0, overflowCount) + inlineOverflow
  );
  const variantTotal = $derived(
    typeof inlierCount === 'number' && inlierCount >= rawVariantSum ? inlierCount : rawVariantSum
  );
  const topFive = $derived(clickableVariants.slice(0, 5));
  const otherSummary = $derived.by(() => {
    const topCount = topFive.reduce((s, v) => s + v.count, 0);
    const otherCount = Math.max(0, variantTotal - topCount);
    if (otherCount <= 0 || variantTotal <= 0) return null;
    return { count: otherCount, share: Math.max(1, Math.round((otherCount / variantTotal) * 100)) };
  });
  const normalizedBreakdown = $derived.by((): StrokeCountStyleSummary[] => {
    if (!Array.isArray(strokeCountBreakdown) || strokeCountBreakdown.length === 0) return [];
    const bySc = new Map<number, StrokeCountStyleSummary>();
    for (const item of strokeCountBreakdown) {
      const sc = Math.trunc(Number(item?.strokeCount) || 0);
      const cnt = Math.trunc(Number(item?.count) || 0);
      if (sc <= 0 || cnt <= 0) continue;
      const prev = bySc.get(sc);
      if (!prev) {
        bySc.set(sc, { ...item, strokeCount: sc, count: cnt });
      } else {
        bySc.set(sc, {
          ...prev,
          count: prev.count + cnt,
          ...(prev.meanStrokes?.length ? {} : item.meanStrokes?.length ? { meanStrokes: item.meanStrokes } : {}),
          ...(prev.consensusOrder?.length ? {} : item.consensusOrder?.length ? { consensusOrder: item.consensusOrder } : {}),
        });
      }
    }
    return Array.from(bySc.values()).sort((a, b) => b.count - a.count || b.strokeCount - a.strokeCount);
  });
  const MAX_VISIBLE_STROKE_PILLS = 2;
  const hasBreakdown = $derived(normalizedBreakdown.length > 0);
  const dominantStrokeCount = $derived(
    strokeCount > 0 ? strokeCount : (normalizedBreakdown[0]?.strokeCount ?? 0)
  );
  const visibleBreakdown = $derived.by((): StrokeCountStyleSummary[] => {
    if (normalizedBreakdown.length < 2) return [];
    const top = normalizedBreakdown.slice(0, MAX_VISIBLE_STROKE_PILLS);
    if (dominantStrokeCount > 0 && !top.some((entry) => entry.strokeCount === dominantStrokeCount)) {
      const dom = normalizedBreakdown.find((entry) => entry.strokeCount === dominantStrokeCount);
      if (dom) return [dom, top[0]];
    }
    return top;
  });
  const showBreakdownStrip = $derived(visibleBreakdown.length >= 2);
  const visibleStrokeCountSet = $derived(new Set(visibleBreakdown.map((entry) => entry.strokeCount)));
  const otherBreakdown = $derived(
    showBreakdownStrip
      ? normalizedBreakdown.filter((entry) => !visibleStrokeCountSet.has(entry.strokeCount))
      : []
  );
  const topVisibleSum = $derived(visibleBreakdown.reduce((sum, item) => sum + item.count, 0));
  const otherBreakdownSum = $derived(otherBreakdown.reduce((sum, item) => sum + item.count, 0));
  const otherStrokeCount = $derived(
    showBreakdownStrip ? Math.max(otherBreakdownSum, totalDrawings - topVisibleSum) : 0
  );
  const isOtherSelected = $derived(
    selectedStrokeCount != null && otherBreakdown.some((entry) => entry.strokeCount === selectedStrokeCount)
  );
  const otherOpen = $derived(otherBreakdown.length > 0 && (otherExpanded || isOtherSelected));
  const activePillStrokeCount = $derived(
    selectedStrokeCount != null && normalizedBreakdown.some((b) => b.strokeCount === selectedStrokeCount)
      ? selectedStrokeCount
      : dominantStrokeCount
  );
  const resolvedActiveStrokeCount = $derived(
    activeStrokeCount ?? selectedStrokeCount ?? dominantStrokeCount
  );
  const activeBreakdownCount = $derived.by((): number | null => {
    if (!hasBreakdown || resolvedActiveStrokeCount <= 0) return null;
    const entry = normalizedBreakdown.find((b) => b.strokeCount === resolvedActiveStrokeCount);
    return entry ? entry.count : null;
  });
  const resolvedActiveStrokeCountTotal = $derived(
    typeof activeStrokeCountTotal === 'number' && activeStrokeCountTotal > 0
      ? activeStrokeCountTotal
      : activeBreakdownCount
  );

  const withinStrokeCountUnaligned = $derived(
    resolvedActiveStrokeCountTotal !== null && variantTotal > 0 && resolvedActiveStrokeCountTotal > variantTotal
      ? resolvedActiveStrokeCountTotal - variantTotal
      : 0
  );
  const legacyUnalignedCount = $derived(
    !hasBreakdown && variantTotal > 0 && totalDrawings > variantTotal
      ? totalDrawings - variantTotal
      : 0
  );
  const unalignedCount = $derived(hasBreakdown ? withinStrokeCountUnaligned : legacyUnalignedCount);
  const emptyUnalignedCount = $derived(
    topFive.length === 0
      ? hasBreakdown
        ? (resolvedActiveStrokeCountTotal ?? 0)
        : totalDrawings
      : 0
  );
  const unalignedLabel = $derived(
    hasBreakdown
      ? t(dict, 'strokeCountUnalignedOnly', { n: resolvedActiveStrokeCount })
      : t(dict, 'unalignedDrawingsLabel')
  );

  $effect(() => {
    void char;
    otherExpanded = false;
  });

  function handleSelectTopStrokeCount(entry: StrokeCountStyleSummary, isDominant: boolean): void {
    otherExpanded = false;
    onSelectStrokeCount?.(isDominant ? null : entry.strokeCount);
  }

  function handleToggleOther(): void {
    if (otherBreakdown.length === 0) return;
    if (otherOpen) {
      otherExpanded = false;
      onSelectStrokeCount?.(null);
    } else {
      otherExpanded = true;
      if (!isOtherSelected) {
        onSelectStrokeCount?.(otherBreakdown[0].strokeCount);
      }
    }
  }

  function handleSelectOtherStrokeCount(sc: number): void {
    otherExpanded = true;
    onSelectStrokeCount?.(sc);
  }

  function strokeCountPillLabel(n: number): string {
    if (n === 1 && dict.strokeCountPillOne) return dict.strokeCountPillOne;
    return t(dict, 'strokeCountPill', { n });
  }

  const scopeLabel = $derived.by(() => {
    void lang;
    const totalFmt = formatCount(totalDrawings);
    const drawingLabel = totalDrawings === 1 ? t(dict, 'drawingSingular') : t(dict, 'drawings');

    if (resolvedActiveStrokeCountTotal !== null && resolvedActiveStrokeCountTotal > 0 && resolvedActiveStrokeCount > 0) {
      const sameFmt = formatCount(resolvedActiveStrokeCountTotal);
      if (variantTotal > 0 && variantTotal < resolvedActiveStrokeCountTotal) {
        const matchedFmt = formatCount(variantTotal);
        return resolvedActiveStrokeCount === 1
          ? t(dict, 'orderScopeAlignedOneStroke', { matched: matchedFmt, same: sameFmt, n: resolvedActiveStrokeCount })
          : t(dict, 'orderScopeAligned', { matched: matchedFmt, same: sameFmt, n: resolvedActiveStrokeCount });
      }
      if (totalDrawings > 0 && resolvedActiveStrokeCountTotal < totalDrawings) {
        return resolvedActiveStrokeCount === 1
          ? t(dict, 'orderScopeMatchedOneStroke', { matched: sameFmt, total: totalFmt, n: resolvedActiveStrokeCount })
          : t(dict, 'orderScopeMatched', { matched: sameFmt, total: totalFmt, n: resolvedActiveStrokeCount });
      }
      if (totalDrawings > 0) {
        return resolvedActiveStrokeCount === 1
          ? t(dict, 'orderScopeAllOneStroke', { total: totalFmt, drawingLabel, n: resolvedActiveStrokeCount })
          : t(dict, 'orderScopeAll', { total: totalFmt, drawingLabel, n: resolvedActiveStrokeCount });
      }
    }

    const matchedFmt = formatCount(variantTotal);
    if (variantTotal > 0 && variantTotal < totalDrawings && strokeCount > 0) {
      return strokeCount === 1
        ? t(dict, 'orderScopeMatchedOneStroke', { matched: matchedFmt, total: totalFmt, n: strokeCount })
        : t(dict, 'orderScopeMatched', { matched: matchedFmt, total: totalFmt, n: strokeCount });
    }
    if (strokeCount > 0 && totalDrawings > 0) {
      return strokeCount === 1
        ? t(dict, 'orderScopeAllOneStroke', { total: totalFmt, drawingLabel, n: strokeCount })
        : t(dict, 'orderScopeAll', { total: totalFmt, drawingLabel, n: strokeCount });
    }
    return `${totalFmt} ${drawingLabel}`;
  });
  const isSingleVariant = $derived(topFive.length === 1 && !otherSummary);
  const showTimelineChart = $derived(
    timeline.length >= 2 &&
      (clickableVariants.length >= 2 || Boolean(otherSummary) || timeline.some((pt) => (pt.dominantShare || 0) < 100))
  );
  const orderPrefix = $derived(t(dict, 'orderPrefix') || 'Order');

  const orderColorMap = $derived(
    Object.fromEntries(clickableVariants.map((v, idx) => [v.key, v.color || ORDER_PALETTE[idx % ORDER_PALETTE.length]]))
  );
</script>

{#snippet variantRowInner(v: VariantRow, idx: number, isSelected: boolean)}
  {const regEntries = $derived(Object.entries(v.regions || {})
    .filter(([, c]) => c > 0)
    .sort((a, b) => b[1] - a[1]))}
  <div class="variant-row-top">
    <div class="variant-row-left">
      <span class="variant-swatch-dot" style="background:{v.color};" aria-hidden="true"></span>
      <span style="font-size:12px;font-weight:600;color:var(--ink);white-space:nowrap;">
        {`${orderPrefix} ${idx + 1}`}
      </span>
      {#each regEntries as [rKey, cnt] (rKey)}
        <span class="variant-flag-chip" style="background:{isSelected ? 'var(--paper)' : 'var(--surface)'};">
          {REGION_FLAG_MAP[rKey] || '🌐'} {cnt}
        </span>
      {/each}
    </div>
    <span style="font-family:var(--font-mono);font-weight:600;color:{v.color};flex-shrink:0;font-variant-numeric:tabular-nums;">
      {v.share}% ({formatCount(v.count)})
    </span>
  </div>
  <div class="progress-track">
    <div class="progress-fill" style="width:{Math.max(4, v.share)}%;background:{v.color};"></div>
  </div>
{/snippet}

{#snippet panelContent()}
  {#if !embedded}
    <div style="margin-bottom:12px;">
      <div style="font-size:14px;font-weight:600;">{t(dict, 'strokeOrderTitle')}</div>
      <div style="font-size:12px;color:var(--ink-muted);font-family:var(--font-mono);">
        {scopeLabel}
      </div>
    </div>
  {/if}

  {#if loading && strokeCount === 0}
    <div style="padding:20px 12px;text-align:center;color:var(--ink-muted);font-size:13px;">
      {t(dict, 'loading')}
    </div>
  {:else if strokeCount === 0}
    <div style="padding:20px 14px;text-align:center;background:var(--paper);border-radius:var(--radius-sm);border:1px solid var(--hairline);color:var(--ink-muted);font-size:13px;">
      {t(dict, 'noCrowdStrokesYet', { char })}
    </div>
  {:else}
    {#if showBreakdownStrip}
      <div
        class="sc-pill-strip {otherOpen ? 'has-tray-open' : ''}"
        id="stroke-count-breakdown"
        role="group"
        aria-label={dict.tabStrokeOrder || t(dict, 'strokeOrderTitle')}
      >
        {#each visibleBreakdown as entry (entry.strokeCount)}
          {const isDominant = $derived(entry.strokeCount === dominantStrokeCount)}
          {const isActive = $derived(activePillStrokeCount === entry.strokeCount)}
          <button
            type="button"
            class="sc-pill {isActive ? (isDominant ? 'is-active is-dominant' : 'is-active') : ''}"
            aria-pressed={isActive}
            onclick={() => handleSelectTopStrokeCount(entry, isDominant)}
          >
            <span>{strokeCountPillLabel(entry.strokeCount)}</span>
            <span class="sc-pill-count">{formatCount(entry.count)}</span>
          </button>
        {/each}
        {#if otherBreakdown.length > 0}
          <button
            type="button"
            id="stroke-count-other-toggle"
            class="sc-pill sc-pill-other {isOtherSelected ? 'is-active' : ''} {otherOpen ? 'is-open' : ''}"
            aria-expanded={otherOpen}
            aria-controls={otherOpen ? 'stroke-count-other-tray' : undefined}
            onclick={handleToggleOther}
          >
            <span>{t(dict, 'strokeCountOther')}</span>
            <span class="sc-pill-count">{formatCount(otherStrokeCount)}</span>
            <svg
              class="sc-other-chevron {otherOpen ? 'is-open' : ''}"
              viewBox="0 0 12 12"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M3 4.5 6 7.5 9 4.5" />
            </svg>
          </button>
        {:else if otherStrokeCount > 0}
          <span class="sc-pill sc-pill-static sc-pill-other">
            <span>{t(dict, 'strokeCountOther')}</span>
            <span class="sc-pill-count">{formatCount(otherStrokeCount)}</span>
          </span>
        {/if}
      </div>

      {#if otherOpen}
        <div
          class="sc-other-tray"
          id="stroke-count-other-tray"
          role="group"
          aria-label={t(dict, 'strokeCountOther')}
        >
          {#each otherBreakdown as entry (entry.strokeCount)}
            {const isActive = $derived(activePillStrokeCount === entry.strokeCount)}
            <button
              type="button"
              class="sc-pill sc-pill-tray {isActive ? 'is-active' : ''}"
              aria-pressed={isActive}
              onclick={() => handleSelectOtherStrokeCount(entry.strokeCount)}
            >
              <span>{strokeCountPillLabel(entry.strokeCount)}</span>
              <span class="sc-pill-count">{formatCount(entry.count)}</span>
            </button>
          {/each}
        </div>
      {/if}
    {/if}

    {#if error && topFive.length === 0}
      <div class="orders-fallback-box" role="alert">
        {#if onRetry}
          <button type="button" class="btn-ghost orders-retry-btn" onclick={onRetry}>
            {t(dict, 'retry')}
          </button>
        {:else}
          <span>{unalignedLabel}</span>
        {/if}
      </div>
    {:else if loading && topFive.length === 0}
      <div class="orders-loading-state" role="status" aria-live="polite">
        {t(dict, 'loading')}
      </div>
    {:else if topFive.length > 0}
      <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:{showTimelineChart ? '14px' : '0'};">
        {#each topFive as v, idx (v.key)}
          {const isSelected = $derived(selectedOrderKey === v.key || (!selectedOrderKey && idx === 0))}
          {#if isSingleVariant}
            <div class="variant-row active variant-row-static">
              {@render variantRowInner(v, idx, true)}
            </div>
          {:else}
            <button
              type="button"
              class="variant-row {isSelected ? 'active' : ''}"
              aria-pressed={isSelected}
              onclick={() => onSelectOrder(v.key)}
            >
              {@render variantRowInner(v, idx, isSelected)}
            </button>
          {/if}
        {/each}

        {#if otherSummary}
          <div class="variant-row is-other">
            <div class="variant-row-top">
              <div class="variant-row-left">
                <span class="variant-swatch-dot" style="background:var(--ink-ghost);" aria-hidden="true"></span>
                <span style="color:var(--ink-muted);">{t(dict, 'otherOrders')}</span>
              </div>
              <span style="font-family:var(--font-mono);font-weight:500;color:var(--ink-muted);flex-shrink:0;font-variant-numeric:tabular-nums;">
                {otherSummary.share}% ({formatCount(otherSummary.count)})
              </span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" style="width:{Math.max(4, otherSummary.share)}%;background:var(--ink-ghost);"></div>
            </div>
          </div>
        {/if}

        {#if unalignedCount > 0}
          <div
            class="variant-reconciliation-row"
            style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px 2px;font-size:11.5px;color:var(--ink-muted);"
          >
            <span>{unalignedLabel}</span>
            <span style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;flex-shrink:0;">
              {formatCount(unalignedCount)}
            </span>
          </div>
        {/if}
      </div>
    {:else if emptyUnalignedCount > 0}
      <div class="orders-fallback-box orders-empty-unaligned" role="status">
        <span>{unalignedLabel}</span>
        <span class="orders-fallback-count">{formatCount(emptyUnalignedCount)}</span>
      </div>
    {/if}

    {#if showTimelineChart}
      <div style="border-top:1px solid var(--hairline);padding-top:12px;">
        <div style="font-size:11.5px;color:var(--ink-muted);margin-bottom:6px;">
          {t(dict, 'consensusOverTime', { n: timeline[timeline.length - 1].drawingCount })}
        </div>
        <svg viewBox="0 0 320 76" style="width:100%;height:76px;display:block;" aria-label={embedded ? (dict.tabStrokeOrder || t(dict, 'strokeOrderTitle')) : t(dict, 'strokeOrderTitle')}>
          <line x1="8" y1="68" x2="312" y2="68" stroke="var(--hairline, #e4dfd4)" stroke-width="1" />
          <line x1="8" y1="38" x2="312" y2="38" stroke="var(--paper-deep, #efece4)" stroke-dasharray="3 3" stroke-width="1" />
          {#each timeline as pt, idx (idx)}
            {#if idx > 0}
              {const prev = $derived(timeline[idx - 1])}
              {const x1 = $derived(8 + ((idx - 1) / (timeline.length - 1)) * 304)}
              {const y1 = $derived(68 - ((prev.dominantShare || 0) / 100) * 58)}
              {const x2 = $derived(8 + (idx / (timeline.length - 1)) * 304)}
              {const y2 = $derived(68 - ((pt.dominantShare || 0) / 100) * 58)}
              {const col = $derived(orderColorMap[pt.dominantOrder] || 'var(--seal, #b8372c)')}
              <line {x1} {y1} {x2} {y2} stroke={col} stroke-width="2.5" stroke-linecap="round" />
            {/if}
          {/each}
          {#each timeline as pt, idx (`dot-${idx}`)}
            {const x = $derived(8 + (idx / (timeline.length - 1)) * 304)}
            {const y = $derived(68 - ((pt.dominantShare || 0) / 100) * 58)}
            {const col = $derived(orderColorMap[pt.dominantOrder] || 'var(--seal, #b8372c)')}
            <circle cx={x} cy={y} r="3.2" fill={col} />
          {/each}
        </svg>
      </div>
    {/if}
  {/if}
{/snippet}

{#if embedded}
  {@render panelContent()}
{:else}
  <div class="lab-panel" style="padding:16px;">
    {@render panelContent()}
  </div>
{/if}

<style>
  .sc-pill-strip {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    margin-bottom: 10px;
  }

  .sc-pill-strip.has-tray-open {
    margin-bottom: 6px;
  }

  .sc-pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    flex-shrink: 0;
    height: 26px;
    padding: 0 9px;
    border-radius: 999px;
    border: 1px solid var(--hairline-strong);
    background: var(--paper);
    color: var(--ink-soft);
    font-size: 12px;
    font-weight: 500;
    line-height: 1;
    white-space: nowrap;
    transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
  }

  button.sc-pill:hover {
    border-color: var(--btn-outline-border);
    background: var(--surface);
    color: var(--ink);
  }

  button.sc-pill.is-active {
    background: var(--seal);
    border-color: var(--seal);
    color: #ffffff;
  }

  button.sc-pill.is-active.is-dominant {
    background: var(--pill-active-bg);
    border-color: var(--pill-active-border);
    color: var(--pill-active-ink);
  }

  button.sc-pill-other.is-open:not(.is-active) {
    border-color: var(--ink-muted);
    background: var(--surface);
    color: var(--ink);
  }

  .sc-pill-static {
    cursor: default;
    background: transparent;
    border-color: var(--hairline);
    color: var(--ink-muted);
    font-weight: 400;
  }

  .sc-pill-count {
    font-family: var(--font-mono);
    font-size: 11px;
    color: var(--ink-muted);
    font-variant-numeric: tabular-nums;
  }

  button.sc-pill:hover .sc-pill-count {
    color: var(--ink-soft);
  }

  button.sc-pill.is-active .sc-pill-count {
    color: rgba(255, 255, 255, 0.85);
  }

  button.sc-pill.is-active.is-dominant .sc-pill-count {
    color: var(--pill-active-ink);
    opacity: 0.78;
  }

  .sc-other-chevron {
    flex-shrink: 0;
    margin-left: 1px;
    opacity: 0.72;
    transition: transform 0.16s ease, opacity 0.14s ease;
  }

  button.sc-pill-other:hover .sc-other-chevron,
  button.sc-pill-other.is-active .sc-other-chevron {
    opacity: 1;
  }

  .sc-other-chevron.is-open {
    transform: rotate(180deg);
  }

  .sc-other-tray {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    padding: 7px 8px;
    margin-bottom: 10px;
    background: var(--paper);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
  }

  .sc-pill-tray {
    height: 24px;
    padding: 0 8px;
    font-size: 11.5px;
    background: var(--surface);
  }

  .orders-loading-state {
    padding: 18px 10px;
    text-align: center;
    color: var(--ink-muted);
    font-size: 12.5px;
  }

  .orders-fallback-box {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 14px 12px;
    background: var(--paper);
    border: 1px solid var(--hairline);
    border-radius: var(--radius-sm);
    font-size: 12px;
    color: var(--ink-muted);
  }

  .orders-empty-unaligned {
    justify-content: space-between;
  }

  .orders-fallback-count {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }

  .orders-retry-btn {
    padding: 5px 11px;
    font-size: 12px;
  }
</style>
