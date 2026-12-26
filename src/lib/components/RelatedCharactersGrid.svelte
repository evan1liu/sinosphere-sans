<script lang="ts">
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t, type Dict } from '$lib/i18n';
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

  function handleCardClick(e: MouseEvent, rel: GlyphMeta): void {
    if (!onSelect) return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onSelect(rel);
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
              <span class="cell-ghost-char" style={compact ? 'font-size:38px;' : 'font-size:44px;'}>{rel.char}</span>
            {/if}
          </div>
          <span class="cell-count-bottom">{entry?.n ? entry.n.toLocaleString() : rel.char}</span>
        </a>
      {/each}
    </div>
  </section>
{/if}
