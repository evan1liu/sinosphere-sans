import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { fetchContributorRunsPage } from '$lib/server/upstream';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { buildContributorSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ params, url, locals, setHeaders }) => {
  const ownerId = decodeURIComponent(params.id || '').trim();
  if (!ownerId || ownerId.length > 64 || ownerId.includes('/')) {
    throw error(404, 'Contributor not found');
  }

  const res = await fetchContributorRunsPage(locals.upstreamOrigin, ownerId, null, locals.db, locals.phraseDb);
  if (res.status >= 500) {
    setHeaders({ 'Retry-After': '10', 'Cache-Control': 'no-store' });
    throw error(503, 'Contributor data temporarily unavailable');
  }
  if (!res.payload || !res.payload.contributor) {
    throw error(404, 'Contributor not found');
  }

  const glyphIds = Array.from(
    new Set(res.payload.runs.flatMap((r) => (r.items || []).map((it) => it.glyphId)))
  );
  const { byId } = lookupMetaMap(glyphIds, []);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const label = res.payload.contributor.displayName || ownerId;

  return {
    ownerId,
    contributor: res.payload.contributor,
    runs: res.payload.runs,
    nextCursor: res.payload.nextCursor,
    hasMore: res.payload.hasMore,
    metaById: byId,
    serverNowMs: Date.now(),
    seo: buildContributorSeo(origin, ownerId, label, res.payload.contributor.drawingCount),
  };
};
