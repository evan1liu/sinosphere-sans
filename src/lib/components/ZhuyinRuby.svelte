<script lang="ts">
  import { splitZhuyinParts } from '$lib/utils/zhuyin';

  interface Props {
    zhuyin: string;
  }

  let { zhuyin }: Props = $props();

  const parts = $derived(splitZhuyinParts(zhuyin));
  const symbols = $derived(Array.from(parts.body));
  const symLen = $derived(Math.min(3, Math.max(1, symbols.length)));
  const toneKind = $derived(
    parts.isNeutral
      ? 'neutral'
      : parts.tone === 'ˊ'
        ? '2'
        : parts.tone === 'ˇ'
          ? '3'
          : parts.tone === 'ˋ'
            ? '4'
            : '1'
  );
</script>

{#if symbols.length > 0}
  <span class="zhuyin-ruby" data-len={symLen} data-tone={toneKind} aria-hidden="true">
    <span class="zhuyin-col">
      {#if parts.isNeutral}
        <svg class="zhuyin-neutral-svg" viewBox="0 0 8 8" aria-hidden="true" focusable="false">
          <circle cx="4" cy="4" r="2.1" fill="currentColor" />
        </svg>
      {/if}
      {#each symbols as sym, idx (idx)}
        <span class="zhuyin-sym">{sym}</span>
      {/each}
    </span>
    {#if !parts.isNeutral && toneKind !== '1'}
      <span class="zhuyin-tone-wrap">
        {#if toneKind === '3'}
          <!-- Authentic Taiwan MOE elementary-school textbook 3rd tone: shorter left dip, noticeably taller right sweep -->
          <svg class="zhuyin-tone-svg zhuyin-tone-3" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path
              d="M1.4 5.6 L4.6 9.6 L10.8 1.8"
              fill="none"
              stroke="currentColor"
              stroke-width="1.65"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        {:else if toneKind === '2'}
          <svg class="zhuyin-tone-svg zhuyin-tone-2" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path
              d="M2.2 9.4 L10.0 2.4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.65"
              stroke-linecap="round"
            />
          </svg>
        {:else if toneKind === '4'}
          <svg class="zhuyin-tone-svg zhuyin-tone-4" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
            <path
              d="M2.2 2.6 L10.0 9.4"
              fill="none"
              stroke="currentColor"
              stroke-width="1.65"
              stroke-linecap="round"
            />
          </svg>
        {/if}
      </span>
    {/if}
  </span>
{/if}

<style>
  .zhuyin-ruby {
    display: inline-flex;
    align-items: center;
    justify-content: flex-start;
    height: 1em;
    font-family: 'BiauKai', 'DFKai-SB', 'PingFang TC', 'Noto Sans TC', var(--font-cjk);
    font-weight: 500;
    line-height: 1;
    color: var(--ink-muted);
    user-select: none;
    pointer-events: none;
    flex-shrink: 0;
  }

  .zhuyin-col {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    max-height: 1em;
  }

  .zhuyin-sym {
    display: block;
    text-align: center;
  }

  /* Scale strictly inside the character's 1em height box (Taiwan MOE textbook proportions) */
  .zhuyin-ruby[data-len='1'] .zhuyin-sym {
    font-size: 0.42em;
    line-height: 1;
  }

  .zhuyin-ruby[data-len='2'] .zhuyin-sym {
    font-size: 0.35em;
    line-height: 0.94;
  }

  .zhuyin-ruby[data-len='3'] .zhuyin-sym {
    font-size: 0.28em;
    line-height: 0.88;
  }

  .zhuyin-neutral-svg {
    display: block;
    width: 0.22em;
    height: 0.22em;
    margin-bottom: 0.03em;
    flex-shrink: 0;
  }

  .zhuyin-ruby[data-len='3'] .zhuyin-neutral-svg {
    width: 0.18em;
    height: 0.18em;
    margin-bottom: 0.02em;
  }

  .zhuyin-tone-wrap {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-left: 0.02em;
    flex-shrink: 0;
  }

  .zhuyin-ruby[data-len='2'] .zhuyin-tone-wrap {
    transform: translateY(0.08em);
  }

  .zhuyin-ruby[data-len='3'] .zhuyin-tone-wrap {
    transform: translateY(0.14em);
  }

  .zhuyin-tone-svg {
    display: block;
    width: 0.34em;
    height: 0.34em;
    overflow: visible;
  }

  .zhuyin-ruby[data-len='3'] .zhuyin-tone-svg {
    width: 0.31em;
    height: 0.31em;
  }

  .zhuyin-tone-3 {
    width: 0.37em;
    height: 0.37em;
  }

  .zhuyin-ruby[data-len='3'] .zhuyin-tone-3 {
    width: 0.34em;
    height: 0.34em;
  }
</style>
