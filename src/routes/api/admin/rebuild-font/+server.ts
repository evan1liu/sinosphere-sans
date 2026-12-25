import type { RequestHandler } from './$types';
import { buildFontsToR2 } from '$lib/server/fontCron';
import { constantTimeEqual, getEdgeCache, jsonRes } from '$lib/server/api/routerCache';

export const POST: RequestHandler = async ({ request, url, platform }) => {
  const env = platform?.env || {};
  const auth = request.headers.get('authorization') || '';
  const supplied = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!constantTimeEqual(supplied, env.ADMIN_IMPORT_TOKEN || '')) {
    return jsonRes({ ok: false, error: 'Unauthorized.' }, 401, { 'Cache-Control': 'no-store' });
  }

  let bodyForce = false;
  try {
    const body = (await request.json()) as { force?: boolean } | null;
    bodyForce = Boolean(body?.force);
  } catch {
    // empty or non-JSON body is allowed
  }
  const force = bodyForce || url.searchParams.get('force') === '1' || url.searchParams.get('force') === 'true';

  try {
    const result = await buildFontsToR2(env, { force, trigger: 'admin' });
    const edge = getEdgeCache();
    if (edge && !result.skipped) {
      const origin = url.origin;
      const purge = Promise.all([
        edge.delete(new Request(`${origin}/api/font.ttf`, { method: 'GET' })),
        edge.delete(new Request(`${origin}/api/font-manifest`, { method: 'GET' })),
      ]).catch(() => {});
      if (platform?.context?.waitUntil) platform.context.waitUntil(purge);
      else await purge;
    }
    return jsonRes(result, 200, { 'Cache-Control': 'no-store' });
  } catch (err) {
    console.error('[admin/rebuild-font] failed:', (err as Error)?.stack || err);
    return jsonRes(
      { ok: false, error: (err as Error)?.message || 'Font build failed.' },
      500,
      { 'Cache-Control': 'no-store' }
    );
  }
};
