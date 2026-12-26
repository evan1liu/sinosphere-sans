<script lang="ts">
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import type { LetterSealTheme } from '$lib/domain/letterThemes';
  import type { LetterTimeline } from '$lib/utils/letterShare';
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
    replayNonce: number;
    activeDurSec: number;
    onDrawMissing: (meta: GlyphMeta) => void;
  }

  let {
    dict, paper, dir, paperStyle, dateLabel, to, from, sealTheme, inkStyle,
    timeline, playing, globalTick, replayNonce, activeDurSec, onDrawMissing,
  }: Props = $props();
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
                {const started = $derived(!playing || globalTick > tok.startStep)}
                {const localVisible = $derived(!playing ? tok.stepCount : Math.max(0, Math.min(tok.stepCount, globalTick - tok.startStep)))}
                {const isCurrent = $derived(playing && globalTick > tok.startStep && globalTick <= tok.startStep + tok.stepCount)}
                {const activeStep = $derived(isCurrent ? localVisible - 1 : -1)}
                {const isUndrawn = $derived(tok.kind === 'fallback' && Boolean(tok.meta))}
                {const isLatinCell = $derived(tok.kind === 'latin' && paper !== 'genko' && dir !== 'v')}
                {const isPropGlyph = $derived(tok.kind === 'glyph' && paper !== 'genko' && dir !== 'v' && typeof tok.advance === 'number' && tok.advance < 0.99)}
                {const kernStyle = $derived(paper !== 'genko' && typeof tok.kernEm === 'number' && tok.kernEm !== 0 ? `${dir === 'v' ? 'margin-block-start' : 'margin-inline-start'}:${tok.kernEm}em;` : '')}
                {const metaCellStyle = $derived(`${isPropGlyph ? `--char-w:${tok.advance};` : ''}${kernStyle}` || undefined)}
                {const spanCellStyle = $derived(`${isLatinCell && tok.latin ? `--char-w:${tok.latin.advance};` : ''}${kernStyle}` || undefined)}
                {const cls = $derived(`letter-glyph-cell ${isLatinCell ? 'is-latin' : isPropGlyph ? 'is-prop' : tok.kind === 'emoji' && paper !== 'genko' ? 'is-emoji' : tok.kind !== 'glyph' && tok.narrow && paper !== 'genko' ? 'is-narrow' : ''} ${started ? '' : 'is-pending'} ${isUndrawn ? 'is-drawable-missing' : ''}`)}
                {#if isUndrawn && tok.meta}
                  <button type="button" class="{cls} is-clickable" style={kernStyle || undefined} title={t(dict, 'drawMissingChar', { char: tok.meta.char })} onclick={() => onDrawMissing(tok.meta!)}>
                    <span class="letter-fallback is-undrawn {isCurrent ? 'is-entering' : ''}">{tok.ch}</span>
                  </button>
                {:else if tok.meta}
                  <a href={`/char/${encodeURIComponent(tok.meta.char)}`} class="{cls} is-clickable" style={metaCellStyle} title={`${tok.meta.char} ${tok.meta.flags}`}>
                    {#if tok.kind === 'glyph' && tok.entry?.s}
                      {#key `${tok.idx}-${replayNonce}`}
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
        {timeline.totalHands > 0 ? t(dict, 'letterWrittenBy', { hands: timeline.totalHands.toLocaleString(), flags: timeline.uniqueFlags }) : '\u00a0'}
      </div>
      <div class="letter-signature">
        {#if from.trim()}<span>— {from.trim()}</span>{/if}
        <span class="letter-seal-stamp is-{sealTheme.shape}" style="background:{sealTheme.bg};" aria-hidden="true">{sealTheme.char}</span>
      </div>
    </footer>
  </div>
</section>
