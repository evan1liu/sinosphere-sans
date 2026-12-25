<script lang="ts">
  import { page } from '$app/state';
  import { getAppState } from '$lib/state/appState.svelte';
  import { t } from '$lib/i18n';
  import Icon from '$lib/components/Icon.svelte';

  const appState = getAppState();
</script>

<svelte:head>
  <title>{page.status} · Sinosphere Sans · 漢字圈共書</title>
  <meta name="robots" content="noindex, nofollow" />
</svelte:head>

<main class="page-container">
  <section class="error-shell">
    <span class="error-code">HTTP {page.status}</span>
    <h1 style="margin:0;font-size:24px;letter-spacing:-0.02em;">
      {page.status === 404 ? t(appState.dict, 'notFoundTitle') : page.error?.message || 'Error'}
    </h1>
    <p style="margin:0;color:var(--ink-soft);font-size:14px;max-width:42ch;">
      {t(appState.dict, 'notFoundDesc')}
    </p>
    <a href="/" class="btn-primary" style="margin-top:6px;border-radius:999px;padding:9px 18px;">
      <Icon name="arrow-left" size={15} />
      <span>{t(appState.dict, 'backHome')}</span>
    </a>
  </section>
</main>
