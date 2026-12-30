<script lang="ts">
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import BackButton from '$lib/components/BackButton.svelte';
  import DrawingSessionModal from '$lib/components/DrawingSessionModal.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();
</script>

<SeoHead seo={data.seo} />

<main class="page-container play-page">
  <h1 class="sr-only">{data.seo.title}</h1>
  <BackButton fallbackHref="/" />

  {#key data.replayId}
    <DrawingSessionModal
      dict={appState.dict}
      initialReplay={data.replay}
      myFontEnabled={data.myFontEnabled}
      onDrawOwn={() => void goto('/play')}
    />
  {/key}
</main>
