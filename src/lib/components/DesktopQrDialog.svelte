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

<style>
  /* Prominent centered desktop "Draw on your phone" banner */
  .qr-center-backdrop {
    position: fixed;
    inset: 0;
    z-index: 65;
    background: rgba(22, 22, 20, 0.34);
    backdrop-filter: blur(3px);
    -webkit-backdrop-filter: blur(3px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
  }

  .qr-center-card {
    position: relative;
    width: min(400px, calc(100vw - 32px));
    background: var(--surface);
    border: 1.5px solid var(--hairline-strong);
    border-radius: var(--radius-lg);
    box-shadow: 0 24px 64px rgba(22, 22, 20, 0.24);
    padding: 26px 24px 22px;
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    gap: 14px;
  }

  .qr-center-close {
    position: absolute;
    top: 12px;
    right: 12px;
    width: 34px;
    height: 34px;
    border-radius: var(--radius-sm);
    border: 1px solid transparent;
    background: transparent;
    color: var(--ink-muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .qr-center-close:hover {
    background: var(--paper-deep);
    border-color: var(--hairline);
    color: var(--ink);
  }

  .qr-code-box {
    background: #ffffff;
    padding: 10px;
    border-radius: 12px;
    border: 1px solid var(--hairline);
    box-shadow: 0 4px 16px rgba(22, 22, 20, 0.06);
  }

  .qr-code-box img {
    width: 184px;
    height: 184px;
    display: block;
  }

  .qr-center-title {
    margin: 0;
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: var(--ink);
  }

  .qr-center-sub {
    margin: 0;
    font-size: 13.5px;
    line-height: 1.55;
    color: var(--ink-soft);
    max-width: 32ch;
  }

  @media (max-width: 820px), (pointer: coarse) {
    .qr-center-backdrop {
      display: none;
    }
  }
</style>
