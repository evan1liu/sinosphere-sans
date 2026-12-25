<script lang="ts">
  import { t, type Dict } from '$lib/i18n';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { AtlasEntry, GlyphDetail, GlyphMeta, LangCode, RegionalReading } from '$lib/types';
  import CharDetailPanel from './CharDetailPanel.svelte';
  import Icon from './Icon.svelte';

  const appState = getAppState();

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    atlasEntry?: AtlasEntry | null;
    initialGlyphDetail?: GlyphDetail | null;
    initialReadings?: RegionalReading[];
    selectedRegion?: string | null;
    onSelectRegion?: (region: string | null) => void;
    onGlyphLoaded?: (glyph: GlyphDetail, atlasEntry?: AtlasEntry) => void;
    onClose: () => void;
  }

  let {
    lang,
    dict,
    glyphMeta,
    atlasEntry = null,
    initialGlyphDetail = null,
    initialReadings = [],
    selectedRegion = null,
    onSelectRegion,
    onGlyphLoaded,
    onClose,
  }: Props = $props();

  let fullGlyph = $state<GlyphDetail | null>(null);
  let readings = $state<RegionalReading[]>([]);
  let loadingFull = $state(false);
  let quickDrawOpen = $state(false);
  let reloadNonce = $state(0);

  $effect(() => {
    const id = glyphMeta?.id;
    const nonce = reloadNonce;
    if (!id) return;
    if (nonce === 0 && initialGlyphDetail && initialGlyphDetail.glyphId === id) {
      fullGlyph = initialGlyphDetail;
      readings = initialReadings;
      loadingFull = false;
      return;
    }

    let cancelled = false;
    if (nonce === 0) {
      fullGlyph = null;
      readings = [];
      trackEvent('modal_open', { dim: 'glyph_studio', lang });
    }
    loadingFull = true;

    const glyphFetch = fetch(`/api/glyphs/${encodeURIComponent(id)}`, nonce > 0 ? { cache: 'no-store' } : undefined)
      .then((r) => r.json())
      .catch(() => null);
    const metaFetch =
      nonce === 0
        ? fetch(`/api/glyph-meta?ids=${encodeURIComponent(id)}&readings=1`).then((r) => r.json()).catch(() => null)
        : Promise.resolve(null);

    Promise.all([glyphFetch, metaFetch]).then(([glyphRes, metaRes]) => {
      if (cancelled) return;
      if (glyphRes?.ok && glyphRes.glyph) {
        const next = glyphRes.glyph as GlyphDetail;
        fullGlyph =
          fullGlyph?.glyphId === next.glyphId && fullGlyph.regionalShowdown && !next.regionalShowdown
            ? { ...next, regionalShowdown: fullGlyph.regionalShowdown }
            : next;
        onGlyphLoaded?.(fullGlyph);
      }
      const list = metaRes?.readingsById?.[id];
      if (Array.isArray(list)) readings = list as RegionalReading[];
      loadingFull = false;
    });

    return () => {
      cancelled = true;
    };
  });

  $effect(() => {
    if (quickDrawOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function handleGlyphUpdated(nextGlyph: GlyphDetail, nextAtlas?: AtlasEntry, needsReload?: boolean): void {
    fullGlyph = nextGlyph;
    onGlyphLoaded?.(nextGlyph, nextAtlas);
    if (needsReload) reloadNonce += 1;
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="modal-backdrop"
  onclick={(e) => {
    e.preventDefault();
    e.stopPropagation();
    onClose();
  }}
  role="dialog"
  aria-modal="true"
  aria-label={`Character ${glyphMeta.char}`}
  tabindex="-1"
>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="modal-sheet" onclick={(e) => e.stopPropagation()}>
    <div class="modal-header">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
        <a href={`/char/${encodeURIComponent(glyphMeta.char)}`} class="modal-header-char-link">
          <span style="font-family:var(--font-cjk);font-size:30px;font-weight:600;line-height:1;">
            {glyphMeta.char}
          </span>
          <span style="font-size:15px;letter-spacing:1px;">{glyphMeta.flags}</span>
          <span class="modal-header-code">{glyphMeta.id}</span>
        </a>
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">
        <button
          type="button"
          class="btn-ghost"
          id="modal-draw-glyph-btn"
          style="padding:6px 12px;font-size:13px;border-radius:999px;white-space:nowrap;"
          onclick={() => {
            trackEvent('quick_draw_opened', { dim: appState.selectedOriginId || 'other', lang });
            quickDrawOpen = true;
          }}
        >
          <Icon name="pen-tool" size={14} />
          <span>{t(dict, 'draw')}</span>
        </button>
        <button
          type="button"
          class="menu-trigger"
          style="flex-shrink:0;"
          onclick={onClose}
          aria-label={t(dict, 'close')}
        >
          <Icon name="x" size={20} />
        </button>
      </div>
    </div>

    <div class="modal-body">
      <CharDetailPanel
        {lang}
        {dict}
        {glyphMeta}
        glyphDetail={fullGlyph}
        {atlasEntry}
        regionalReadings={readings}
        loading={loadingFull}
        {selectedRegion}
        showInlineDrawButton={false}
        externalQuickDrawOpen={quickDrawOpen}
        onQuickDrawChange={(open) => (quickDrawOpen = open)}
        {onSelectRegion}
        onGlyphUpdated={handleGlyphUpdated}
      />
    </div>
  </div>
</div>
