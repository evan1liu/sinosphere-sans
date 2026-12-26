<script lang="ts">
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import PhraseStudioView from '$lib/components/PhraseStudioView.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();
</script>

<SeoHead seo={data.seo} />

<PhraseStudioView
  lang={appState.lang} dict={appState.dict}
  initialRegion={data.initialRegion} initialPhrase={data.initialPhrase} initialPrompts={data.initialPrompts}
  initialDir={data.initialDir} initialTab={data.initialTab}
  initialRecent={data.initialRecent} initialKerning={data.initialKerning}
  initialSingleAtlas={data.initialSingleAtlas} initialSingleMeta={data.initialSingleMeta}
  initialCounts={data.initialCounts}
/>
