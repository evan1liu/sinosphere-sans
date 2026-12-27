import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { decodeStrokesPayload } from '$lib/domain/strokeCodec';
import { normalizeRegionId } from '$lib/constants';
import type { PersonalFontReference } from '$lib/domain/personalFontTypes';

const VALID_ANON_RE = /^[a-zA-Z0-9_-]{6,48}$/;

function isPanSinosphereCp(cp: number): boolean {
  if (cp < 0x0250 || cp > 0xffff) return false;
  if (cp >= 0x0250 && cp <= 0x02ff && cp !== 0x02c7 && cp !== 0x02ca && cp !== 0x02cb && cp !== 0x02d9) return false;
  if ((cp >= 0xff10 && cp <= 0xff19) || (cp >= 0xff21 && cp <= 0xff3a) || (cp >= 0xff41 && cp <= 0xff5a)) return false;
  return true;
}

export const GET: RequestHandler = async ({ url, cookies, locals }) => {
  const rawAnon = String(url.searchParams.get('anonId') || '').trim();
  const cookieAnon = String(cookies.get('ss_uid') || '').trim();
  const anonId = VALID_ANON_RE.test(rawAnon) ? rawAnon : VALID_ANON_RE.test(cookieAnon) ? cookieAnon : '';

  if (!anonId || !locals.db) {
    return json({ ok: true, drawings: [] as PersonalFontReference[] }, { headers: { 'Cache-Control': 'no-store' } });
  }

  const ownerIds = new Set<string>([`anon_${anonId}`]);
  if (VALID_ANON_RE.test(cookieAnon)) ownerIds.add(`anon_${cookieAnon}`);

  const seenChars = new Set<string>();
  const drawings: PersonalFontReference[] = [];

  for (const ownerId of ownerIds) {
    if (drawings.length >= 24) break;
    try {
      const res = await locals.db
        .prepare(
          `SELECT glyph_id, char, region, strokes_json, MAX(created_at) AS latest_at
           FROM drawings
           WHERE owner_id = ?
           GROUP BY glyph_id
           ORDER BY latest_at DESC
           LIMIT 32`
        )
        .bind(ownerId)
        .all<{ glyph_id: string; char: string; region: string; strokes_json: unknown; latest_at: number }>();

      for (const row of res.results || []) {
        if (drawings.length >= 24) break;
        const ch = String(row.char || '').trim();
        if (!ch || Array.from(ch).length !== 1 || seenChars.has(ch)) continue;
        const cp = ch.codePointAt(0) ?? 0;
        if (!isPanSinosphereCp(cp)) continue;
        const strokes = decodeStrokesPayload(row.strokes_json);
        if (!Array.isArray(strokes) || strokes.length === 0) continue;
        seenChars.add(ch);
        drawings.push({
          char: ch,
          glyphId: String(row.glyph_id || `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`),
          strokes,
          source: 'd1',
          region: normalizeRegionId(row.region),
        });
      }
    } catch {
      // Non-blocking read failure
    }
  }

  return json({ ok: true, drawings }, { headers: { 'Cache-Control': 'no-store' } });
};
