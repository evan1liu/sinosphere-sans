<script module lang="ts">
  import { t, type Dict } from '$lib/i18n';

  export function formatRelativeTime(iso: string | null | undefined, dict: Dict, nowMs: number): string {
    const ts = Date.parse(iso || '');
    if (!Number.isFinite(ts)) return '';
    const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
    if (diffSec < 10) return t(dict, 'justNow');
    if (diffSec < 60) return t(dict, 'secondsAgo', { n: diffSec });
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return t(dict, 'minutesAgo', { n: diffMin });
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return t(dict, 'hoursAgo', { n: diffHr });
    return t(dict, 'daysAgo', { n: Math.floor(diffHr / 24) });
  }
</script>

<script lang="ts">
  import { ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import type { DrawingRun, GlyphMeta } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';
  import Icon from './Icon.svelte';

  interface Props {
    run: DrawingRun;
    dict: Dict;
    nowMs: number;
    metaById?: Record<string, GlyphMeta>;
    showOwnerLink?: boolean;
    onReplayRun?: (run: DrawingRun) => void;
  }

  let { run, dict, nowMs, metaById = {}, showOwnerLink = true, onReplayRun }: Props = $props();

  const regionKey = $derived(ORIGIN_BY_ID[run.region] ? run.region : 'other');
  const hasReplayable = $derived(run.items.some((it) => it.strokes && it.strokes.length > 0));
  const charLabel = $derived(
    run.charCount === 1 ? t(dict, 'charWrittenSingular') : t(dict, 'charsWritten', { n: run.charCount })
  );
  const label = $derived(run.contributorName || t(dict, `region_${regionKey}`));
</script>

<article class="run-card">
  <div class="run-card-header">
    <div style="display:flex;align-items:center;gap:8px;flex:1 1 auto;min-width:0;max-width:100%;flex-wrap:wrap;">
      {#if showOwnerLink && run.ownerId}
        <a href={`/contributors/${encodeURIComponent(run.ownerId)}`} class="run-owner-btn">
          <span style="font-size:16px;line-height:1;flex-shrink:0;">{REGION_FLAG_MAP[run.region] || '🌐'}</span>
          <span style="font-weight:600;font-size:13.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
            {label}
          </span>
        </a>
      {:else}
        <span style="font-size:16px;line-height:1;flex-shrink:0;">{REGION_FLAG_MAP[run.region] || '🌐'}</span>
        <span style="font-weight:600;font-size:13.5px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
          {label}
        </span>
      {/if}
      <span class="run-meta-dot">·</span>
      <span style="font-family:var(--font-mono);font-size:12px;color:var(--ink-soft);">{charLabel}</span>
    </div>

    <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
      <span style="font-family:var(--font-mono);font-size:12px;color:var(--ink-muted);">
        {formatRelativeTime(run.endedAt, dict, nowMs)}
      </span>
      {#if hasReplayable && onReplayRun}
        <button
          type="button"
          class="btn-ghost"
          style="padding:4px 9px;font-size:12px;"
          onclick={() => onReplayRun(run)}
        >
          <Icon name="play" size={12} />
          <span>{t(dict, 'replayRun')}</span>
        </button>
      {/if}
    </div>
  </div>

  <div class="run-glyphs-strip">
    {#each run.items as item, idx (`${run.id}-${item.id || idx}`)}
      {const meta = $derived(metaById[item.glyphId])}
      {const hasStrokes = $derived(Array.isArray(item.strokes) && item.strokes.length > 0)}
      <a
        href={`/char/${encodeURIComponent(item.char)}`}
        class="run-glyph-tile"
        title={meta?.flags ? `${item.char} ${meta.flags}` : item.char}
      >
        <div class="run-glyph-box">
          {#if hasStrokes && item.strokes}
            <GlyphSvg strokes={item.strokes} strokeWidth={STROKE_WIDTH.SMALL} autoFit colorByOrder />
          {:else}
            <span style="font-family:var(--font-cjk);font-size:26px;color:var(--ink);">{item.char}</span>
          {/if}
        </div>
        <span class="run-glyph-char">{item.char}</span>
      </a>
    {/each}
  </div>
</article>
