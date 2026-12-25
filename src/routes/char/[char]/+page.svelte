<script lang="ts">
  import { untrack } from 'svelte';
  import { replaceState } from '$app/navigation';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { t } from '$lib/i18n';
  import type { GlyphDetail } from '$lib/types';
  import CharDetailPanel from '$lib/components/CharDetailPanel.svelte';
  import GlyphSvg from '$lib/components/GlyphSvg.svelte';
  import Icon from '$lib/components/Icon.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const init = untrack(() => data);
  let glyphDetail = $state<GlyphDetail | null>(init.glyphDetail);
  let selectedRegion = $state<string | null>(init.selectedRegion);

  $effect(() => {
    glyphDetail = data.glyphDetail;
    selectedRegion = data.selectedRegion;
  });

  function handleSelectRegion(r: string | null): void {
    selectedRegion = r;
    if (typeof window !== 'undefined') {
      const u = new URL(window.location.href);
      if (r) u.searchParams.set('region', r);
      else u.searchParams.delete('region');
      replaceState(u.pathname + u.search, {});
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

<svelte:head>
  <title>{data.seo.title}</title>
  <meta name="description" content={data.seo.description} />
  <link rel="canonical" href={data.seo.canonical} />
  <meta property="og:title" content={data.seo.title} />
  <meta property="og:description" content={data.seo.description} />
  <meta property="og:url" content={data.seo.canonical} />
  <meta property="og:type" content={data.seo.ogType} />
  <meta property="og:site_name" content="Sinosphere Sans · 漢字圈共書" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content={data.seo.title} />
  <meta name="twitter:description" content={data.seo.description} />
  {@html data.seo.jsonLdScript}
</svelte:head>

<main class="page-container">
  <a href="/" class="page-back-btn">
    <Icon name="arrow-left" size={15} />
    <span>{t(appState.dict, 'back')}</span>
  </a>

  <header class="char-page-header">
    <div class="char-page-title-row">
      <h1 class="char-page-h1">
        <span class="char-page-h1-glyph">{data.meta.char}</span>
        <span class="char-page-code">({data.meta.id})</span>
      </h1>
      <span style="font-size:18px;letter-spacing:1.5px;">{data.meta.flags}</span>
    </div>
    {#if data.scriptLabel || data.meta.meaning}
      <div class="char-page-meta">
        {#if data.scriptLabel}<span>{data.scriptLabel}</span>{/if}
        {#if data.scriptLabel && data.meta.meaning}<span>·</span>{/if}
        {#if data.meta.meaning}<span>{data.meta.meaning}</span>{/if}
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

  {#if data.related.length > 0}
    <section class="related-chars-section" aria-label={t(appState.dict, 'relatedCharacters')}>
      <h2 class="related-chars-title">{t(appState.dict, 'relatedCharacters')}</h2>
      <div class="related-chars-grid">
        {#each data.related as rel (rel.id)}
          {const entry = $derived(data.relatedAtlas[rel.id])}
          <a href={`/char/${encodeURIComponent(rel.char)}`} class="related-char-card">
            <span class="cell-flags">{rel.flags}</span>
            <div class="related-char-glyph">
              {#if entry?.s?.length}
                <GlyphSvg strokes={entry.s} order={entry.o ?? null} strokeWidth={STROKE_WIDTH.STANDARD} />
              {:else}
                <span class="cell-ghost-char" style="font-size:32px;">{rel.char}</span>
              {/if}
            </div>
            <span class="cell-count-bottom">{entry?.n ? entry.n.toLocaleString() : rel.char}</span>
          </a>
        {/each}
      </div>
    </section>
  {/if}
</main>
