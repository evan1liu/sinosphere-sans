import type { RequestHandler } from './$types';
import { buildLlmsTxt } from '$lib/server/seo';
import { fetchBootstrapCached } from '$lib/server/upstream';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const bootstrap = await fetchBootstrapCached(locals.upstreamOrigin, locals.db, locals.ctx, locals.bucket);
  return new Response(buildLlmsTxt(origin, bootstrap.stats), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=600, stale-while-revalidate=3000',
    },
  });
};
