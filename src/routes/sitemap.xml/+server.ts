import type { RequestHandler } from './$types';
import { buildSitemapIndexXml } from '$lib/server/seo';
import { TOTAL_CATALOG_COUNT } from '$lib/server/catalog';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return new Response(buildSitemapIndexXml(origin, TOTAL_CATALOG_COUNT), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=600, stale-while-revalidate=3000',
    },
  });
};
