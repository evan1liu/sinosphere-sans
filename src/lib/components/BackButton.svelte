<script lang="ts">
  import { onMount } from 'svelte';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t } from '$lib/i18n';
  import { getPreviousInternalUrl, handleBackClick, subscribeNavigation } from '$lib/utils/navigation';
  import Icon from './Icon.svelte';

  interface Props {
    fallbackHref?: string;
    label?: string;
    id?: string;
    class?: string;
    iconSize?: number;
  }

  let {
    fallbackHref = '/',
    label,
    id,
    class: className = 'page-back-btn',
    iconSize = 15,
  }: Props = $props();

  const appState = getAppState();
  let previousHref = $state<string | null>(null);

  const displayLabel = $derived(label ?? t(appState.dict, 'back'));
  const resolvedHref = $derived(previousHref || fallbackHref);

  onMount(() => {
    const sync = () => {
      previousHref = getPreviousInternalUrl();
    };
    sync();
    return subscribeNavigation(sync);
  });
</script>

<a
  href={resolvedHref}
  {id}
  class={className}
  data-sveltekit-preload-data="tap"
  onclick={(e) => {
    handleBackClick(e);
  }}
>
  <Icon name="arrow-left" size={iconSize} />
  <span>{displayLabel}</span>
</a>
