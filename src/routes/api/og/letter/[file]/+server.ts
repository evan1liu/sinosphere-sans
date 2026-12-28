import type { RequestHandler } from './$types';
import { resolveGlyphEmBox } from '$lib/domain/glyphBox';
import { getLatinGlyph } from '$lib/domain/latinStrokes';
import { getSealTheme } from '$lib/domain/letterThemes';
import { collectLookupChars } from '$lib/utils/letterShare';
import { lookupMetaMap } from '$lib/server/catalogQuery';
import { edgeKey, getEdgeCache } from '$lib/server/api/routerCache';
import { fetchAtlasBatch, fetchLetterById, getRequestBootstrap } from '$lib/server/upstream';
import { renderLetterOgPngWasm, type LetterOgTokenInput } from '$lib/server/wasmCore';
import type { AtlasEntry } from '$lib/types';

const LETTER_ID_RE = /^[a-z0-9]{6,16}$/;

function parseLetterFileId(file: string): string | null {
  const clean = String(file || '').trim().toLowerCase();
  const id = clean.endsWith('.png') ? clean.slice(0, -4) : clean;
  return LETTER_ID_RE.test(id) ? id : null;
}

export const GET: RequestHandler = async ({ params, locals }) => {
  const id = parseLetterFileId(params.file || '');
  if (!id) {
    return new Response('Invalid letter OG id', { status: 400 });
  }

  const edge = getEdgeCache();
  const cKey = edge ? edgeKey(`/api/og/letter/${id}.png`) : null;
  if (edge && cKey) {
    try {
      const hit = await edge.match(cKey);
      if (hit && hit.status === 200) return hit;
    } catch { /* ignore edge read error */ }
  }

  const res = await fetchLetterById(locals.upstreamOrigin, id, locals.db);
  if (res.status >= 500) {
    return new Response('Letter temporarily unavailable', {
      status: 503,
      headers: { 'Retry-After': '10', 'Cache-Control': 'no-store' },
    });
  }
  if (!res.letter) {
    return new Response('Letter not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  }

  const letter = res.letter;
  const chars = collectLookupChars(letter.text);
  const { byId, byChar } = lookupMetaMap([], chars);
  const bootstrap = await getRequestBootstrap(locals);
  const atlas: Record<string, AtlasEntry> = {};
  const missingIds: string[] = [];

  for (const glyphId of Object.keys(byId)) {
    const hit = bootstrap.atlas?.[glyphId];
    if (hit?.s?.length) atlas[glyphId] = hit;
    else if ((bootstrap.counts?.[glyphId] || 0) > 0) missingIds.push(glyphId);
  }
  if (missingIds.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, missingIds, locals.db, locals.ctx);
    Object.assign(atlas, fetched);
  }

  const tokens: LetterOgTokenInput[] = [];
  for (const ch of Array.from(letter.text || '').slice(0, 120)) {
    if (ch === '\n' || ch === '\r') {
      tokens.push({ kind: 'newline' });
      continue;
    }
    if (/\s/.test(ch)) {
      tokens.push({ kind: 'space' });
      continue;
    }
    const meta = byChar[ch];
    const entry = meta ? atlas[meta.id] : undefined;
    if (meta && entry?.s?.length) {
      tokens.push({
        kind: 'glyph',
        strokes: entry.s,
        emBox: resolveGlyphEmBox(meta.id),
      });
    } else {
      const latin = getLatinGlyph(ch);
      if (latin?.strokes.length) {
        const vbW = latin.advance * 830;
        const xShift = 85 + (830 - vbW) / 2;
        tokens.push({
          kind: 'glyph',
          strokes: latin.strokes.map((st) => st.map(([x, y]): [number, number] => [Math.round((x + xShift) * 10) / 10, y])),
        });
      } else {
        tokens.push({ kind: 'space' });
      }
    }
  }

  const sealTheme = getSealTheme(letter.seal || 'gong');
  const png = await renderLetterOgPngWasm({
    id,
    paper: letter.paper || 'washi',
    ink: letter.ink || 'sumi',
    dir: letter.dir === 'v' ? 'v' : 'h',
    sealColor: sealTheme.bg,
    urlLabel: `sinosphere-sans.com/l/${id}`,
    tokens,
  });

  const headers = {
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=86400, s-maxage=604800',
    'X-Content-Type-Options': 'nosniff',
  };
  const body = new Uint8Array(png);
  const response = new Response(body, { status: 200, headers });

  if (edge && cKey) {
    const store = edge.put(cKey, new Response(body.slice(), { status: 200, headers }));
    if (locals.ctx?.waitUntil) locals.ctx.waitUntil(store);
    else void store.catch(() => {});
  }
  return response;
};
