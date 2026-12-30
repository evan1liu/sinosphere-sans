import type { LayoutServerLoad } from './$types';
import { getDictionary } from '$lib/server/i18n';
import { EMPTY_BOOTSTRAP, getRequestBootstrap, fetchAtlasBatch } from '$lib/server/upstream';
import { LOGO_CHARS } from '$lib/constants';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { AtlasEntry, BootstrapPayload } from '$lib/types';

export const load: LayoutServerLoad = async ({ locals }) => {
  let bootstrap: BootstrapPayload = EMPTY_BOOTSTRAP;
  try {
    const resolved = await getRequestBootstrap(locals);
    if (resolved?.stats) bootstrap = resolved;
  } catch (err) {
    console.error('Layout bootstrap load failed; degrading gracefully:', (err as Error)?.message || err);
  }

  const logoAtlas: Record<string, AtlasEntry> = {};
  const missingLogoIds: string[] = [];

  for (const { id } of LOGO_CHARS) {
    const entry = bootstrap.atlas?.[id];
    const count = bootstrap.counts?.[id] ?? entry?.n ?? 0;
    if (entry?.s?.length) {
      const merged = mergeAtlasEntry(count > 0 ? { n: count } : undefined, entry);
      if (merged) logoAtlas[id] = merged;
    } else if (count > 0) {
      missingLogoIds.push(id);
    }
  }

  if (missingLogoIds.length > 0) {
    try {
      const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missingLogoIds, locals.db, locals.ctx);
      for (const [id, entry] of Object.entries(fetched || {})) {
        if (entry?.s?.length) {
          const count = bootstrap.counts?.[id] ?? 0;
          const merged = mergeAtlasEntry(logoAtlas[id] ?? (count > 0 ? { n: count } : undefined), entry);
          if (merged) logoAtlas[id] = merged;
        }
      }
    } catch (err) {
      console.error('Layout logo atlas load failed; degrading gracefully:', (err as Error)?.message || err);
    }
  }

  return {
    lang: locals.lang,
    dict: getDictionary(locals.lang),
    stats: bootstrap.stats,
    logoAtlas,
    isProductionHost: locals.isProductionHost,
    myFontEnabled: Boolean(locals.myFontEnabled),
  };
};
