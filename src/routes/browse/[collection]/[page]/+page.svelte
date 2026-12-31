<script lang="ts">
  import type { PageData } from './$types';
  import BrowseCollectionView from '$lib/components/BrowseCollectionView.svelte';

  let { data }: { data: PageData } = $props();
</script>

<BrowseCollectionView {data} />
