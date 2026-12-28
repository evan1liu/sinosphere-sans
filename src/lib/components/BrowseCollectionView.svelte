<script lang="ts">
  import { isHistoricalGlyph } from '$lib/domain/catalogRanges';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { ensureExtFontLoaded, extFontSliceSlug } from '$lib/domain/tofuGuard';
  import { t } from '$lib/i18n';
  import { getAppState } from '$lib/state/appState.svelte';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { BrowseCollectionPageData } from '$lib/server/browsePageLoader';
  import GlyphSvg from '$lib/components/GlyphSvg.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  interface Props {
    data: BrowseCollectionPageData;
  }

  let { data }: Props = $props();
  const appState = getAppState();

  function pageHref(p: number): string {
    return p <= 1 ? `/browse/${data.slug}` : `/browse/${data.slug}/${p}`;
  }

  // Load any needed SinosphereExt WOFF2 slices (deduped per 256-codepoint slice) so undrawn Ext/Historical glyphs never render tofu.
  $effect(() => {
    if (typeof window === 'undefined') return;
    const seenSlugs = new Set<string>();
    const samples: string[] = [];
    const badgeCp = data.badge.codePointAt(0) ?? 0;
    const badgeSlug = extFontSliceSlug(badgeCp);
    if (badgeSlug) {
      seenSlugs.add(badgeSlug);
      samples.push(data.badge);
    }
    for (const item of data.items) {
      if (data.atlas[item.id]?.s?.length) continue;
      const slug = extFontSliceSlug(item.char.codePointAt(0) ?? 0);
      if (slug && !seenSlugs.has(slug)) {
        seenSlugs.add(slug);
        samples.push(item.char);
        if (samples.length >= 6) break;
      }
    }
    for (const ch of samples) void ensureExtFontLoaded(ch);
  });
</script>

<SeoHead seo={data.seo} />

<main class="page-container">
  <nav class="browse-breadcrumb" aria-label="Breadcrumb">
    <a href="/">{t(appState.dict, 'navMatrix')}</a>
    <span class="browse-breadcrumb-sep" aria-hidden="true">/</span>
    <a href="/browse">{t(appState.dict, 'browseBackToDirectory')}</a>
  </nav>

  <header class="browse-header">
    <div class="browse-header-top">
      <div class="browse-title-row">
        <span class="browse-badge {data.section === 'historical' ? 'is-historical' : ''}" aria-hidden="true">{data.badge}</span>
        <h1 class="browse-h1">{data.label}</h1>
      </div>
      <div class="browse-stats-row">
        <span>
          {t(appState.dict, 'browseDrawnProgress', {
            drawn: formatCount(data.drawnCount),
            total: formatCount(data.totalCount),
          })}
        </span>
        {#if data.totalPages > 1}
          <span>
            {t(appState.dict, 'browsePageOf', {
              page: formatCount(data.page),
              total: formatCount(data.totalPages),
            })}
          </span>
        {/if}
      </div>
    </div>
  </header>

  <section class="browse-char-grid" aria-label={data.label}>
    {#each data.items as item (item.id)}
      {const entry = $derived(data.atlas[item.id])}
      {const count = $derived(data.counts[item.id] ?? entry?.n ?? 0)}
      {const historical = $derived(isHistoricalGlyph(item))}
      <a
        href={`/char/${encodeURIComponent(item.char)}`}
        class="browse-char-tile {count === 0 ? 'is-undrawn' : ''}"
      >
        <span class="cell-flags">{item.flags}</span>
        <div class="browse-char-glyph">
          {#if entry?.s?.length}
            <GlyphSvg
              strokes={entry.s}
              order={entry.o ?? null}
              glyphId={item.id}
              strokeWidth={STROKE_WIDTH.STANDARD}
              autoFit
            />
          {:else}
            <span
              class="browse-char-fallback {count === 0 ? 'is-undrawn' : ''} {historical ? 'is-historical' : ''}"
            >
              {item.char}
            </span>
          {/if}
        </div>
        <span class="browse-char-foot">
          {#if count > 0}
            {formatCount(count)}
          {:else if item.reading}
            {item.reading}
          {/if}
        </span>
      </a>
    {/each}
  </section>

  {#if data.totalPages > 1}
    <nav class="browse-pagination" aria-label="Pagination">
      {#if data.page > 1}
        <a class="browse-page-link is-nav" href={pageHref(data.page - 1)} rel="prev">
          {t(appState.dict, 'browsePrev')}
        </a>
      {:else}
        <span class="browse-page-link is-nav is-disabled" aria-disabled="true">
          {t(appState.dict, 'browsePrev')}
        </span>
      {/if}

      {#each data.paginationPages as p, idx (p)}
        {#if idx > 0 && p - data.paginationPages[idx - 1] > 1}
          <span class="browse-page-ellipsis" aria-hidden="true">…</span>
        {/if}
        {#if p === data.page}
          <span class="browse-page-link is-active" aria-current="page">{formatCount(p)}</span>
        {:else}
          <a class="browse-page-link" href={pageHref(p)}>{formatCount(p)}</a>
        {/if}
      {/each}

      {#if data.page < data.totalPages}
        <a class="browse-page-link is-nav" href={pageHref(data.page + 1)} rel="next">
          {t(appState.dict, 'browseNext')}
        </a>
      {:else}
        <span class="browse-page-link is-nav is-disabled" aria-disabled="true">
          {t(appState.dict, 'browseNext')}
        </span>
      {/if}
    </nav>
  {/if}
</main>
