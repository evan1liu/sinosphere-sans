<script lang="ts">
  import { REGION_FLAG_MAP } from '$lib/constants';
  import { t, type Dict } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import type { RegionalShowdown } from '$lib/types';
  import '$lib/styles/regionalShowdown.css';

  interface Props {
    dict: Dict;
    regionalShowdown?: RegionalShowdown | null;
    selectedRegion?: string | null;
    onSelectRegion: (region: string | null) => void;
  }

  let { dict, regionalShowdown = null, selectedRegion = null, onSelectRegion }: Props = $props();

  const regions = $derived(Array.isArray(regionalShowdown?.regions) ? regionalShowdown.regions : []);
  const activeRegion = $derived(!selectedRegion || selectedRegion === 'all' ? null : selectedRegion);
</script>

{#if regions.length >= 2}
  <div class="rs-bar" id="regional-showdown-bar">
    <div class="rs-pill-strip" role="group" aria-label={t(dict, 'regionsToggle')}>
      <button
        type="button"
        class={activeRegion === null ? 'rs-pill rs-pill-all is-active' : 'rs-pill rs-pill-all'}
        aria-pressed={activeRegion === null}
        onclick={() => onSelectRegion(null)}
      >
        {t(dict, 'allGroups')}
      </button>

      {#each regions as entry (entry.region)}
        {const isActive = $derived(activeRegion === entry.region)}
        {const flag = $derived(REGION_FLAG_MAP[entry.region] || '🌐')}
        {const regionLabel = $derived(t(dict, `region_${entry.region}`))}
        <button
          type="button"
          class={isActive ? 'rs-pill is-active' : 'rs-pill'}
          aria-pressed={isActive}
          aria-label={`${regionLabel} (${formatCount(entry.drawingCount)})`}
          title={`${regionLabel} (${formatCount(entry.drawingCount)})`}
          onclick={() => onSelectRegion(entry.region)}
        >
          <span class="rs-pill-flag" aria-hidden="true">{flag}</span>
          <span class="rs-pill-count">{formatCount(entry.drawingCount)}</span>
        </button>
      {/each}
    </div>
  </div>
{/if}
