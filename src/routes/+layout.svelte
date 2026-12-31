<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { Snippet } from 'svelte';
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { updated } from '$app/state';
  import { page } from '$app/state';
  import type { LayoutData } from './$types';
  import '$lib/styles/index.css';
  import '$lib/styles/playStudio.css';
  import '$lib/styles/theme.css';
  import '$lib/styles/historical.css';
  import '$lib/styles/browse.css';
  import { VALID_LANGS } from '$lib/constants';
  import { AppState, setAppState } from '$lib/state/appState.svelte';
  import { mergeAtlasMap } from '$lib/state/statsMerge';
  import { getStripeDonationUrl } from '$lib/domain/donations';
  import { classifyArrivalKind, classifyReferrerBucket } from '$lib/domain/arrivalMetrics';
  import { isStaleChunkError, recoverFromStaleChunk } from '$lib/utils/chunkRecovery';
  import { hydrateAnonId } from '$lib/utils/identity';
  import { formatFontSizeMb } from '$lib/utils/fontDownload';
  import { formatCount } from '$lib/utils/formatNumber';
  import { recordAfterNavigate, syncNavigationHistory } from '$lib/utils/navigation';
  import { initTelemetryListeners, trackEvent } from '$lib/utils/telemetry';
  import { t } from '$lib/i18n';
  import type { AtlasEntry, GlyphMeta, LangCode } from '$lib/types';
  import Header from '$lib/components/Header.svelte';
  import Icon from '$lib/components/Icon.svelte';

  let { data, children }: { data: LayoutData; children: Snippet } = $props();

  let CharModalComp = $state<typeof import('$lib/components/DrawStudioModal.svelte').default | null>(null);
  let charModalAtlas = $state.raw<Record<string, AtlasEntry>>({});
  const stripeUrl = getStripeDonationUrl();

  const initialLayout = untrack(() => data);
  // Per-request isolated AppState (safe for concurrent Cloudflare Workers SSR!)
  const appState = setAppState(
    new AppState({
      lang: initialLayout.lang,
      dict: initialLayout.dict,
      stats: initialLayout.stats,
      logoAtlas: initialLayout.logoAtlas,
    })
  );

  let lastHydratedData = initialLayout;
  $effect(() => {
    const next = data;
    if (next === lastHydratedData) return;
    lastHydratedData = next;
    appState.hydrateFromServer({
      lang: next.lang,
      dict: next.dict,
      stats: next.stats,
      logoAtlas: next.logoAtlas,
    });
  });

  // Universal floating character window: lazy-load DrawStudioModal ONLY on first open (ZERO URL change)
  $effect(() => {
    if (appState.charModal && !CharModalComp) {
      import('$lib/components/DrawStudioModal.svelte')
        .then((m) => {
          CharModalComp = m.default;
        })
        .catch((err) => {
          if (isStaleChunkError(err)) recoverFromStaleChunk(window.location.href);
        });
    }
  });

  // Minimal stub when opened by char/glyphId only; DrawStudioModal hydrates the full GlyphMeta.
  const charModalMeta = $derived.by((): GlyphMeta | null => {
    const m = appState.charModal;
    if (!m) return null;
    return m.meta ?? { id: m.glyphId, char: m.char, flags: '', groups: [], scriptType: '', meaning: '' };
  });

  function mergeCharModalAtlas(incoming: Record<string, AtlasEntry> | null | undefined): void {
    if (incoming) charModalAtlas = mergeAtlasMap(charModalAtlas, incoming);
  }

  let pendingNavHref = '';
  let charModalAtNavStart: typeof appState.charModal = null;

  beforeNavigate(({ willUnload, to }) => {
    pendingNavHref = to?.url?.href || '';
    charModalAtNavStart = appState.charModal;
    if (updated.current && !willUnload && to?.url) {
      window.location.href = to.url.href;
    }
  });

  afterNavigate((nav) => {
    pendingNavHref = '';
    recordAfterNavigate(nav);
    // Route navigation (e.g. "View page" → /char/[char]) closes the floating window, unless the new page opened one itself.
    if (nav.from && charModalAtNavStart && appState.charModal === charModalAtNavStart) appState.closeCharModal();
    charModalAtNavStart = null;
    const { from, to } = nav;
    const p = to?.url.pathname || '/';
    if (!from || from.url.pathname === p) return;
    const view = p === '/' ? 'matrix'
      : p.startsWith('/letter') || p.startsWith('/l/') ? 'letter'
      : p.startsWith('/history') ? 'history'
      : p.startsWith('/contributors') ? 'contributors'
      : p.startsWith('/about') ? 'notes'
      : p.startsWith('/donations') ? 'donations'
      : p.startsWith('/browse') ? 'browse'
      : p.startsWith('/play') ? 'play'
      : null;
    if (view) trackEvent('view_change', { dim: view, lang: appState.lang });
  });

  onMount(() => {
    const stopTheme = appState.initTheme();
    const onPreloadError = (e: Event) => {
      e.preventDefault();
      recoverFromStaleChunk(pendingNavHref || window.location.href);
    };
    const onUnhandledRejection = (e: PromiseRejectionEvent) => {
      if (isStaleChunkError(e.reason)) {
        recoverFromStaleChunk(pendingNavHref || window.location.href);
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void updated.check().catch(() => {});
    };
    window.addEventListener('vite:preloadError', onPreloadError);
    window.addEventListener('unhandledrejection', onUnhandledRejection);
    window.addEventListener('popstate', syncNavigationHistory);
    document.addEventListener('visibilitychange', onVisibilityChange);

    // Reconcile stored language choice if browser lacked/dropped ss_lang cookie
    try {
      const storedLang = window.localStorage.getItem('sinosphere_lang');
      const cookieHasLang = /(?:^|;\s*)ss_lang=/.test(document.cookie || '');
      if (storedLang && VALID_LANGS.has(storedLang) && storedLang !== appState.lang && !cookieHasLang) {
        void appState.changeLang(storedLang as LangCode);
      }
    } catch {
      // ignore storage restrictions
    }

    initTelemetryListeners();
    void hydrateAnonId();
    try {
      if (window.sessionStorage.getItem('sinosphere_arrival_logged') !== '1') {
        const priorVisit = Boolean(
          window.localStorage.getItem('sinosphere_visited') ||
            window.localStorage.getItem('sinosphere_anon_id') ||
            /(?:^|;\s*)ss_uid=/.test(document.cookie || '')
        );
        window.sessionStorage.setItem('sinosphere_arrival_logged', '1');
        window.localStorage.setItem('sinosphere_visited', '1');
        const arrival = classifyArrivalKind(window.location);
        const referrer = classifyReferrerBucket(document.referrer, window.location.hostname);
        fetch('/api/metrics/event', {
          method: 'POST',
          credentials: 'same-origin',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'arrival', arrival, referrer, returning: priorVisit }),
        }).catch(() => {});
      }
    } catch {
      // ignore storage restrictions
    }

    return () => {
      stopTheme();
      window.removeEventListener('vite:preloadError', onPreloadError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      window.removeEventListener('popstate', syncNavigationHistory);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  });
</script>

<div style="min-height:100vh;display:flex;flex-direction:column;">
  <Header
    lang={appState.lang}
    dict={appState.dict}
    atlas={appState.logoAtlas}
    stats={appState.stats}
    themeMode={appState.themeMode}
    isDark={appState.isDark}
    hasActiveModal={Boolean(appState.charModal)}
    onChangeLang={(next) => appState.changeLang(next)}
    onChangeTheme={(mode) => appState.setThemeMode(mode)}
  />

  {@render children()}

  <footer class="site-footer {page.url.pathname === '/' ? 'has-floating-dock' : ''}" aria-label="Site navigation">
    <div class="site-footer-inner">
      <nav class="site-footer-nav">
        <a href="/">{t(appState.dict, 'navMatrix')}</a>
        <a href="/browse">{t(appState.dict, 'navBrowse')}</a>
        <a href="/contributors">{t(appState.dict, 'navContributors')}</a>
        <a href="/about">{t(appState.dict, 'navNotes')}</a>
        {#if stripeUrl}
          <a href="/donations">{t(appState.dict, 'navDonations')}</a>
        {/if}
      </nav>
      <div class="site-footer-meta">
        <span>{t(appState.dict, 'brandNative')}</span>
        <span>CC0 1.0</span>
      </div>
    </div>
  </footer>

  {#if appState.charModal && charModalMeta && CharModalComp}
    {const seed = $derived(appState.charModalSeed?.glyphId === appState.charModal.glyphId ? appState.charModalSeed : null)}
    <CharModalComp
      lang={appState.lang}
      dict={appState.dict}
      glyphMeta={charModalMeta}
      atlasEntry={appState.charModal.atlasEntry ?? charModalAtlas[appState.charModal.glyphId] ?? null}
      atlasMap={charModalAtlas}
      initialGlyphDetail={seed?.detail ?? null}
      initialReadings={seed?.readings ?? []}
      initialRelated={seed?.related ?? []}
      selectedRegion={appState.charModal.region}
      onSelectRegion={(r) => appState.setCharModalRegion(r)}
      onSelectGlyph={(meta) => appState.openCharModal(meta.char, meta.id, { meta, atlasEntry: charModalAtlas[meta.id] ?? null })}
      onAtlasMerge={mergeCharModalAtlas}
      onGlyphLoaded={(glyph, nextAtlas) => {
        const entry: AtlasEntry = nextAtlas || {
          n: glyph.drawingCount, s: glyph.meanStrokes, o: glyph.consensusOrder, sh: glyph.dominantShare, u: glyph.updatedAt ?? null,
        };
        if (!entry.s?.length && !(entry.n > 0)) return;
        mergeCharModalAtlas({ [glyph.glyphId]: entry });
        appState.mergeLogoAtlas({ [glyph.glyphId]: entry });
        appState.publishAtlasEntry(glyph.glyphId, entry);
      }}
      onClose={() => appState.closeCharModal()}
    />
  {/if}

  {#if appState.fontDownloadToast}
    <aside class="font-donation-toast" id="font-donation-toast" role="status" aria-live="polite">
      <span class="font-donation-toast-copy">
        {#if appState.fontManifest}
          {t(appState.dict, 'fontDownloadingWithMeta', {
            glyphs: formatCount(appState.fontManifest.glyphCount),
            mb: formatFontSizeMb(appState.fontManifest.sizeBytes),
          })}
        {:else}
          {t(appState.dict, 'fontDownloadingTitle')}
        {/if}
      </span>
      <div class="font-donation-toast-actions">
        {#if stripeUrl}
          <a
            class="font-donation-toast-cta"
            href="/donations"
            onclick={() => {
              trackEvent('donate_click', { dim: 'font_toast', lang: appState.lang });
              appState.dismissFontToast();
            }}
          >
            <Icon name="coffee" size={13} />
            <span>{t(appState.dict, 'navDonations')}</span>
          </a>
        {/if}
        <button
          type="button"
          class="icon-btn"
          aria-label={t(appState.dict, 'close')}
          onclick={() => appState.dismissFontToast()}
        >
          <Icon name="x" size={15} />
        </button>
      </div>
    </aside>
  {/if}
</div>
