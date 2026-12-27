<script module lang="ts">
  import type { AtlasEntry, GlyphDetail, GlyphMeta, RegionalReading } from '$lib/types';

  export interface GlyphMetaApiResponse {
    ok?: boolean;
    byId?: Record<string, GlyphMeta>;
    atlas?: Record<string, AtlasEntry>;
    readingsById?: Record<string, RegionalReading[]>;
    relatedById?: Record<string, GlyphMeta[]>;
    relatedAtlas?: Record<string, AtlasEntry>;
  }

  interface CacheEntry<T> {
    data: T;
    expiresAt: number;
  }

  interface SharedModalCacheStore {
    glyphs: Map<string, CacheEntry<GlyphDetail>>;
    glyphInFlight: Map<string, Promise<GlyphDetail | null>>;
    metas: Map<string, CacheEntry<GlyphMetaApiResponse>>;
    metaInFlight: Map<string, Promise<GlyphMetaApiResponse | null>>;
  }

  const MODAL_CACHE_KEY = '__sinosphereModalCacheV1';
  const MODAL_CACHE_TTL_MS = 60_000;
  const MODAL_CACHE_MAX_ENTRIES = 64;

  function getModalCacheStore(): SharedModalCacheStore {
    const g = globalThis as Record<string, unknown>;
    let store = g[MODAL_CACHE_KEY] as SharedModalCacheStore | undefined;
    if (!store) {
      store = {
        glyphs: new Map(),
        glyphInFlight: new Map(),
        metas: new Map(),
        metaInFlight: new Map(),
      };
      g[MODAL_CACHE_KEY] = store;
    }
    return store;
  }

  function lruSet<T>(map: Map<string, CacheEntry<T>>, key: string, data: T, now: number): void {
    if (map.size >= MODAL_CACHE_MAX_ENTRIES && !map.has(key)) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
    map.delete(key);
    map.set(key, { data, expiresAt: now + MODAL_CACHE_TTL_MS });
  }

  function lruGet<T>(map: Map<string, CacheEntry<T>>, key: string, now: number): T | null {
    const hit = map.get(key);
    if (!hit) return null;
    if (now >= hit.expiresAt) {
      map.delete(key);
      return null;
    }
    // Refresh recency for LRU eviction
    map.delete(key);
    map.set(key, hit);
    return hit.data;
  }

  const metaCacheKey = (id: string, wantsMeta: boolean): string => `${id}|${wantsMeta ? 1 : 0}`;

  export function getCachedGlyphDetail(id: string, now = Date.now()): GlyphDetail | null {
    return lruGet(getModalCacheStore().glyphs, id, now);
  }

  export function setCachedGlyphDetail(id: string, glyph: GlyphDetail, now = Date.now()): void {
    lruSet(getModalCacheStore().glyphs, id, glyph, now);
  }

  export function getCachedGlyphMeta(id: string, wantsMeta = false, now = Date.now()): GlyphMetaApiResponse | null {
    const { metas } = getModalCacheStore();
    return (
      lruGet(metas, metaCacheKey(id, wantsMeta), now) ??
      (!wantsMeta ? lruGet(metas, metaCacheKey(id, true), now) : null)
    );
  }

  export function setCachedGlyphMeta(
    id: string,
    wantsMeta: boolean,
    meta: GlyphMetaApiResponse,
    now = Date.now()
  ): void {
    lruSet(getModalCacheStore().metas, metaCacheKey(id, wantsMeta), meta, now);
  }

  export function invalidateGlyphModalCache(id: string): void {
    const store = getModalCacheStore();
    store.glyphs.delete(id);
    store.glyphInFlight.delete(id);
  }

  export function fetchGlyphDetailCached(
    id: string,
    opts: { bypassCache?: boolean; fetchImpl?: typeof fetch; now?: number } = {}
  ): Promise<GlyphDetail | null> {
    const store = getModalCacheStore();
    const doFetch = opts.fetchImpl ?? fetch;
    const now = opts.now ?? Date.now();

    if (opts.bypassCache) {
      invalidateGlyphModalCache(id);
    } else {
      const cached = getCachedGlyphDetail(id, now);
      if (cached) return Promise.resolve(cached);
      const pending = store.glyphInFlight.get(id);
      if (pending) return pending;
    }

    const req = doFetch(
      `/api/glyphs/${encodeURIComponent(id)}`,
      opts.bypassCache ? { cache: 'no-store' } : undefined
    )
      .then((r) => r.json() as Promise<{ ok?: boolean; glyph?: GlyphDetail }>)
      .then((res) => {
        if (res?.ok && res.glyph) {
          setCachedGlyphDetail(id, res.glyph, Date.now());
          return res.glyph;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        if (store.glyphInFlight.get(id) === req) store.glyphInFlight.delete(id);
      });

    store.glyphInFlight.set(id, req);
    return req;
  }

  export function fetchGlyphMetaCached(
    id: string,
    opts: { wantsMeta?: boolean; fetchImpl?: typeof fetch; now?: number } = {}
  ): Promise<GlyphMetaApiResponse | null> {
    const wantsMeta = Boolean(opts.wantsMeta);
    const store = getModalCacheStore();
    const doFetch = opts.fetchImpl ?? fetch;
    const now = opts.now ?? Date.now();
    const key = metaCacheKey(id, wantsMeta);

    const cached = getCachedGlyphMeta(id, wantsMeta, now);
    if (cached) return Promise.resolve(cached);

    const pending =
      store.metaInFlight.get(key) ?? (!wantsMeta ? store.metaInFlight.get(metaCacheKey(id, true)) : undefined);
    if (pending) return pending;

    const req = doFetch(
      `/api/glyph-meta?ids=${encodeURIComponent(id)}&readings=1&related=1${wantsMeta ? '&atlas=1' : ''}`
    )
      .then((r) => r.json() as Promise<GlyphMetaApiResponse>)
      .then((res) => {
        if (res?.ok) {
          setCachedGlyphMeta(id, wantsMeta, res, Date.now());
          return res;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        if (store.metaInFlight.get(key) === req) store.metaInFlight.delete(key);
      });

    store.metaInFlight.set(key, req);
    return req;
  }

  export function resetGlyphModalCacheForTest(): void {
    const store = getModalCacheStore();
    store.glyphs.clear();
    store.glyphInFlight.clear();
    store.metas.clear();
    store.metaInFlight.clear();
  }
</script>

<script lang="ts">
  import { untrack } from 'svelte';
  import { t, type Dict } from '$lib/i18n';
  import { trackEvent } from '$lib/utils/telemetry';
  import { getAppState } from '$lib/state/appState.svelte';
  import type { LangCode } from '$lib/types';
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

  function applyMetaResponse(id: string, metaRes: GlyphMetaApiResponse | null, wantsMeta: boolean): void {
    if (!metaRes) return;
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
  }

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
    if (isInitialHit && initialGlyphDetail) {
      setCachedGlyphDetail(id, initialGlyphDetail);
    }
    if (isInitialHit && initialRelated.length > 0) {
      fullGlyph = initialGlyphDetail;
      readings = initialReadings;
      related = initialRelated;
      loadingFull = false;
      return;
    }

    let cancelled = false;
    const wantsMeta = needsMetaHydration(untrack(() => glyphMeta));
    const cachedGlyph = nonce === 0 ? (isInitialHit ? initialGlyphDetail : getCachedGlyphDetail(id)) : null;
    const cachedMeta = nonce === 0 ? getCachedGlyphMeta(id, wantsMeta) : null;

    if (nonce === 0) {
      fullGlyph = cachedGlyph;
      if (cachedMeta) {
        applyMetaResponse(id, cachedMeta, wantsMeta);
      } else {
        readings = isInitialHit ? initialReadings : [];
        related = isInitialHit ? initialRelated : [];
        fetchedRelatedAtlas = {};
      }
      trackEvent('modal_open', { dim: 'glyph_studio', lang });
    }
    loadingFull = !cachedGlyph;

    if (cachedGlyph && !isInitialHit) {
      onGlyphLoaded?.(cachedGlyph);
    }

    // Decoupled fetches: Stroke Order & hero populate as soon as /api/glyphs/{id} resolves;
    // readings & related characters hydrate independently without ever blocking loadingFull.
    if (!cachedGlyph) {
      void fetchGlyphDetailCached(id, { bypassCache: nonce > 0 }).then((next) => {
        if (cancelled) return;
        if (next) {
          const prev = untrack(() => fullGlyph);
          fullGlyph =
            prev?.glyphId === next.glyphId && prev.regionalShowdown && !next.regionalShowdown
              ? { ...next, regionalShowdown: prev.regionalShowdown }
              : next;
          onGlyphLoaded?.(fullGlyph);
        }
        loadingFull = false;
      });
    }

    if (nonce === 0 && !cachedMeta) {
      void fetchGlyphMetaCached(id, { wantsMeta }).then((metaRes) => {
        if (cancelled) return;
        applyMetaResponse(id, metaRes, wantsMeta);
      });
    }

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
    if (needsReload) {
      invalidateGlyphModalCache(nextGlyph.glyphId);
    } else {
      setCachedGlyphDetail(nextGlyph.glyphId, nextGlyph);
    }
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
