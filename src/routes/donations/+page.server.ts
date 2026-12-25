import type { PageServerLoad } from './$types';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { detectDonationCurrency } from '$lib/domain/donations';

export const load: PageServerLoad = async ({ url, request, locals, platform, parent }) => {
  const parentData = await parent();
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const cfCountry = (platform?.cf as { country?: string } | undefined)?.country
    || (request as Request & { cf?: { country?: string } }).cf?.country
    || request.headers.get('cf-ipcountry') || '';
  return {
    seo: buildStaticPageSeo(origin, '/donations', parentData.stats),
    detectedCountry: cfCountry,
    detectedCurrency: detectDonationCurrency(cfCountry, locals.lang),
    customCheckoutEnabled: Boolean((platform?.env?.STRIPE_SECRET_KEY || platform?.env?.STRIPE_RESTRICTED_KEY || '').trim()),
    thanks: url.searchParams.get('thanks') === '1',
  };
};
