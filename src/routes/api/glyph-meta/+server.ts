import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getRelatedGlyphs, lookupMetaMap } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { fetchAtlasBatch, getRequestBootstrap } from '$lib/server/upstream';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { AtlasEntry, GlyphMeta, RegionalReading } from '$lib/types';

export const GET: RequestHandler = async ({ url, locals }) => {
  const rawIds = (url.searchParams.get('ids') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const rawChars = Array.from(url.searchParams.get('chars') || '').filter((c) => c.trim().length > 0);
  const includeReadings = url.searchParams.get('readings') === '1';
  const includeAtlas = url.searchParams.get('atlas') === '1';
  const includeRelated = url.searchParams.get('related') === '1';

  const { byId, byChar, fullById } = lookupMetaMap(rawIds, rawChars);
  const readingsById: Record<string, RegionalReading[]> = {};
  if (includeReadings) {
    for (const [id, fullMeta] of Object.entries(fullById)) {
      readingsById[id] = getRegionalReadings(fullMeta);
    }
  }

  let atlas: Record<string, AtlasEntry> = {};
  const relatedById: Record<string, GlyphMeta[]> = {};
  const relatedAtlas: Record<string, AtlasEntry> = {};
  let incompleteAtlas = false;

  if (includeAtlas || includeRelated) {
    const requestedIds = Object.keys(byId);
    const hasWork = requestedIds.length > 0;
    if (hasWork) {
      const bootstrap = await getRequestBootstrap(locals);
      const counts = bootstrap.counts || {};
      const relatedIds = new Set<string>();

      if (includeRelated) {
        // Compute up to 12 semantic/structural neighbors per requested glyph (cap to 8 glyphs per request)
        for (const [id, fullMeta] of Object.entries(fullById).slice(0, 8)) {
          const rels = getRelatedGlyphs(fullMeta, counts, 12);
          relatedById[id] = rels;
          for (const rel of rels) relatedIds.add(rel.id);
        }
      }

      const targetIds = new Set<string>();
      if (includeAtlas) for (const id of requestedIds) targetIds.add(id);
      for (const id of relatedIds) targetIds.add(id);

      const resolvedAtlas: Record<string, AtlasEntry> = {};
      const missing: string[] = [];
      for (const id of targetIds) {
        const hit = bootstrap.atlas?.[id];
        const count = counts[id] ?? hit?.n ?? 0;
        if (hit?.s?.length) {
          const merged = mergeAtlasEntry(count > 0 ? { n: count } : undefined, hit);
          if (merged) resolvedAtlas[id] = merged;
        } else if (count > 0) {
          resolvedAtlas[id] = { n: count };
          missing.push(id);
        }
      }

      if (missing.length > 0) {
        const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missing, locals.db, locals.ctx);
        for (const [id, entry] of Object.entries(fetched)) {
          if (entry?.s?.length) {
            const count = counts[id] ?? 0;
            const merged = mergeAtlasEntry(resolvedAtlas[id] ?? (count > 0 ? { n: count } : undefined), entry);
            if (merged) resolvedAtlas[id] = merged;
          }
        }
        incompleteAtlas = missing.some((id) => !resolvedAtlas[id]?.s?.length);
      }

      if (includeAtlas) {
        for (const id of requestedIds) {
          if (resolvedAtlas[id]) atlas[id] = resolvedAtlas[id];
        }
      }
      if (includeRelated) {
        for (const id of relatedIds) {
          if (resolvedAtlas[id]) relatedAtlas[id] = resolvedAtlas[id];
        }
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
      ...(includeRelated ? { relatedById, relatedAtlas } : {}),
    },
    {
      headers: {
        'Cache-Control': incompleteAtlas ? 'no-store' : 'private, no-cache',
      },
    }
  );
};
