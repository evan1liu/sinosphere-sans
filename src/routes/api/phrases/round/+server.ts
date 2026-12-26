import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchPhraseCounts, getPhraseCorpusStats, normalizePhraseRegion, sampleEverydayPhrases } from '$lib/server/phraseStore';

const parseCsv = (raw: string | null): string[] => (raw || '').split(',').map((s) => s.trim()).filter(Boolean);

export const GET: RequestHandler = async ({ url, locals }) => {
  const region = normalizePhraseRegion(url.searchParams.get('region'));
  const rawCount = Number(url.searchParams.get('count') || 12);
  const count = Number.isFinite(rawCount) ? Math.max(1, Math.min(24, Math.round(rawCount))) : 12;
  const isGame = url.searchParams.get('game') === '1';
  const seen = parseCsv(url.searchParams.get('seen'));
  const excludeChars = parseCsv(url.searchParams.get('exclude'));

  const { counts, bigramCounts, totalPhraseDrawings, kerningCount } = await fetchPhraseCounts(locals.phraseDb);
  const prompts = sampleEverydayPhrases({
    region, count: isGame ? Math.min(4, count) : count, countsByPhrase: counts, bigramCounts,
    seenPhrases: seen, excludeChars, gameMode: isGame,
  });

  return json(
    { ok: true, region, prompts, counts, totalPhraseDrawings, kerningCount, corpusStats: getPhraseCorpusStats() },
    { headers: { 'Cache-Control': 'no-store' } }
  );
};
