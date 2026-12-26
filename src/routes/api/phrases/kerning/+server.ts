import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchEmpiricalKerning, fetchPhraseCounts } from '$lib/server/phraseStore';

export const GET: RequestHandler = async ({ url, locals }) => {
  const dir: 'h' | 'v' = url.searchParams.get('dir') === 'v' ? 'v' : 'h';
  const [{ pairs, list }, { totalPhraseDrawings }] = await Promise.all([
    fetchEmpiricalKerning(locals.phraseDb, dir),
    fetchPhraseCounts(locals.phraseDb),
  ]);

  return json(
    {
      ok: true,
      dir,
      pairs,
      list,
      totalPhraseDrawings,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
};
