import type { PageServerLoad } from './$types';
import { buildHomeSeo } from '$lib/server/seo';
import { getDictionary } from '$lib/server/i18n';
import { CANONICAL_ORIGIN, SITE_NAME } from '$lib/constants';
import { VALID_HISTORICAL_SCRIPTS, type HistoricalScriptId } from '$lib/domain/catalogRanges';

/** Dedicated `/play` game page (`?script=<historicalScriptId>` optional; replays decode client-side). */
export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const parentData = await parent();
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const rawScript = String(url.searchParams.get('script') || '').trim().toLowerCase();
  const script = VALID_HISTORICAL_SCRIPTS.has(rawScript) ? (rawScript as HistoricalScriptId) : null;
  const dict = getDictionary(locals.lang);
  const home = buildHomeSeo(origin, parentData.stats);
  const base = origin.replace(/\/+$/, '');
  return {
    script,
    seo: {
      ...home,
      title: `${dict.startDrawing || 'Start Drawing'} — ${SITE_NAME}`,
      canonical: `${base}/play`,
      jsonLdScript: '',
    },
  };
};
