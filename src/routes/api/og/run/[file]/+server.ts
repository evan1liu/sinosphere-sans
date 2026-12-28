import type { RequestHandler } from './$types';
import { resolveGlyphEmBox } from '$lib/domain/glyphBox';
import { edgeKey, getEdgeCache } from '$lib/server/api/routerCache';
import { fetchReplayRecord, isValidReplayId } from '$lib/server/replays';
import { renderRunOgPngWasm, type OgGlyphItemInput } from '$lib/server/wasmCore';

function parseReplayFileId(file: string): string | null {
  const clean = String(file || '').trim().toLowerCase();
  const id = clean.endsWith('.png') ? clean.slice(0, -4) : clean;
  return isValidReplayId(id) ? id : null;
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const id = parseReplayFileId(params.file || '');
  if (!id) {
    return new Response('Invalid replay OG id', { status: 400 });
  }

  const edge = getEdgeCache();
  const cKey = edge ? edgeKey(`/api/og/run/${id}.png`) : null;
  if (edge && cKey) {
    try {
      const hit = await edge.match(cKey);
      if (hit && hit.status === 200) return hit;
    } catch { /* ignore edge read error */ }
  }

  const replayRes = await fetchReplayRecord(locals.bucket ?? null, id, locals.ctx);
  if (replayRes.status >= 500) {
    return new Response('Replay temporarily unavailable', {
      status: 503,
      headers: { 'Retry-After': '10', 'Cache-Control': 'no-store' },
    });
  }
  const replay = replayRes.record;
  if (!replay) {
    return new Response('Replay not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const items: OgGlyphItemInput[] = replay.items.slice(0, 10).map((it) => ({
    glyphId: it.glyphId,
    strokes: it.strokes,
    emBox: resolveGlyphEmBox(it.glyphId),
  }));

  const png = await renderRunOgPngWasm({
    id,
    title: replay.nickname ? `${replay.nickname}` : '10 HANDS',
    urlLabel: `sinosphere-sans.com/r/${id}`,
    items,
  });

  const headers = {
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=86400, s-maxage=604800',
    'X-Content-Type-Options': 'nosniff',
  };
  const body = new Uint8Array(png);
  const res = new Response(body, { status: 200, headers });

  if (edge && cKey) {
    const store = edge.put(cKey, new Response(body.slice(), { status: 200, headers }));
    if (locals.ctx?.waitUntil) locals.ctx.waitUntil(store);
    else void store.catch(() => {});
  }
  return res;
};
