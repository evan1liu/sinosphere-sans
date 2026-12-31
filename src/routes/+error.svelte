<script lang="ts">
  import { onMount } from 'svelte';
  import { page, updated } from '$app/state';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t } from '$lib/i18n';
  import { getErrorPageCopy, recoverFromStaleChunk } from '$lib/utils/chunkRecovery';
  import Icon from '$lib/components/Icon.svelte';

  const appState = getAppState();
  const isNotFound = $derived(page.status === 404);
  const errorCopy = $derived(getErrorPageCopy(appState.lang, page.status));
  const heading = $derived(isNotFound ? t(appState.dict, 'notFoundTitle') : errorCopy.title);
  const description = $derived(isNotFound ? t(appState.dict, 'notFoundDesc') : errorCopy.desc);

  onMount(() => {
    if (page.status >= 500) {
      updated
        .check()
        .then((changed) => {
          if (changed || updated.current) {
            recoverFromStaleChunk(window.location.href);
          }
        })
        .catch(() => {});
    }
  });
</script>

<svelte:head>
  <title>HTTP {page.status} — Sinosphere Sans</title>
  {#if page.status >= 400 && page.status < 500}
    <meta name="robots" content="noindex, nofollow" />
  {/if}
</svelte:head>

<main class="page-container">
  <section class="error-shell">
    <span class="error-code">HTTP {page.status}</span>
    <h1 style="margin:0;font-size:24px;letter-spacing:-0.02em;">
      {heading}
    </h1>
    <p style="margin:0;color:var(--ink-soft);font-size:14px;max-width:42ch;">
      {description}
    </p>
    <div style="display:flex;flex-wrap:wrap;justify-content:center;gap:10px;margin-top:6px;">
      {#if !isNotFound}
        <button
          type="button"
          class="btn-primary"
          style="border-radius:999px;padding:9px 18px;"
          onclick={() => window.location.reload()}
        >
          <Icon name="rotate-ccw" size={15} />
          <span>{errorCopy.reloadLabel}</span>
        </button>
      {/if}
      <a
        href="/"
        data-sveltekit-reload={isNotFound ? undefined : ''}
        class={isNotFound ? 'btn-primary' : 'btn-ghost'}
        style="border-radius:999px;padding:9px 18px;"
      >
        <Icon name="arrow-left" size={15} />
        <span>{t(appState.dict, 'backHome')}</span>
      </a>
    </div>
  </section>
</main>
