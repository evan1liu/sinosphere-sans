import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { normalizeGroup, queryCatalogPage } from '$lib/server/catalogQuery';
import { getRequestBootstrap } from '$lib/server/upstream';

export const GET: RequestHandler = async ({ url, locals }) => {
  const group = normalizeGroup(url.searchParams.get('group') ?? url.searchParams.get('tab'));
  const q = String(url.searchParams.get('q') || '').trim().slice(0, 64);
  const rawOffset = Number.parseInt(url.searchParams.get('offset') || '0', 10);
  const rawLimit = Number.parseInt(url.searchParams.get('limit') || '72', 10);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(180, rawLimit)) : 72;

  const bootstrap = await getRequestBootstrap(locals);
  const page = await queryCatalogPage(locals.upstreamOrigin, { group, q, offset, limit, bootstrapInput: bootstrap, db: locals.db });
  return json(
    { ok: true, ...page },
    { headers: { 'Cache-Control': 'public, max-age=15, stale-while-revalidate=60' } }
  );
};
