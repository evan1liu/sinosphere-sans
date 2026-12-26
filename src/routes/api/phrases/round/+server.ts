import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { pickGamePhrase, pickPhraseRound } from '$lib/domain/phraseCatalog';
import { fetchPhraseCounts, normalizePhraseRegion } from '$lib/server/phraseStore';

export const GET: RequestHandler = async ({ url, locals }) => {
  const region = normalizePhraseRegion(url.searchParams.get('region'));
  const rawCount = Number(url.searchParams.get('count') || 3);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(12, Math.round(rawCount))) : 3;
  const isGame = url.searchParams.get('game') === '1';
  const seen = (url.searchParams.get('seen') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const { counts, totalPhraseDrawings, kerningCount } = await fetchPhraseCounts(locals.phraseDb);
  const prompts = isGame
    ? [pickGamePhrase(region, counts, seen)]
    : pickPhraseRound(region, count, counts, seen);

  return json(
    {
      ok: true,
      region,
      prompts,
      counts,
      totalPhraseDrawings,
      kerningCount,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
};
