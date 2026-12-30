import type { PageServerLoad } from './$types';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

/**
 * Bare `/letter` redirects on the client to `/my-font?tab=letter` while preserving legacy
 * `#letter=...` hash-encoded shared letters (URL hashes are never sent to the server).
 */
export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const parentData = await parent();
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const baseSeo = buildStaticPageSeo(origin, '/letter', parentData.stats);
  if (!locals.myFontEnabled) {
    return {
      seo: baseSeo,
      redirectTarget: null as string | null,
    };
  }
  return {
    seo: {
      ...baseSeo,
      canonical: `${origin}/my-font`,
    },
    redirectTarget: '/my-font?tab=letter' as string | null,
  };
};
