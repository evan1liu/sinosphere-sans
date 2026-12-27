<script lang="ts">
  import { untrack } from 'svelte';
  import { t, type Dict } from '$lib/i18n';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { AtlasEntry, GlyphDetail, GlyphMeta, LangCode, RegionalReading } from '$lib/types';
  import CharDetailPanel from './CharDetailPanel.svelte';
  import RelatedCharactersGrid from './RelatedCharactersGrid.svelte';
  import Icon from './Icon.svelte';

  const appState = getAppState();

  interface Props {
    lang: LangCode;
    dict: Dict;
    glyphMeta: GlyphMeta;
    atlasEntry?: AtlasEntry | null;
    atlasMap?: Record<string, AtlasEntry>;
    initialGlyphDetail?: GlyphDetail | null;
    initialReadings?: RegionalReading[];
    initialRelated?: GlyphMeta[];
    selectedRegion?: string | null;
    onSelectRegion?: (region: string | null) => void;
    onSelectGlyph?: (meta: GlyphMeta) => void;
    onAtlasMerge?: (incoming: Record<string, AtlasEntry>) => void;
    onGlyphLoaded?: (glyph: GlyphDetail, atlasEntry?: AtlasEntry) => void;
    onClose: () => void;
  }

  let {
    lang,
    dict,
    glyphMeta,
    atlasEntry = null,
    atlasMap = {},
    initialGlyphDetail = null,
    initialReadings = [],
    initialRelated = [],
    selectedRegion = null,
    onSelectRegion,
    onSelectGlyph,
    onAtlasMerge,
    onGlyphLoaded,
    onClose,
  }: Props = $props();

  let fullGlyph = $state<GlyphDetail | null>(null);
  let hydratedMeta = $state<GlyphMeta | null>(null);
  let hydratedAtlas = $state<AtlasEntry | null>(null);
  let readings = $state<RegionalReading[]>([]);
  let related = $state<GlyphMeta[]>([]);
  let fetchedRelatedAtlas = $state.raw<Record<string, AtlasEntry>>({});
  let loadingFull = $state(false);
  let quickDrawOpen = $state(false);
  let reloadNonce = $state(0);
  let lastGlyphId = '';
  let modalBodyEl: HTMLDivElement | null = null;

  // Opened by char/glyphId only (phrase, results, letters) → stub meta; hydrate the real GlyphMeta from /api/glyph-meta.
  const needsMetaHydration = (m: GlyphMeta | null | undefined): boolean => !m?.flags && !m?.meaning;
  const resolvedMeta = $derived(hydratedMeta && hydratedMeta.id === glyphMeta.id ? hydratedMeta : glyphMeta);
  const resolvedAtlasEntry = $derived(atlasEntry ?? (hydratedAtlas && hydratedMeta?.id === glyphMeta.id ? hydratedAtlas : null));
  const viewPageLabel = $derived(t(dict, 'viewCharPage') !== 'viewCharPage' ? t(dict, 'viewCharPage') : 'View page');
  const viewPageHref = $derived(`/char/${encodeURIComponent(resolvedMeta.char)}`);

  const mergedRelatedAtlas = $derived.by(() => {
    const out: Record<string, AtlasEntry> = {};
    for (const rel of related) {
      const fromFetch = fetchedRelatedAtlas[rel.id];
      const fromParent = atlasMap[rel.id];
      if (fromFetch?.s?.length) out[rel.id] = fromFetch;
      else if (fromParent?.s?.length) out[rel.id] = fromParent;
      else if (fromFetch || fromParent) out[rel.id] = (fromFetch || fromParent)!;
    }
    return out;
  });

  $effect(() => {
    const id = glyphMeta?.id;
    const nonce = reloadNonce;
    if (!id) return;
    const switchedGlyph = id !== lastGlyphId;
    if (switchedGlyph) {
      lastGlyphId = id;
      hydratedMeta = null;
      hydratedAtlas = null;
      if (modalBodyEl) modalBodyEl.scrollTop = 0;
      if (nonce !== 0) {
        reloadNonce = 0;
        return;
      }
    }
    const isInitialHit = nonce === 0 && initialGlyphDetail && initialGlyphDetail.glyphId === id;
    if (isInitialHit && initialRelated.length > 0) {
      fullGlyph = initialGlyphDetail;
      readings = initialReadings;
      related = initialRelated;
      loadingFull = false;
      return;
    }

    let cancelled = false;
    if (nonce === 0) {
      fullGlyph = isInitialHit ? initialGlyphDetail : null;
      readings = isInitialHit ? initialReadings : [];
      related = isInitialHit ? initialRelated : [];
      fetchedRelatedAtlas = {};
      trackEvent('modal_open', { dim: 'glyph_studio', lang });
    }
    loadingFull = !isInitialHit;

    const glyphFetch = isInitialHit
      ? Promise.resolve(null)
      : fetch(`/api/glyphs/${encodeURIComponent(id)}`, nonce > 0 ? { cache: 'no-store' } : undefined)
          .then((r) => r.json())
          .catch(() => null);
    const wantsMeta = needsMetaHydration(untrack(() => glyphMeta));
    const metaFetch =
      nonce === 0
        ? fetch(`/api/glyph-meta?ids=${encodeURIComponent(id)}&readings=1&related=1${wantsMeta ? '&atlas=1' : ''}`)
            .then((r) => r.json())
            .catch(() => null)
        : Promise.resolve(null);

    Promise.all([glyphFetch, metaFetch]).then(([glyphRes, metaRes]) => {
      if (cancelled) return;
      if (glyphRes?.ok && glyphRes.glyph) {
        const next = glyphRes.glyph as GlyphDetail;
        const prev = untrack(() => fullGlyph);
        fullGlyph =
          prev?.glyphId === next.glyphId && prev.regionalShowdown && !next.regionalShowdown
            ? { ...next, regionalShowdown: prev.regionalShowdown }
            : next;
        onGlyphLoaded?.(fullGlyph);
      }
      const byIdMeta = metaRes?.byId?.[id] as GlyphMeta | undefined;
      if (byIdMeta && wantsMeta) hydratedMeta = byIdMeta;
      const metaAtlas = metaRes?.atlas?.[id] as AtlasEntry | undefined;
      if (metaAtlas && wantsMeta) hydratedAtlas = metaAtlas;
      const list = metaRes?.readingsById?.[id];
      if (Array.isArray(list)) readings = list as RegionalReading[];
      const relList = metaRes?.relatedById?.[id];
      if (Array.isArray(relList)) related = relList as GlyphMeta[];
      if (metaRes?.relatedAtlas && typeof metaRes.relatedAtlas === 'object') {
        const incoming = metaRes.relatedAtlas as Record<string, AtlasEntry>;
        fetchedRelatedAtlas = incoming;
        onAtlasMerge?.(incoming);
      }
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
  aria-label={`Character ${resolvedMeta.char}`}
  tabindex="-1"
  style="z-index:80;"
>
  <!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
  <div class="modal-sheet" onclick={(e) => e.stopPropagation()}>
    <div class="modal-header">
      <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
        <div class="modal-header-char-link">
          <span style="font-family:var(--font-cjk);font-size:30px;font-weight:600;line-height:1;">
            {resolvedMeta.char}
          </span>
          <span style="font-size:15px;letter-spacing:1px;">{resolvedMeta.flags}</span>
        </div>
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
        <a
          href={viewPageHref}
          class="btn-ghost"
          id="modal-view-page-btn"
          style="padding:6px 12px;font-size:13px;border-radius:999px;white-space:nowrap;text-decoration:none;"
          onclick={() => onClose()}
        >
          <Icon name="arrow-up-right" size={14} />
          <span>{viewPageLabel}</span>
        </a>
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

    <div class="modal-body" bind:this={modalBodyEl}>
      <CharDetailPanel
        {lang}
        {dict}
        glyphMeta={resolvedMeta}
        glyphDetail={fullGlyph}
        atlasEntry={resolvedAtlasEntry}
        regionalReadings={readings}
        loading={loadingFull}
        {selectedRegion}
        showInlineDrawButton={false}
        externalQuickDrawOpen={quickDrawOpen}
        onQuickDrawChange={(open) => (quickDrawOpen = open)}
        {onSelectRegion}
        onGlyphUpdated={handleGlyphUpdated}
      />

      <RelatedCharactersGrid
        {dict}
        {related}
        relatedAtlas={mergedRelatedAtlas}
        compact
        onSelect={onSelectGlyph}
      />
    </div>
  </div>
</div>
