import type { RequestHandler } from './$types';
import { jsonRes } from '$lib/server/api/routerCache';
import { getReplayRecord, isValidReplayId } from '$lib/server/replays';

export const GET: RequestHandler = async ({ params, locals }) => {
  const id = String(params.id || '').trim().toLowerCase();
  if (!isValidReplayId(id)) {
    return jsonRes({ ok: false, error: 'Invalid replay id.' }, 400);
  }
  const replay = await getReplayRecord(locals.bucket ?? null, id, locals.ctx);
  if (!replay) {
    return jsonRes({ ok: false, error: 'Replay not found.' }, 404, { 'Cache-Control': 'no-store' });
  }
  return jsonRes(
    { ok: true, replay },
    200,
    { 'Cache-Control': 'public, max-age=31536000, immutable' }
  );
};
