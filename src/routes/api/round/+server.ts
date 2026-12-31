import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { pickCrossRegionRound, pickHistoricalRound } from '$lib/server/roundPickerEngine';
import { getRequestBootstrap } from '$lib/server/upstream';
import { compactMeta } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { normalizeRegionId } from '$lib/constants';
import type { GlyphMeta, RegionalReading } from '$lib/types';
import { VALID_HISTORICAL_SCRIPTS, type HistoricalScriptId } from '$lib/domain/catalogRanges';

function parseOptionalScript(raw: unknown): HistoricalScriptId | null {
  const s = String(raw || '').trim().toLowerCase();
  return s && VALID_HISTORICAL_SCRIPTS.has(s) ? (s as HistoricalScriptId) : null;
}

async function buildRoundResponse(
  locals: App.Locals,
  originRaw: string,
  seenIds: string[],
  script: HistoricalScriptId | null
) {
  const originId = normalizeRegionId(originRaw);
  const bootstrap = await getRequestBootstrap(locals);
  const counts = bootstrap.counts || {};
  const atlas = bootstrap.atlas || {};
  // Official per-country readings (usage-filtered from the FULL catalog meta) for the in-game pronounce button.
  const readingsById: Record<string, RegionalReading[]> = {};
  const toRoundMeta = (g: GlyphMeta): GlyphMeta => {
    const readings = getRegionalReadings(g);
    if (readings.length > 0) readingsById[g.id] = readings;
    const compact = compactMeta(g);
    const crowdCount = atlas[g.id]?.s?.length ?? 0;
    return crowdCount > 0 ? { ...compact, expectedStrokeCount: crowdCount } : compact;
  };

  if (script) {
    const picked = pickHistoricalRound(script, { atlas: counts, seenIds }).map(toRoundMeta);
    const pickedIds = new Set(picked.map((g) => g.id));
    const backup = pickHistoricalRound(script, {
      atlas: counts,
      seenIds: [...seenIds, ...pickedIds],
    })
      .filter((g) => !pickedIds.has(g.id))
      .slice(0, 6)
      .map(toRoundMeta);

    return json(
      { ok: true, originId, script, glyphs: picked, backups: backup, readingsById },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const picked = pickCrossRegionRound(originId, { atlas: counts, seenIds }).map(toRoundMeta);
  const pickedIds = new Set(picked.map((g) => g.id));
  const backup = pickCrossRegionRound(originId, {
    atlas: counts,
    seenIds: [...seenIds, ...pickedIds],
    canRenderGlyph: (ch) => (ch.codePointAt(0) ?? 0) <= 0xffff,
  })
    .filter((g) => !pickedIds.has(g.id) && (g.char.codePointAt(0) ?? 0) <= 0xffff)
    .slice(0, 4)
    .map(toRoundMeta);

  return json(
    { ok: true, originId, glyphs: picked, backups: backup, readingsById },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}

export const GET: RequestHandler = async ({ url, locals }) => {
  const origin = url.searchParams.get('origin') || 'other';
  const script = parseOptionalScript(url.searchParams.get('script'));
  const rawSeen = url.searchParams.get('seen') || '';
  const seenIds = rawSeen
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^U\+[0-9A-F]{4,6}$/i.test(s))
    .slice(0, 250);
  return buildRoundResponse(locals, origin, seenIds, script);
};

export const POST: RequestHandler = async ({ request, locals }) => {
  const body = (await request.json().catch(() => null)) as {
    origin?: string;
    seenIds?: string[];
    script?: string;
  } | null;
  const origin = body?.origin || 'other';
  const script = parseOptionalScript(body?.script);
  const seenIds = Array.isArray(body?.seenIds)
    ? body.seenIds.filter((s): s is string => typeof s === 'string' && /^U\+[0-9A-F]{4,6}$/i.test(s)).slice(0, 250)
    : [];
  return buildRoundResponse(locals, origin, seenIds, script);
};
