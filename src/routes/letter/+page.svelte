<script lang="ts">
  import { onMount } from 'svelte';
  import { browser } from '$app/environment';
  import { afterNavigate, goto } from '$app/navigation';
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import LetterView from '$lib/components/LetterView.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();
  const target = $derived(
    data.redirectTarget === undefined
      ? data.myFontEnabled
        ? '/my-font?tab=letter'
        : null
      : data.redirectTarget
  );

  let hasLegacyHash = $state(browser && window.location.hash.startsWith('#letter='));
  const showLegacyLetter = $derived(!target || hasLegacyHash);

  function syncLegacyOrRedirect(): void {
    if (!browser) return;
    if (!target) {
      hasLegacyHash = false;
      return;
    }
    if (window.location.hash.startsWith('#letter=')) {
      hasLegacyHash = true;
    } else {
      hasLegacyHash = false;
      void goto(target, { replaceState: true });
    }
  }

  onMount(() => {
    syncLegacyOrRedirect();
    window.addEventListener('hashchange', syncLegacyOrRedirect);
    return () => window.removeEventListener('hashchange', syncLegacyOrRedirect);
  });

  afterNavigate(() => {
    syncLegacyOrRedirect();
  });
</script>

<SeoHead seo={data.seo} />

<svelte:head>
  {#if target}
    <noscript>
      <meta http-equiv="refresh" content={`0;url=${target}`} />
    </noscript>
  {/if}
</svelte:head>

{#if showLegacyLetter}
  <LetterView lang={appState.lang} dict={appState.dict} />
{/if}
