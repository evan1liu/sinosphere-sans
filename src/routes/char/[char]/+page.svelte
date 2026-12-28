<script lang="ts">
  import { untrack } from 'svelte';
  import { isHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { recordShallowNavigation } from '$lib/utils/navigation';
  import type { GlyphDetail } from '$lib/types';
  import BackButton from '$lib/components/BackButton.svelte';
  import CharDetailPanel from '$lib/components/CharDetailPanel.svelte';
  import CharLexiconSection from '$lib/components/CharLexiconSection.svelte';
  import RelatedCharactersGrid from '$lib/components/RelatedCharactersGrid.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  let glyphDetail = $state<GlyphDetail | null>(init.glyphDetail);
  let selectedRegion = $state<string | null>(init.selectedRegion);

  $effect(() => {
    glyphDetail = data.glyphDetail;
    selectedRegion = page.state.modalRegion !== undefined ? page.state.modalRegion : data.selectedRegion;
  });

  function handleSelectRegion(r: string | null): void {
    selectedRegion = r;
    if (typeof window !== 'undefined') {
      const u = new URL(window.location.href);
      if (r) u.searchParams.set('region', r);
      else u.searchParams.delete('region');
      const nextUrl = u.pathname + u.search;
      replaceState(nextUrl, { modalRegion: r });
      recordShallowNavigation('replace', nextUrl);
    }
  }

  async function handleGlyphUpdated(next: GlyphDetail, _atlas?: unknown, needsReload?: boolean): Promise<void> {
    glyphDetail = next;
    if (!needsReload) return;
    try {
      const res = (await fetch(`/api/glyphs/${encodeURIComponent(data.meta.id)}`, { cache: 'no-store' }).then((r) => r.json())) as {
        ok?: boolean; glyph?: GlyphDetail;
      };
      if (res?.ok && res.glyph) {
        glyphDetail =
          glyphDetail?.glyphId === res.glyph.glyphId && glyphDetail.regionalShowdown && !res.glyph.regionalShowdown
            ? { ...res.glyph, regionalShowdown: glyphDetail.regionalShowdown }
            : res.glyph;
      }
    } catch { /* non-blocking */ }
  }
</script>

<SeoHead seo={data.seo} />

<main class="page-container">
  <BackButton fallbackHref="/" />

  <header class="char-page-header">
    <div class="char-page-title-row">
      <h1 class="char-page-h1">
        <span class="char-page-h1-glyph {isHistoricalGlyph(data.meta) ? 'is-historical' : ''}">{data.meta.char}</span>
      </h1>
      <span style="font-size:18px;letter-spacing:1.5px;">{data.meta.flags}</span>
    </div>
    {#if data.scriptLabel || data.browseHub}
      <div class="char-page-meta">
        {#if data.scriptLabel}
          <span>{data.scriptLabel}</span>
        {/if}
        {#if data.browseHub}
          <a class="char-hub-link" href={`/browse/${data.browseHub.slug}`}>{data.browseHub.label}</a>
        {/if}
      </div>
    {/if}
  </header>

  <CharDetailPanel
    lang={appState.lang}
    dict={appState.dict}
    glyphMeta={data.meta}
    {glyphDetail}
    regionalReadings={data.regionalReadings}
    {selectedRegion}
    onSelectRegion={handleSelectRegion}
    onGlyphUpdated={handleGlyphUpdated}
  />

  <CharLexiconSection
    lang={appState.lang}
    dict={appState.dict}
    glyphMeta={data.meta}
    lexicon={data.lexicon}
    {selectedRegion}
  />

  <RelatedCharactersGrid
    dict={appState.dict}
    related={data.related}
    relatedAtlas={data.relatedAtlas}
  />
</main>
