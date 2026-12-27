<script lang="ts">
  import { goto } from '$app/navigation';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { canGoBackInApp } from '$lib/utils/navigation';
  import BackButton from '$lib/components/BackButton.svelte';
  import DrawingSessionModal from '$lib/components/DrawingSessionModal.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  function handleClose(): void {
    if (canGoBackInApp()) window.history.back();
    else void goto('/');
  }
</script>

<SeoHead seo={data.seo} />

<main class="page-container play-page">
  <h1 class="sr-only">{data.seo.title}</h1>
  <BackButton fallbackHref="/" />

  {#key data.replayId}
    <DrawingSessionModal
      mode="page"
      dict={appState.dict}
      initialReplay={data.replay}
      onDrawOwn={() => void goto('/play')}
      onClose={handleClose}
    />
  {/key}
</main>

<style>
  .play-page {
    display: flex;
    flex-direction: column;
    gap: 4px;
    flex: 1;
  }
  .play-page :global(.page-back-btn) {
    align-self: flex-start;
  }
</style>
