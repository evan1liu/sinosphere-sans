import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clampSearchQuery, normalizeGroup, queryCatalogPage } from '$lib/server/catalogQuery';
import { normalizeHistoricalScript } from '$lib/domain/catalogRanges';
import { getRequestBootstrap } from '$lib/server/upstream';
import { cachedJson } from '$lib/server/api/routerCache';
import { CATALOG_INITIAL_LIMIT, CATALOG_PAGE_MAX_LIMIT } from '$lib/utils/matrixScroll';

export const GET: RequestHandler = async ({ url, locals }) => {
  const group = normalizeGroup(url.searchParams.get('group') ?? url.searchParams.get('tab'));
  const script = normalizeHistoricalScript(url.searchParams.get('script'));
  const q = clampSearchQuery(url.searchParams.get('q'));
  const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
  const rawLimit = Number.parseInt(url.searchParams.get('limit') || String(CATALOG_INITIAL_LIMIT), 10);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(CATALOG_PAGE_MAX_LIMIT, rawLimit))
    : CATALOG_INITIAL_LIMIT;

  const compute = async () => {
    const bootstrap = await getRequestBootstrap(locals);
    const page = await queryCatalogPage(locals.upstreamOrigin, {
      group, script, q, offset, limit, bootstrapInput: bootstrap, db: locals.db, ctx: locals.ctx, bucket: locals.bucket,
    });
    return { ok: true, ...page };
  };

  if (locals.db) {
    const scriptPart = group === 'historical' ? `&script=${script}` : '';
    const cachePath = `/api/catalog-page?group=${group}${scriptPart}&q=${encodeURIComponent(q)}&offset=${offset}&limit=${limit}`;
    return await cachedJson(
      cachePath,
      {
        isoTtlMs: q ? 15000 : 30000,
        edgeTtlSec: q ? 20 : 60,
        swrSec: 300,
        shouldCache: (val) => !(val as { incomplete?: boolean } | null)?.incomplete,
      },
      locals.ctx,
      compute
    );
  }

  const payload = await compute();
  return json(payload, {
    headers: {
      'Cache-Control': payload.incomplete ? 'no-store' : 'private, no-cache',
    },
  });
};
