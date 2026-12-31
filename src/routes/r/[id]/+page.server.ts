import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { CANONICAL_ORIGIN, ORIGIN_BY_ID } from '$lib/constants';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { fetchReplayRecord, isValidReplayId } from '$lib/server/replays';
import { buildReplaySeo } from '$lib/server/seo';
import type { GlyphMeta, ReplayPayload } from '$lib/types';

export const load: PageServerLoad = async ({ params, url, locals, setHeaders }) => {
  const id = String(params.id || '').trim().toLowerCase();
  if (!isValidReplayId(id)) {
    throw error(404, 'Replay not found');
  }

  const res = await fetchReplayRecord(locals.bucket ?? null, id, locals.ctx);
  if (res.status >= 500) {
    setHeaders({ 'Retry-After': '10', 'Cache-Control': 'no-store' });
    throw error(503, 'Replay temporarily unavailable');
  }
  const record = res.record;
  if (!record) {
    throw error(404, 'Replay not found');
  }

  const ids = record.items.map((it) => it.glyphId);
  const { byId } = lookupMetaMap(ids, []);
  const replay: ReplayPayload = {
    originId: record.originId,
    origin: ORIGIN_BY_ID[record.originId] || ORIGIN_BY_ID.other,
    nickname: record.nickname,
    items: record.items.map((it) => ({
      glyphId: it.glyphId,
      strokes: it.strokes,
      isCrossRegion: it.isCrossRegion,
      meta:
        byId[it.glyphId] ||
        ({
          id: it.glyphId,
          char: it.char,
          flags: it.flags || '',
          groups: [],
          scriptType: 'hanzi_shared',
        } as GlyphMeta),
    })),
    ...(record.phrases?.length
      ? {
          phrases: record.phrases.map((p) => ({
            id: p.id,
            phrase: p.phrase,
            flags: p.flags || '',
            region: p.region,
            dir: p.dir,
            strokes: p.strokes,
          })),
        }
      : {}),
  };

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const seo = buildReplaySeo(origin, id, record);

  return {
    replayId: id,
    replay,
    seo,
  };
};
