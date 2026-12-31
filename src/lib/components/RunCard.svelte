<script module lang="ts">
  export { formatRelativeTime } from '$lib/utils/timeAgo';
</script>

<script lang="ts">
  import { ORIGIN_BY_ID, REGION_FLAG_MAP } from '$lib/constants';
  import { orderStepColor, STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import { buildThumbnailSvg } from '$lib/utils/phraseInk';
  import { formatRelativeTime } from '$lib/utils/timeAgo';
  import { formatCount } from '$lib/utils/formatNumber';
  import { getAppState, isInspectableChar } from '$lib/state/appState.svelte';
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
  const appState = getAppState();

  const regionKey = $derived(ORIGIN_BY_ID[run.region] ? run.region : 'other');
  const hasReplayable = $derived(
    run.items.some((it) => it.strokes && it.strokes.length > 0) ||
    Boolean(run.phrases?.some((p) => p.strokes.length > 0))
  );
  const charLabel = $derived(
    run.charCount === 1 ? t(dict, 'charWrittenSingular') : t(dict, 'charsWritten', { n: formatCount(run.charCount) })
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
      {#if !run.sessionId}
        <span
          class="run-quick-draw-badge"
          style="font-size:11px;line-height:1;padding:3px 7px;border-radius:999px;border:1px solid var(--border);color:var(--ink-muted);white-space:nowrap;"
        >{t(dict, 'quickDrawGroupLabel')}</span>
      {/if}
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
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal(item.char, item.glyphId, { meta: meta ?? null });
        }}
      >
        <div class="run-glyph-box">
          {#if hasStrokes && item.strokes}
            <GlyphSvg strokes={item.strokes} glyphId={item.glyphId} strokeWidth={STROKE_WIDTH.SMALL} autoFit colorByOrder darkMode={appState.isDark} />
          {:else}
            <span style="font-family:var(--font-cjk);font-size:26px;color:var(--ink);">{item.char}</span>
          {/if}
        </div>
        <span class="run-glyph-char">{item.char}</span>
      </a>
    {/each}
  </div>

  {#if run.phrases && run.phrases.length > 0}
    <div class="run-phrases-strip">
      {#each run.phrases as p, pIdx (`${run.id}-p-${p.id || pIdx}`)}
        {const thumb = $derived(buildThumbnailSvg(p.strokes, p.dir === 'v' ? 110 : 320, p.dir === 'v' ? 96 : 74))}
        <div class="run-phrase-tile" title={p.phrase}>
          <div class="run-phrase-head">
            <div class="run-phrase-title">
              <span class="run-phrase-text">
                {#each Array.from(p.phrase) as ch, cIdx (`${p.id || pIdx}-${cIdx}`)}
                  {#if isInspectableChar(ch)}
                    <button
                      type="button"
                      class="run-phrase-char-btn"
                      onclick={() => appState.openCharModal(ch)}
                    >{ch}</button>
                  {:else}
                    <span>{ch}</span>
                  {/if}
                {/each}
              </span>
            </div>
          </div>
          <svg class="run-phrase-svg is-{p.dir}" viewBox={thumb.viewBox} role="img" aria-label={p.phrase}>
            {#each thumb.paths as d, sIdx (sIdx)}
              <path
                {d}
                fill="none"
                stroke={orderStepColor(sIdx, thumb.paths.length, appState.isDark)}
                stroke-width={thumb.strokeWidth}
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            {/each}
          </svg>
        </div>
      {/each}
    </div>
  {/if}
</article>

<style>
  .run-phrase-char-btn {
    appearance: none;
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    font: inherit;
    color: inherit;
    cursor: pointer;
    border-radius: 3px;
    transition: color 0.12s ease, background 0.12s ease;
  }
  .run-phrase-char-btn:hover {
    color: var(--seal);
    background: var(--seal-soft);
  }
</style>
