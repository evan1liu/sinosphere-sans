import type { PageServerLoad } from './$types';
import { CANONICAL_ORIGIN, TOTAL_CATALOG_COUNT } from '$lib/constants';
import { buildBrowseIndexSeo } from '$lib/server/seo';
import { getBrowseCollectionSummaries } from '$lib/server/sitemapCatalog';
import { getRequestBootstrap } from '$lib/server/upstream';

export const load: PageServerLoad = async ({ url, locals }) => {
  const bootstrap = await getRequestBootstrap(locals);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const summaries = getBrowseCollectionSummaries(locals.lang, bootstrap.counts || {});
  const seo = buildBrowseIndexSeo(origin, bootstrap.stats);

  return {
    summaries,
    totalCatalogCount: TOTAL_CATALOG_COUNT,
    uniqueDrawn: Number(bootstrap.stats?.uniqueDrawn) || 0,
    seo,
  };
};
