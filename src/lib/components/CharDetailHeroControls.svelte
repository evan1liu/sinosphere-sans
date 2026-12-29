<script lang="ts">
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import Icon from './Icon.svelte';

  interface Props {
    dict: Dict;
    heroStrokeCount: number;
    shownVisibleCount: number;
    playing: boolean;
    isViewingSingle: boolean;
    selectedDrawingRegion?: string | null;
    isViewingAltStyle: boolean;
    activeStrokeCountTotal: number;
    totalDrawings: number;
    showInlineDrawButton: boolean;
    onTogglePlay: () => void;
    onResetToAverage: () => void;
    onOpenQuickDraw: () => void;
    onScrub: (step: number) => void;
  }

  let {
    dict,
    heroStrokeCount,
    shownVisibleCount,
    playing,
    isViewingSingle,
    selectedDrawingRegion = null,
    isViewingAltStyle,
    activeStrokeCountTotal,
    totalDrawings,
    showInlineDrawButton,
    onTogglePlay,
    onResetToAverage,
    onOpenQuickDraw,
    onScrub,
  }: Props = $props();
</script>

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
            onclick={onTogglePlay}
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
            onclick={onResetToAverage}
          >
            <Icon name="rotate-ccw" size={13} />
            <span>{t(dict, 'backToAverage')}</span>
          </button>
        {/if}
        {#if showInlineDrawButton}
          <button
            type="button"
            class="btn-primary"
            id="char-direct-draw-btn"
            style="padding:6px 12px;font-size:12.5px;"
            onclick={onOpenQuickDraw}
          >
            <Icon name="pen-tool" size={13} />
            <span>{t(dict, 'draw')}</span>
          </button>
        {/if}
      </div>

      {#if heroStrokeCount > 0}
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:12px;font-family:var(--font-mono);color:var(--ink-muted);">
          <span>{t(dict, 'strokeProgress', { cur: Math.min(shownVisibleCount, heroStrokeCount), total: heroStrokeCount })}</span>
          {#if isViewingSingle && selectedDrawingRegion != null}
            <span>{REGION_FLAG_MAP[selectedDrawingRegion] || '🌐'} {t(dict, 'viewingSingleWriting')}</span>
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
        oninput={(e) => onScrub(Number(e.currentTarget.value))}
        style="width:100%;accent-color:var(--seal);"
      />
    {/if}
  </div>
{/if}
