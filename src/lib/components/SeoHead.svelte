<script lang="ts">
  import type { SeoMeta } from '$lib/types';

  interface Props {
    seo: SeoMeta;
    omitTitle?: boolean;
  }

  let { seo, omitTitle = false }: Props = $props();
</script>

<svelte:head>
  {#if !omitTitle}
    <title>{seo.title}</title>
  {/if}
  <meta name="description" content={seo.description} />
  <link rel="canonical" href={seo.canonical} />
  {#if seo.prevUrl}
    <link rel="prev" href={seo.prevUrl} />
  {/if}
  {#if seo.nextUrl}
    <link rel="next" href={seo.nextUrl} />
  {/if}
  <meta property="og:title" content={seo.title} />
  <meta property="og:description" content={seo.description} />
  <meta property="og:url" content={seo.canonical} />
  <meta property="og:type" content={seo.ogType} />
  <meta property="og:site_name" content="Sinosphere Sans · 漢字圈共書" />
  <meta property="og:image" content={seo.ogImage} />
  <meta property="og:image:type" content={seo.ogImageType} />
  <meta property="og:image:width" content={String(seo.ogImageWidth)} />
  <meta property="og:image:height" content={String(seo.ogImageHeight)} />
  <meta property="og:image:alt" content={seo.ogImageAlt} />
  <meta name="twitter:card" content={seo.twitterCard} />
  <meta name="twitter:title" content={seo.title} />
  <meta name="twitter:description" content={seo.description} />
  <meta name="twitter:image" content={seo.ogImage} />
  <meta name="twitter:image:alt" content={seo.ogImageAlt} />
  {@html seo.jsonLdScript}
</svelte:head>
