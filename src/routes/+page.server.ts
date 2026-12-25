import type { PageServerLoad } from './$types';
import { fetchGlyphDetail, getRequestBootstrap } from '$lib/server/upstream';
import { clampSearchQuery, compactMeta, normalizeGroup, queryCatalogPage, resolveGlyphParam } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { buildCharSeo, buildHomeSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN, VALID_SHOWDOWN_REGIONS } from '$lib/constants';
import { normalizeHistoricalScript } from '$lib/domain/catalogRanges';
import { CATALOG_INITIAL_LIMIT } from '$lib/utils/matrixScroll';
import type { GlyphDetail, GlyphMeta, RegionalReading } from '$lib/types';

export const load: PageServerLoad = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const activeGroup = normalizeGroup(url.searchParams.get('group') ?? url.searchParams.get('tab'));
  const activeScript = normalizeHistoricalScript(url.searchParams.get('script'));
  const searchQuery = clampSearchQuery(url.searchParams.get('q'));
  const rawChar = (url.searchParams.get('char') || url.searchParams.get('g') || '').trim();
  const rawRegion = String(url.searchParams.get('region') || '').trim().toLowerCase();

  const bootstrap = await getRequestBootstrap(locals);
  const initialPage = await queryCatalogPage(locals.upstreamOrigin, {
    group: activeGroup,
    script: activeScript,
    q: searchQuery,
    offset: 0,
    limit: CATALOG_INITIAL_LIMIT,
    bootstrapInput: bootstrap,
    db: locals.db,
    ctx: locals.ctx,
    bucket: locals.bucket,
  });

  // Support legacy /?char=... directly in SSR HTML on byte 1!
  let modalGlyph: GlyphMeta | null = null;
  let modalDetail: GlyphDetail | null = null;
  let modalReadings: RegionalReading[] = [];
  let modalRegion: string | null = null;

  if (rawChar) {
    const resolved = resolveGlyphParam(rawChar);
    if (resolved) {
      modalGlyph = compactMeta(resolved);
      modalReadings = getRegionalReadings(resolved);
      modalRegion = VALID_SHOWDOWN_REGIONS.has(rawRegion) ? rawRegion : null;
      const detailRes = await fetchGlyphDetail(locals.upstreamOrigin, resolved.id, locals.db, locals.ctx);
      modalDetail = detailRes.glyph;
    }
  }

  const homeSeo = buildHomeSeo(origin, bootstrap.stats);
  const seo = modalGlyph
    ? buildCharSeo(origin, modalGlyph, modalDetail, modalReadings)
    : homeSeo;

  return {
    activeGroup,
    activeScript,
    searchQuery,
    items: initialPage.items,
    atlas: initialPage.atlas,
    total: initialPage.total,
    hasMore: initialPage.hasMore,
    recentFeed: bootstrap.recentFeed || [],
    modalGlyph,
    modalDetail,
    modalReadings,
    modalRegion,
    homeTitle: homeSeo.title,
    seo,
  };
};
