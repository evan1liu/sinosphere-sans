import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { fetchAtlasBatch, getRequestBootstrap } from '$lib/server/upstream';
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
        if (hit?.s?.length) {
          atlas[id] = hit;
        } else if ((bootstrap.counts?.[id] || 0) > 0) {
          missing.push(id);
        }
      }
      if (missing.length > 0) {
        const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missing, locals.db, locals.ctx);
        atlas = { ...atlas, ...fetched };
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
        'Cache-Control': incompleteAtlas ? 'no-store' : 'public, max-age=30, stale-while-revalidate=120',
      },
    }
  );
};
