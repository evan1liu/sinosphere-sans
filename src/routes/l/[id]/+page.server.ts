import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { fetchAtlasBatch, fetchLetterById, getRequestBootstrap } from '$lib/server/upstream';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { buildLetterSeo } from '$lib/server/seo';
import { collectLookupChars } from '$lib/utils/letterShare';
import { CANONICAL_ORIGIN } from '$lib/constants';
import type { AtlasEntry } from '$lib/types';

export const load: PageServerLoad = async ({ params, url, locals, setHeaders }) => {
  const id = String(params.id || '').trim().toLowerCase();
  if (!/^[a-z0-9]{6,16}$/.test(id)) {
    throw error(404, 'Letter not found');
  }

  const res = await fetchLetterById(locals.upstreamOrigin, id, locals.db);
  if (res.status >= 500) {
    setHeaders({ 'Retry-After': '10', 'Cache-Control': 'no-store' });
    throw error(503, 'Letter temporarily unavailable');
  }
  if (!res.letter) {
    throw error(404, 'Letter not found');
  }

  const chars = collectLookupChars(res.letter.text);
  const { byId, byChar } = lookupMetaMap([], chars);
  const bootstrap = await getRequestBootstrap(locals);
  const initialAtlas: Record<string, AtlasEntry> = {};
  const missingIds: string[] = [];

  for (const glyphId of Object.keys(byId)) {
    const hit = bootstrap.atlas?.[glyphId];
    if (hit?.s?.length) initialAtlas[glyphId] = hit;
    else if ((bootstrap.counts?.[glyphId] || 0) > 0) missingIds.push(glyphId);
  }
  if (missingIds.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missingIds, locals.db, locals.ctx);
    Object.assign(initialAtlas, fetched);
  }

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const seo = buildLetterSeo(origin, id, res.letter);

  return {
    letter: res.letter,
    initialMetaByChar: byChar,
    initialAtlas,
    seo,
  };
};
