import type { PageServerLoad } from './$types';
import { fetchHistoryPage } from '$lib/server/upstream';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const [history, parentData] = await Promise.all([
    fetchHistoryPage(locals.upstreamOrigin, null, locals.db, locals.ctx),
    parent(),
  ]);
  const glyphIds = Array.from(
    new Set(history.runs.flatMap((r) => (r.items || []).map((it) => it.glyphId)))
  );
  const { byId } = lookupMetaMap(glyphIds, []);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;

  return {
    runs: history.runs,
    nextCursor: history.nextCursor,
    hasMore: history.hasMore,
    metaById: byId,
    serverNowMs: Date.now(),
    seo: buildStaticPageSeo(origin, '/history', parentData.stats),
  };
};
