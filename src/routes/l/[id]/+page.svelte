<script lang="ts">
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import LetterView from '$lib/components/LetterView.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();
</script>

<SeoHead seo={data.seo} />

<LetterView
  lang={appState.lang}
  dict={appState.dict}
  initialLetter={data.letter}
  initialAtlas={data.initialAtlas}
  initialMetaByChar={data.initialMetaByChar}
/>
