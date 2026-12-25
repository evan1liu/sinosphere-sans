<script lang="ts">
  import { onMount } from 'svelte';
  import QRCode from 'qrcode';
  import { t, type Dict } from '$lib/i18n';
  import Icon from './Icon.svelte';

  let { dict, onDismiss }: { dict: Dict; onDismiss: () => void } = $props();

  let qrUrl = $state('');

  onMount(() => {
    QRCode.toDataURL(window.location.origin, {
      margin: 2,
      width: 240,
      color: { dark: '#161614', light: '#ffffff' },
    })
      .then((url) => (qrUrl = url))
      .catch(() => {});

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onDismiss();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
</script>

{#if qrUrl}
  <!-- svelte-ignore a11y_click_events_have_key_events -->
  <div
    class="qr-center-backdrop"
    id="desktop-qr-banner"
    onclick={onDismiss}
    role="dialog"
    aria-modal="false"
    aria-label={t(dict, 'qrHeading')}
    tabindex="-1"
  >
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
    <aside class="qr-center-card" onclick={(e) => e.stopPropagation()}>
      <button
        type="button"
        id="qr-dismiss-x"
        class="qr-center-close"
        aria-label={t(dict, 'close')}
        onclick={onDismiss}
      >
        <Icon name="x" size={18} />
      </button>
      <h2 class="qr-center-title">{t(dict, 'qrHeading')}</h2>
      <div class="qr-code-box">
        <img src={qrUrl} alt="QR code" width="184" height="184" />
      </div>
      <p class="qr-center-sub">{t(dict, 'qrSub')}</p>
      <button
        type="button"
        id="qr-continue-desktop-btn"
        class="btn-ghost"
        style="width:100%;padding:10px 16px;border-radius:999px;"
        onclick={onDismiss}
      >
        {t(dict, 'qrContinueDesktop')}
      </button>
    </aside>
  </div>
{/if}
