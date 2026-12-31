<script lang="ts">
  import type { PageData } from './$types';
  import { getAppState } from '$lib/state/appState.svelte';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { STROKE_WIDTH } from '$lib/domain/strokePath';
  import { trackEvent } from '$lib/utils/telemetry';
  import { t } from '$lib/i18n';
  import { formatCount } from '$lib/utils/formatNumber';
  import BackButton from '$lib/components/BackButton.svelte';
  import GlyphSvg from '$lib/components/GlyphSvg.svelte';
  import Icon from '$lib/components/Icon.svelte';
  import SeoHead from '$lib/components/SeoHead.svelte';

  let { data }: { data: PageData } = $props();
  const appState = getAppState();

  const stripeUrl = getStripeDonationUrl();
  const aiEntry = $derived(appState.logoAtlas['U+611B']);
  const liveStrokes = $derived(data.aiGlyph?.meanStrokes?.length ? data.aiGlyph.meanStrokes : aiEntry?.s || []);
  const liveOrder = $derived(data.aiGlyph?.consensusOrder?.length ? data.aiGlyph.consensusOrder : aiEntry?.o || null);
  const liveCount = $derived(data.aiGlyph?.drawingCount || aiEntry?.n || 0);
  const liveShare = $derived(data.aiGlyph?.dominantShare || aiEntry?.sh || 0);
</script>

<SeoHead seo={data.seo} />

<main class="page-container">
  <BackButton fallbackHref="/" />

  <div class="manifesto-grid">
    <article class="manifesto-prose">
      <h1 style="font-size:28px;letter-spacing:-0.025em;margin:0 0 14px;">{t(appState.dict, 'aboutTitle')}</h1>

      <div class="about-hero-actions">
        <a
          id="about-github-cta"
          class="about-github-btn"
          href="https://github.com/evan1liu/sinosphere-sans"
          target="_blank"
          rel="noopener noreferrer"
        >
          <Icon name="github" size={18} />
          <span>{t(appState.dict, 'starOnGitHub')}</span>
          <Icon name="arrow-up-right" size={16} />
        </a>
        {#if stripeUrl}
          <a
            id="about-donations-btn"
            class="about-donations-btn"
            href="/donations"
            onclick={() => trackEvent('donate_click', { dim: 'about_page', lang: appState.lang })}
          >
            <Icon name="coffee" size={16} />
            <span>{t(appState.dict, 'navDonations')}</span>
          </a>
        {/if}
      </div>

      <p>{t(appState.dict, 'aboutP1')}</p>

      <h2>{t(appState.dict, 'aboutH2Origin')}</h2>
      <p>{t(appState.dict, 'aboutP2')}</p>

      <h2>{t(appState.dict, 'aboutH2Method')}</h2>
      <p>{t(appState.dict, 'aboutP3')}</p>

      <h2>{t(appState.dict, 'aboutH2License')}</h2>
      <p>{t(appState.dict, 'aboutP4')}</p>
      <p class="about-ext-font-credit">
        {t(appState.dict, 'aboutExtFontCreditPrefix')}{' '}
        <a href="/api/ext-font/v2/OFL.txt" target="_blank" rel="noreferrer">SIL OFL 1.1</a>{t(appState.dict, 'aboutExtFontCreditSuffix')}
      </p>

      <div class="about-secondary-actions">
        <button type="button" class="btn-ghost" onclick={() => appState.openSession('notes')}>
          <Icon name="pen-tool" size={14} />
          <span>{t(appState.dict, 'startDrawing')}</span>
        </button>
        <a
          href={`/char/${encodeURIComponent('愛')}`}
          class="btn-ghost"
          onclick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
            e.preventDefault();
            appState.openCharModal('愛', 'U+611B');
          }}
        >
          <span>{t(appState.dict, 'inspectAi')}</span>
        </a>
        <a
          id="about-download-font-btn"
          href="/api/font.ttf"
          download="SinosphereSans-Regular.ttf"
          class="btn-ghost"
          onclick={() => appState.notifyFontDownload('about')}
        >
          <Icon name="download" size={14} />
          <span>{t(appState.dict, 'downloadFont')}</span>
        </a>
      </div>
    </article>

    <aside class="lab-panel" style="position:sticky;top:76px;">
      <div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;text-transform:uppercase;letter-spacing:0.06em;color:var(--ink-muted);margin-bottom:8px;">
        <span>{t(appState.dict, 'liveSpecimen')}</span>
        <span style="font-size:13px;color:var(--ink);letter-spacing:0;">愛 🇯🇵🇹🇼🇭🇰</span>
      </div>
      <a
        href={`/char/${encodeURIComponent('愛')}`}
        style="display:block;width:100%;aspect-ratio:1/1;background:var(--canvas-bg);border:1px solid var(--hairline);border-radius:8px;padding:12px;"
        onclick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
          e.preventDefault();
          appState.openCharModal('愛', 'U+611B');
        }}
      >
        {#if liveStrokes.length > 0}
          <GlyphSvg strokes={liveStrokes} order={liveOrder} strokeWidth={STROKE_WIDTH.STANDARD} showGrid="tian" colorByOrder darkMode={appState.isDark} animateWave />
        {:else}
          <div style="display:flex;align-items:center;justify-content:center;height:100%;font-size:120px;color:var(--ink-ghost);">愛</div>
        {/if}
      </a>
      <p style="font-size:12.5px;color:var(--ink-soft);margin-top:10px;line-height:1.5;">
        {liveCount > 0
          ? t(appState.dict, 'specimenLive', { n: formatCount(liveCount), share: liveShare })
          : t(appState.dict, 'specimenEmpty')}
      </p>
    </aside>
  </div>
</main>

<style>
  .about-hero-actions { display: flex; flex-wrap: wrap; align-items: stretch; gap: 10px; margin: 0 0 22px; }
  .about-github-btn,
  .about-donations-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 9px;
    min-height: 46px; padding: 11px 22px; border-radius: var(--radius-md);
    border: 1.5px solid var(--btn-outline-border); font-size: 14.5px; font-weight: 600;
    letter-spacing: -0.01em; text-decoration: none; cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, transform 0.14s ease, box-shadow 0.15s ease;
  }
  .about-github-btn { background: var(--btn-primary-bg); color: var(--btn-primary-ink); border-color: var(--btn-primary-border); box-shadow: var(--btn-primary-shadow); }
  .about-github-btn:hover { background: var(--btn-primary-hover); transform: translateY(-1px); box-shadow: var(--btn-primary-shadow-hover); }
  .about-donations-btn { background: var(--surface); color: var(--ink); box-shadow: 0 4px 14px rgba(22, 22, 20, 0.06); }
  .about-donations-btn:hover { background: var(--paper-deep); transform: translateY(-1px); box-shadow: 0 8px 20px rgba(22, 22, 20, 0.1); }
  .about-github-btn:active, .about-donations-btn:active { transform: translateY(0); }
  .about-secondary-actions { margin-top: 20px; display: flex; gap: 10px; flex-wrap: wrap; }
  .about-ext-font-credit { font-size: 12.5px; color: var(--ink-muted); line-height: 1.6; }
  .about-ext-font-credit a { color: var(--ink-soft); text-decoration: underline; text-underline-offset: 2px; }
  .about-ext-font-credit a:hover { color: var(--seal); }
  @media (max-width: 560px) {
    .about-hero-actions { flex-direction: column; }
    .about-github-btn, .about-donations-btn { width: 100%; }
  }
</style>
