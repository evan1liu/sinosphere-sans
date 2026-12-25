<script lang="ts">
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import LetterView from '$lib/components/LetterView.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();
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

<LetterView
  lang={appState.lang}
  dict={appState.dict}
  initialLetter={data.letter}
  initialAtlas={data.initialAtlas}
  initialMetaByChar={data.initialMetaByChar}
/>
