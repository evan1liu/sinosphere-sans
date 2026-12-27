<script lang="ts">
  import { isHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { AtlasEntry, GlyphMeta } from '$lib/types';
  import GlyphSvg from './GlyphSvg.svelte';

  interface Props {
    dict: Dict;
    related: GlyphMeta[];
    relatedAtlas: Record<string, AtlasEntry>;
    compact?: boolean;
    onSelect?: (meta: GlyphMeta) => void;
  }

  let { dict, related, relatedAtlas, compact = false, onSelect }: Props = $props();
  const appState = getAppState();

  // Plain clicks always open the floating window (the full page is only reachable via its "View page" button).
  function handleCardClick(e: MouseEvent, rel: GlyphMeta): void {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (onSelect) onSelect(rel);
    else appState.openCharModal(rel.char, rel.id, { meta: rel, atlasEntry: relatedAtlas[rel.id] ?? null });
  }
</script>

{#if related.length > 0}
  <section
    class={compact ? 'related-chars-section is-modal' : 'related-chars-section'}
    aria-label={t(dict, 'relatedCharacters')}
  >
    <h2 class="related-chars-title">{t(dict, 'relatedCharacters')}</h2>
    <div class="related-chars-grid">
      {#each related as rel (rel.id)}
        {const entry = $derived(relatedAtlas[rel.id])}
        <a
          href={`/char/${encodeURIComponent(rel.char)}`}
          class="related-char-card"
          onclick={(e) => handleCardClick(e, rel)}
        >
          <span class="cell-flags">{rel.flags}</span>
          <div class="related-char-glyph">
            {#if entry?.s?.length}
              <GlyphSvg strokes={entry.s} order={entry.o ?? null} glyphId={rel.id} strokeWidth={STROKE_WIDTH.STANDARD} autoFit />
            {:else}
              <span class="cell-ghost-char {isHistoricalGlyph(rel) ? 'is-historical' : ''}" style={compact ? 'font-size:38px;' : 'font-size:44px;'}>{rel.char}</span>
            {/if}
          </div>
          <span class="cell-count-bottom">{entry?.n ? formatCount(entry.n) : rel.char}</span>
        </a>
      {/each}
    </div>
  </section>
{/if}
