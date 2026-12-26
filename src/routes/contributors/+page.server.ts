import type { PageServerLoad } from './$types';
import { fetchContributorsPage, fetchHistoryPage } from '$lib/server/upstream';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const [history, contributorsPage, parentData] = await Promise.all([
    fetchHistoryPage(locals.upstreamOrigin, null, locals.db, locals.ctx, locals.phraseDb),
    fetchContributorsPage(locals.upstreamOrigin, null, locals.db, locals.ctx),
    parent(),
  ]);
  const glyphIds = Array.from(
    new Set(history.runs.flatMap((r) => (r.items || []).map((it) => it.glyphId)))
  );
  const { byId } = lookupMetaMap(glyphIds, []);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;

  return {
    runs: history.runs,
    runsNextCursor: history.nextCursor,
    runsHasMore: history.hasMore,
    metaById: byId,
    contributors: contributorsPage.contributors,
    totalContributors: contributorsPage.totalContributors,
    contributorsNextCursor: contributorsPage.nextCursor,
    contributorsHasMore: contributorsPage.hasMore,
    serverNowMs: Date.now(),
    seo: buildStaticPageSeo(origin, '/contributors', parentData.stats),
  };
};
