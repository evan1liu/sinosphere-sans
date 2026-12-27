<script lang="ts">
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import type { LetterSealTheme } from '$lib/domain/letterThemes';
  import type { LetterTimeline, LetterToken } from '$lib/utils/letterShare';
  import { formatCount } from '$lib/utils/formatNumber';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t, type Dict } from '$lib/i18n';
  import type { GlyphMeta } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';

  interface Props {
    dict: Dict;
    paper: string;
    dir: 'h' | 'v';
    paperStyle: string;
    dateLabel: string;
    to: string;
    from: string;
    sealTheme: LetterSealTheme;
    inkStyle: { colorByOrder: boolean; strokeColor: string; activeColor: string; darkMode: boolean };
    timeline: LetterTimeline;
    playing: boolean;
    globalTick: number;
    /** Exclusive step bound of the running draw-out; tokens starting at/after it stay fully drawn. */
    animEnd?: number;
    replayNonce: number;
    activeDurSec: number;
    onDrawMissing: (meta: GlyphMeta) => void;
    /** Replaces the crowd "written by" footer line (e.g. personal handwriting font mode). */
    attributionOverride?: string;
    /** Render not-yet-drawn characters as plain text instead of a "tap to draw" community prompt. */
    hideMissingDraw?: boolean;
    /** Characters waiting for metadata or strokes; suppress text until drawable glyphs arrive. */
    pendingChars?: ReadonlySet<string>;
  }

  let {
    dict, paper, dir, paperStyle, dateLabel, to, from, sealTheme, inkStyle,
    timeline, playing, globalTick, animEnd = Number.POSITIVE_INFINITY, replayNonce, activeDurSec, onDrawMissing,
    attributionOverride = undefined, hideMissingDraw = false, pendingChars = undefined,
  }: Props = $props();

  const appState = getAppState();

  /** Plain left-click opens the floating character window in place (no URL change); modified clicks keep the link. */
  function handleCharClick(e: MouseEvent, tok: LetterToken): void {
    if (!tok.meta || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    appState.openCharModal(tok.meta.char, tok.meta.id, { meta: tok.meta, atlasEntry: tok.entry ?? null });
  }
</script>

<section class="letter-paper is-{paper} is-{dir}" style={paperStyle} aria-label={t(dict, 'letterTitle')}>
  <div class="letter-paper-inner">
    <div class="letter-paper-head">
      <span class="letter-paper-brand">{t(dict, 'brandNative')}</span>
      <span class="letter-paper-date">{dateLabel}</span>
    </div>
    <div class="letter-body is-{dir}">
      {#if to.trim()}
        <div class="letter-salutation is-{dir}">{t(dict, 'letterSalutation', { name: to.trim() })}</div>
      {/if}
      <div class="letter-lines is-{dir}">
        {#each timeline.lines as row, rIdx (rIdx)}
          <div class="letter-line is-{dir}">
            {#each row as tok (tok.idx)}
              {#if tok.kind === 'space'}
                <span class={paper === 'genko' ? 'letter-glyph-cell is-genko-space' : 'letter-space'} aria-hidden="true"></span>
              {:else}
                {const inDrawOut = $derived(playing && tok.startStep < animEnd)}
                {const started = $derived(!inDrawOut || globalTick > tok.startStep)}
                {const localVisible = $derived(!inDrawOut ? tok.stepCount : Math.max(0, Math.min(tok.stepCount, globalTick - tok.startStep)))}
                {const isCurrent = $derived(inDrawOut && globalTick > tok.startStep && globalTick <= tok.startStep + tok.stepCount)}
                {const activeStep = $derived(isCurrent ? localVisible - 1 : -1)}
                {const isLoadingGlyph = $derived(tok.kind === 'fallback' && Boolean(pendingChars?.has(tok.ch)))}
                {const isUndrawn = $derived(!isLoadingGlyph && !hideMissingDraw && tok.kind === 'fallback' && Boolean(tok.meta))}
                {const isLatinCell = $derived(tok.kind === 'latin' && paper !== 'genko' && dir !== 'v')}
                {const isPropGlyph = $derived(tok.kind === 'glyph' && paper !== 'genko' && dir !== 'v' && typeof tok.advance === 'number' && tok.advance < 0.99)}
                {const kernStyle = $derived(paper !== 'genko' && typeof tok.kernEm === 'number' && tok.kernEm !== 0 ? `${dir === 'v' ? 'margin-block-start' : 'margin-inline-start'}:${tok.kernEm}em;` : '')}
                {const metaCellStyle = $derived(`${isPropGlyph ? `--char-w:${tok.advance};` : ''}${kernStyle}` || undefined)}
                {const spanCellStyle = $derived(`${isLatinCell && tok.latin ? `--char-w:${tok.latin.advance};` : ''}${kernStyle}` || undefined)}
                {const cls = $derived(`letter-glyph-cell ${isLatinCell ? 'is-latin' : isPropGlyph ? 'is-prop' : tok.kind === 'emoji' && paper !== 'genko' ? 'is-emoji' : tok.kind !== 'glyph' && tok.narrow && paper !== 'genko' ? 'is-narrow' : ''} ${started ? '' : 'is-pending'} ${isUndrawn ? 'is-drawable-missing' : ''}`)}
                {#if isLoadingGlyph}
                  <span class="{cls} is-loading-glyph" style={kernStyle || undefined} aria-hidden="true"></span>
                {:else if hideMissingDraw && tok.kind === 'fallback'}
                  <span class={cls} style={kernStyle || undefined}>
                    <span class="letter-fallback {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                  </span>
                {:else if isUndrawn && tok.meta}
                  <button type="button" class="{cls} is-clickable" style={kernStyle || undefined} title={t(dict, 'drawMissingChar', { char: tok.meta.char })} onclick={() => onDrawMissing(tok.meta!)}>
                    <span class="letter-fallback is-undrawn {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                  </button>
                {:else if tok.meta}
                  <a href={`/char/${encodeURIComponent(tok.meta.char)}`} class="{cls} is-clickable" style={metaCellStyle} title={`${tok.meta.char} ${tok.meta.flags}`} onclick={(e) => handleCharClick(e, tok)}>
                    {#if tok.kind === 'glyph' && tok.entry?.s}
                      {#key replayNonce}
                        <GlyphSvg strokes={tok.projectedStrokes ?? tok.entry.s} order={tok.entry.o ?? null} viewBox={paper === 'genko' || dir === 'v' ? '85 85 830 830' : (tok.viewBox ?? '85 85 830 830')} strokeWidth={STROKE_WIDTH.COMPACT * (tok.strokeScale ?? 1)} color={inkStyle.strokeColor} activeColor={inkStyle.activeColor} colorByOrder={inkStyle.colorByOrder} darkMode={inkStyle.darkMode} showUpcomingGhost={false} visibleCount={localVisible} {activeStep} activeDurationSec={activeDurSec} />
                      {/key}
                    {:else if tok.kind === 'latin' && tok.latin}
                      <GlyphSvg strokes={tok.latin.strokes} order={tok.latin.order} viewBox={paper === 'genko' || dir === 'v' ? tok.latin.genkoViewBox : tok.latin.viewBox} strokeWidth={STROKE_WIDTH.SMALL} color={inkStyle.strokeColor} activeColor={inkStyle.activeColor} colorByOrder={inkStyle.colorByOrder} darkMode={inkStyle.darkMode} showUpcomingGhost={false} visibleCount={localVisible} {activeStep} activeDurationSec={activeDurSec} />
                    {:else}
                      <span class="letter-fallback {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                    {/if}
                  </a>
                {:else}
                  <span class={cls} style={spanCellStyle}>
                    {#if tok.kind === 'latin' && tok.latin}
                      <GlyphSvg strokes={tok.latin.strokes} order={tok.latin.order} viewBox={paper === 'genko' || dir === 'v' ? tok.latin.genkoViewBox : tok.latin.viewBox} strokeWidth={STROKE_WIDTH.SMALL} color={inkStyle.strokeColor} activeColor={inkStyle.activeColor} colorByOrder={inkStyle.colorByOrder} darkMode={inkStyle.darkMode} showUpcomingGhost={false} visibleCount={localVisible} {activeStep} activeDurationSec={activeDurSec} />
                    {:else if tok.kind === 'emoji'}
                      <span class="letter-emoji {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                    {:else}
                      <span class="letter-fallback {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                    {/if}
                  </span>
                {/if}
              {/if}
            {/each}
          </div>
        {/each}
      </div>
    </div>
    <footer class="letter-footer">
      <div class="letter-attribution">
        {attributionOverride ?? (timeline.totalHands > 0 ? t(dict, 'letterWrittenBy', { hands: formatCount(timeline.totalHands), flags: timeline.uniqueFlags }) : '\u00a0')}
      </div>
      <div class="letter-signature">
        {#if from.trim()}<span>— {from.trim()}</span>{/if}
        <span class="letter-seal-stamp is-{sealTheme.shape}" style="background:{sealTheme.bg};" aria-hidden="true">{sealTheme.char}</span>
      </div>
    </footer>
  </div>
</section>
