import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
  normalizeCfCountry,
  normalizeUiLang,
  parseOsFamily,
  parseUiLangFromHeaders,
} from '$lib/domain/drawingMetaCodec';
import {
  normalizePhraseRegion,
  sanitizePhraseStrokes,
  savePhraseDrawing,
} from '$lib/server/phraseStore';

export const POST: RequestHandler = async ({ request, locals, platform }) => {
  const phraseDb = locals.phraseDb;
  if (!phraseDb) {
    return json({ ok: false, error: 'Phrase database unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  let body: Record<string, unknown>;
  try {
    const parsed = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body');
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: 'Invalid JSON payload.' }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
  }

  const phrase = String(body.phrase || '').trim();
  const chars = Array.from(phrase).filter((ch) => !/\s/.test(ch));
  if (chars.length < 2 || chars.length > 12) {
    return json(
      { ok: false, error: 'Phrase must contain between 2 and 12 non-whitespace characters.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const strokes = sanitizePhraseStrokes(body.strokes);
  if (!strokes) {
    return json(
      { ok: false, error: 'Strokes must be an array of 1 to 160 valid strokes.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  const dir: 'h' | 'v' = body.dir === 'v' ? 'v' : 'h';
  const region = normalizePhraseRegion(body.region, phrase);
  const canvasW = Number.isFinite(Number(body.canvasW)) && Number(body.canvasW) > 0 ? Number(body.canvasW) : 1000;
  const canvasH = Number.isFinite(Number(body.canvasH)) && Number(body.canvasH) > 0 ? Number(body.canvasH) : 500;
  const undoCount = Math.max(0, Math.min(255, Math.round(Number(body.undoCount) || 0)));
  const clearCount = Math.max(0, Math.min(255, Math.round(Number(body.clearCount) || 0)));
  const durationMs = Math.max(0, Math.min(600_000, Math.round(Number(body.durationMs) || 0)));

  const payloadLang = normalizeUiLang(body.uiLang);
  const uiLang =
    payloadLang !== 'unknown'
      ? payloadLang
      : parseUiLangFromHeaders(request.headers.get('cookie'), request.headers.get('accept-language'));
  const osFamily = parseOsFamily(request.headers.get('user-agent'));
  const cfCountry = normalizeCfCountry(platform?.cf?.country ?? request.headers.get('cf-ipcountry'));

  try {
    const saved = await savePhraseDrawing(phraseDb, {
      phrase,
      region,
      dir,
      strokes,
      canvasW,
      canvasH,
      undoCount,
      clearCount,
      durationMs,
      sessionId: typeof body.sessionId === 'string' ? body.sessionId : null,
      ownerId: typeof body.ownerId === 'string' ? body.ownerId : null,
      displayName: typeof body.displayName === 'string' ? body.displayName : null,
      osFamily,
      uiLang,
      cfCountry,
    });

    return json(
      {
        ok: true,
        id: saved.id,
        analysis: saved.analysis,
        kerningPairs: saved.kerningPairs,
        totalPhraseDrawings: saved.totalPhraseDrawings,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (err) {
    console.error('[api/phrases/drawings] save failed:', (err as Error)?.message || err);
    return json({ ok: false, error: 'Failed to persist phrase capture.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } });
  }
};
