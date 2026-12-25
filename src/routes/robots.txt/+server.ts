import type { RequestHandler } from './$types';
import { buildRobotsTxt } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return new Response(buildRobotsTxt(origin), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
};
