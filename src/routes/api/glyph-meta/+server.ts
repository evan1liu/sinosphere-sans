import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { fetchAtlasBatch, getRequestBootstrap } from '$lib/server/upstream';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { AtlasEntry, RegionalReading } from '$lib/types';

export const GET: RequestHandler = async ({ url, locals }) => {
  const rawIds = (url.searchParams.get('ids') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rawChars = Array.from(url.searchParams.get('chars') || '').filter((c) => c.trim().length > 0);
  const includeReadings = url.searchParams.get('readings') === '1';
  const includeAtlas = url.searchParams.get('atlas') === '1';

  const { byId, byChar, fullById } = lookupMetaMap(rawIds, rawChars);
  const readingsById: Record<string, RegionalReading[]> = {};
  if (includeReadings) {
    for (const [id, fullMeta] of Object.entries(fullById)) {
      readingsById[id] = getRegionalReadings(fullMeta);
    }
  }

  let atlas: Record<string, AtlasEntry> = {};
  let incompleteAtlas = false;
  if (includeAtlas) {
    const ids = Object.keys(byId);
    if (ids.length > 0) {
      const bootstrap = await getRequestBootstrap(locals);
      const missing: string[] = [];
      for (const id of ids) {
        const hit = bootstrap.atlas?.[id];
        const count = bootstrap.counts?.[id] ?? hit?.n ?? 0;
        if (hit?.s?.length) {
          const merged = mergeAtlasEntry(count > 0 ? { n: count } : undefined, hit);
          if (merged) atlas[id] = merged;
        } else if (count > 0) {
          missing.push(id);
        }
      }
      if (missing.length > 0) {
        const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missing, locals.db, locals.ctx);
        for (const [id, entry] of Object.entries(fetched)) {
          if (entry?.s?.length) {
            const count = bootstrap.counts?.[id] ?? 0;
            const merged = mergeAtlasEntry(atlas[id] ?? (count > 0 ? { n: count } : undefined), entry);
            if (merged) atlas[id] = merged;
          }
        }
        incompleteAtlas = missing.some((id) => !atlas[id]?.s?.length);
      }
    }
  }

  return json(
    {
      ok: true,
      byId,
      byChar,
      ...(includeReadings ? { readingsById } : {}),
      ...(includeAtlas ? { atlas } : {}),
    },
    {
      headers: {
        'Cache-Control': incompleteAtlas ? 'no-store' : 'private, no-cache',
      },
    }
  );
};
