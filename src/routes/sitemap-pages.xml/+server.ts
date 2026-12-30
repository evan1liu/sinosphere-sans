import type { RequestHandler } from './$types';
import { buildCoreSitemapXml } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return new Response(buildCoreSitemapXml(origin, { includeMyFont: locals.myFontEnabled }), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
