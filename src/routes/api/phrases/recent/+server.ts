import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
  fetchEmpiricalKerning,
  fetchPhraseCounts,
  fetchRecentPhrases,
  fetchSingleCharCrowdData,
} from '$lib/server/phraseStore';

export const GET: RequestHandler = async ({ url, locals }) => {
  const phrase = (url.searchParams.get('phrase') || '').trim();
  const region = (url.searchParams.get('region') || '').trim().toLowerCase();
  const rawDir = (url.searchParams.get('dir') || '').trim().toLowerCase();
  const dirFilter = rawDir === 'h' || rawDir === 'v' ? rawDir : undefined;
  const rawLimit = Number(url.searchParams.get('limit') || 24);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(60, Math.round(rawLimit))) : 24;

  const [items, { totalPhraseDrawings }, { list: kerningPairs }] = await Promise.all([
    fetchRecentPhrases(locals.phraseDb, {
      phrase: phrase || undefined,
      region: region || undefined,
      dir: dirFilter,
      limit,
    }),
    fetchPhraseCounts(locals.phraseDb),
    fetchEmpiricalKerning(locals.phraseDb, dirFilter === 'v' ? 'v' : 'h'),
  ]);

  const charSource = phrase || items[0]?.phrase || '';
  const targetChars = Array.from(charSource).filter((ch) => !/\s/.test(ch));
  const { singleCharAtlas, singleCharMeta } = await fetchSingleCharCrowdData(locals, targetChars);

  return json(
    {
      ok: true,
      items,
      totalPhraseDrawings,
      kerningPairs,
      singleCharAtlas,
      singleCharMeta,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
};
