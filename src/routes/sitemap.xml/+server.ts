import type { RequestHandler } from './$types';
import { buildSitemapIndexXml } from '$lib/server/seo';
import { fetchBootstrapCached } from '$lib/server/upstream';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const bootstrap = await fetchBootstrapCached(locals.upstreamOrigin, locals.db, locals.ctx, locals.bucket);
  const uniqueDrawn =
    Number(bootstrap.stats?.uniqueDrawn) || Object.keys(bootstrap.counts || {}).length;
  return new Response(buildSitemapIndexXml(origin, uniqueDrawn), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=600, stale-while-revalidate=3000',
    },
  });
};
