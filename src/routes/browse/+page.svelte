<script lang="ts">
  import type { PageData } from './$types';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { BrowseSectionId } from '$lib/server/sitemapCatalog';
  import BackButton from '$lib/components/BackButton.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const SECTIONS: ReadonlyArray<{ id: BrowseSectionId; titleKey: string }> = [
    { id: 'overview', titleKey: 'browseSectionOverview' },
    { id: 'regions', titleKey: 'browseSectionRegions' },
    { id: 'scripts', titleKey: 'browseSectionScripts' },
    { id: 'ext_cjk', titleKey: 'browseSectionExtCjk' },
    { id: 'historical', titleKey: 'browseSectionHistorical' },
  ];

  $effect(() => {
    if (typeof window === 'undefined') return;
    for (const s of data.summaries) {
      if (extFontSliceSlug(s.badge.codePointAt(0) ?? 0)) {
        void ensureExtFontLoaded(s.badge);
      }
    }
  });
</script>

<SeoHead seo={data.seo} />

<main class="page-container">
  <BackButton fallbackHref="/" />

  <header class="browse-header">
    <div class="browse-header-top">
      <h1 class="browse-h1">{t(appState.dict, 'browseTitle')}</h1>
      <div class="browse-stats-row">
        <span>
          {t(appState.dict, 'browseDrawnProgress', {
            drawn: formatCount(data.uniqueDrawn),
            total: formatCount(data.totalCatalogCount),
          })}
        </span>
      </div>
    </div>
  </header>

  <div class="browse-sections">
    {#each SECTIONS as sec (sec.id)}
      {const rows = $derived(data.summaries.filter((s) => s.section === sec.id))}
      {#if rows.length > 0}
        <section class="browse-section" aria-labelledby={`browse-sec-${sec.id}`}>
          <h2 class="browse-section-title" id={`browse-sec-${sec.id}`}>
            {t(appState.dict, sec.titleKey)}
          </h2>
          <div class="browse-list">
            {#each rows as row (row.slug)}
              {const pct = $derived(row.totalCount > 0 ? Math.min(100, Math.round((row.drawnCount / row.totalCount) * 100)) : 0)}
              <a href={`/browse/${row.slug}`} class="browse-row">
                <span
                  class="browse-row-badge {row.section === 'historical' ? 'is-historical' : ''}"
                  aria-hidden="true"
                >
                  {row.badge}
                </span>
                <div class="browse-row-main">
                  <span class="browse-row-title">{row.label}</span>
                  <div class="browse-progress-track" aria-hidden="true">
                    <div class="browse-progress-fill" style={`width:${pct}%`}></div>
                  </div>
                </div>
                <div class="browse-row-meta">
                  <span class="browse-row-drawn">{formatCount(row.drawnCount)}</span>
                  <span class="browse-row-total">/ {formatCount(row.totalCount)}</span>
                </div>
              </a>
            {/each}
          </div>
        </section>
      {/if}
    {/each}
  </div>
</main>
