import type { PageServerLoad } from './$types';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const parentData = await parent();
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return {
    seo: buildStaticPageSeo(origin, '/donations', parentData.stats),
  };
};
