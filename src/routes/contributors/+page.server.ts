import type { PageServerLoad } from './$types';
import { fetchContributorsPage } from '$lib/server/upstream';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const [page, parentData] = await Promise.all([
    fetchContributorsPage(locals.upstreamOrigin, null, locals.db, locals.ctx),
    parent(),
  ]);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;

  return {
    contributors: page.contributors,
    totalContributors: page.totalContributors,
    nextCursor: page.nextCursor,
    hasMore: page.hasMore,
    serverNowMs: Date.now(),
    seo: buildStaticPageSeo(origin, '/contributors', parentData.stats),
  };
};
