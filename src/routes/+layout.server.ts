import type { LayoutServerLoad } from './$types';
import { getDictionary } from '$lib/server/i18n';
import { getRequestBootstrap, fetchAtlasBatch } from '$lib/server/upstream';
import { LOGO_CHARS } from '$lib/constants';
import type { AtlasEntry } from '$lib/types';

export const load: LayoutServerLoad = async ({ locals }) => {
  const bootstrap = await getRequestBootstrap(locals);
  const logoAtlas: Record<string, AtlasEntry> = {};
  const missingLogoIds: string[] = [];

  for (const { id } of LOGO_CHARS) {
    const entry = bootstrap.atlas?.[id];
    if (entry?.s?.length) {
      logoAtlas[id] = entry;
    } else if ((bootstrap.counts?.[id] || 0) > 0) {
      missingLogoIds.push(id);
    }
  }

  if (missingLogoIds.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missingLogoIds, locals.db, locals.ctx);
    for (const [id, entry] of Object.entries(fetched)) {
      if (entry?.s?.length) logoAtlas[id] = entry;
    }
  }

  return {
    lang: locals.lang,
    dict: getDictionary(locals.lang),
    stats: bootstrap.stats,
    logoAtlas,
    isProductionHost: locals.isProductionHost,
  };
};
