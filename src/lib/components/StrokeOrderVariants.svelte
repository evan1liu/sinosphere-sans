<script lang="ts">
  import { ORDER_PALETTE, REGION_FLAG_MAP } from '$lib/constants';
  import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
  import { t, type Dict } from '$lib/i18n';
  import type { LangCode, TimelinePoint } from '$lib/types';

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
    strokeCount: number;
    totalDrawings: number;
    inlierCount?: number | null;
    overflowCount?: number;
    sortedVariants: VariantRow[];
    selectedOrderKey: string | null;
    timeline: TimelinePoint[];
    onSelectOrder: (key: string) => void;
  }

  let {
    lang,
    dict,
    char,
    loading,
    strokeCount,
    totalDrawings,
    inlierCount = null,
    overflowCount = 0,
    sortedVariants,
    selectedOrderKey,
    timeline,
    onSelectOrder,
  }: Props = $props();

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
  const unalignedCount = $derived(
    variantTotal > 0 && totalDrawings > variantTotal ? totalDrawings - variantTotal : 0
  );
  const scopeLabel = $derived.by(() => {
    void lang;
    const totalFmt = totalDrawings.toLocaleString();
    const matchedFmt = variantTotal.toLocaleString();
    const drawingLabel = totalDrawings === 1 ? t(dict, 'drawingSingular') : t(dict, 'drawings');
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
    Object.fromEntries(clickableVariants.map((v, idx) => [v.key, ORDER_PALETTE[idx % ORDER_PALETTE.length]]))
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
      {v.share}% ({v.count.toLocaleString()})
    </span>
  </div>
  <div class="progress-track">
    <div class="progress-fill" style="width:{Math.max(4, v.share)}%;background:{v.color};"></div>
  </div>
{/snippet}

<div class="lab-panel" style="padding:16px;">
  <div style="margin-bottom:12px;">
    <div style="font-size:14px;font-weight:600;">{t(dict, 'strokeOrderTitle')}</div>
    <div style="font-size:12px;color:var(--ink-muted);font-family:var(--font-mono);">
      {scopeLabel}
    </div>
  </div>

  {#if loading && strokeCount === 0}
    <div style="padding:20px 12px;text-align:center;color:var(--ink-muted);font-size:13px;">
      {t(dict, 'loading')}
    </div>
  {:else if strokeCount === 0}
    <div style="padding:20px 14px;text-align:center;background:var(--paper);border-radius:var(--radius-sm);border:1px solid var(--hairline);color:var(--ink-muted);font-size:13px;">
      {t(dict, 'noCrowdStrokesYet', { char })}
    </div>
  {:else}
    {#if loading && sortedVariants.length === 0}
      <div style="padding:14px 8px;text-align:center;color:var(--ink-muted);font-size:12.5px;">
        {t(dict, 'loading')}
      </div>
    {/if}

    {#if topFive.length > 0}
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
                {otherSummary.share}% ({otherSummary.count.toLocaleString()})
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
            <span>{t(dict, 'unalignedDrawingsLabel')}</span>
            <span style="font-family:var(--font-mono);font-variant-numeric:tabular-nums;flex-shrink:0;">
              {unalignedCount.toLocaleString()}
            </span>
          </div>
        {/if}
      </div>
    {/if}

    {#if showTimelineChart}
      <div style="border-top:1px solid var(--hairline);padding-top:12px;">
        <div style="font-size:11.5px;color:var(--ink-muted);margin-bottom:6px;">
          {t(dict, 'consensusOverTime', { n: timeline[timeline.length - 1].drawingCount })}
        </div>
        <svg viewBox="0 0 320 76" style="width:100%;height:76px;display:block;" aria-label={t(dict, 'strokeOrderTitle')}>
          <line x1="8" y1="68" x2="312" y2="68" stroke="#e4dfd4" stroke-width="1" />
          <line x1="8" y1="38" x2="312" y2="38" stroke="#efece4" stroke-dasharray="3 3" stroke-width="1" />
          {#each timeline as pt, idx (idx)}
            {#if idx > 0}
              {const prev = $derived(timeline[idx - 1])}
              {const x1 = $derived(8 + ((idx - 1) / (timeline.length - 1)) * 304)}
              {const y1 = $derived(68 - ((prev.dominantShare || 0) / 100) * 58)}
              {const x2 = $derived(8 + (idx / (timeline.length - 1)) * 304)}
              {const y2 = $derived(68 - ((pt.dominantShare || 0) / 100) * 58)}
              {const col = $derived(orderColorMap[pt.dominantOrder] || '#b8372c')}
              <line {x1} {y1} {x2} {y2} stroke={col} stroke-width="2.5" stroke-linecap="round" />
            {/if}
          {/each}
          {#each timeline as pt, idx (`dot-${idx}`)}
            {const x = $derived(8 + (idx / (timeline.length - 1)) * 304)}
            {const y = $derived(68 - ((pt.dominantShare || 0) / 100) * 58)}
            {const col = $derived(orderColorMap[pt.dominantOrder] || '#b8372c')}
            <circle cx={x} cy={y} r="3.2" fill={col} />
          {/each}
        </svg>
      </div>
    {/if}
  {/if}
</div>
