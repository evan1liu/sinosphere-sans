import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { pickCrossRegionRound } from '$lib/server/roundPickerEngine';
import { getRequestBootstrap } from '$lib/server/upstream';
import { compactMeta } from '$lib/server/catalogQuery';
import { normalizeRegionId } from '$lib/constants';

async function buildRoundResponse(locals: App.Locals, originRaw: string, seenIds: string[]) {
  const originId = normalizeRegionId(originRaw);
  const bootstrap = await getRequestBootstrap(locals);
  const counts = bootstrap.counts || {};
  const picked = pickCrossRegionRound(originId, { atlas: counts, seenIds }).map(compactMeta);
  const pickedIds = new Set(picked.map((g) => g.id));
  const backup = pickCrossRegionRound(originId, {
    atlas: counts,
    seenIds: [...seenIds, ...pickedIds],
    canRenderGlyph: (ch) => (ch.codePointAt(0) ?? 0) <= 0xffff,
  })
    .filter((g) => !pickedIds.has(g.id) && (g.char.codePointAt(0) ?? 0) <= 0xffff)
    .slice(0, 4)
    .map(compactMeta);

  return json(
    { ok: true, originId, glyphs: picked, backups: backup },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = url.searchParams.get('origin') || 'other';
  const rawSeen = url.searchParams.get('seen') || '';
  const seenIds = rawSeen
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^U\+[0-9A-F]{4,6}$/i.test(s))
    .slice(0, 250);
  return buildRoundResponse(locals, origin, seenIds);
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const body = (await request.json().catch(() => null)) as {
    origin?: string;
    seenIds?: string[];
  } | null;
  const origin = body?.origin || 'other';
  const seenIds = Array.isArray(body?.seenIds)
    ? body.seenIds.filter((s): s is string => typeof s === 'string' && /^U\+[0-9A-F]{4,6}$/i.test(s)).slice(0, 250)
    : [];
  return buildRoundResponse(locals, origin, seenIds);
};
