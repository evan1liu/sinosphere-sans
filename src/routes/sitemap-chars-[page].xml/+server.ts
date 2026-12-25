import type { RequestHandler } from './$types';
import { buildCharSitemapXml, SITEMAP_PAGE_SIZE } from '$lib/server/seo';
import { getRequestBootstrap } from '$lib/server/upstream';
import { lookupGlyphById } from '$lib/server/catalog';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { readDb } from '$lib/server/api/d1Types';

const MAX_PAGES = 15;

export const GET: RequestHandler = async ({ params, url, locals }) => {
  const pageNum = Number(params.page);
  if (!/^[1-9]\d*$/.test(params.page || '') || !Number.isInteger(pageNum) || pageNum < 1 || pageNum > MAX_PAGES) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  }

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const offset = (pageNum - 1) * SITEMAP_PAGE_SIZE;
  let slice: Array<{ char: string; count: number; lastmod?: string }> = [];

  if (locals.db) {
    try {
      // Omit `updated_at` (col 14, AFTER ~461 MB `groups_json`) so SQLite never walks overflow pages!
      const res = await readDb(locals.db)
        .prepare('SELECT glyph_id, char, drawing_count FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC, glyph_id ASC LIMIT ? OFFSET ?')
        .bind(SITEMAP_PAGE_SIZE, offset)
        .all<{ glyph_id: string; char: string; drawing_count: number }>();
      slice = (res.results || [])
        .filter((r) => r.char && Number(r.drawing_count) > 0)
        .map((r) => ({
          char: r.char.trim(),
          count: Number(r.drawing_count),
        }));
    } catch {
      slice = [];
    }
  }

  if (slice.length === 0) {
    const bootstrap = await getRequestBootstrap(locals);
    const counts = bootstrap.counts || {};
    const allRows: Array<{ id: string; char: string; count: number }> = [];
    for (const [id, n] of Object.entries(counts)) {
      const count = Number(n) || 0;
      if (count <= 0) continue;
      const meta = lookupGlyphById(id);
      if (meta?.char) allRows.push({ id, char: meta.char, count });
    }
    allRows.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    slice = allRows.slice(offset, offset + SITEMAP_PAGE_SIZE);
  }

  if (slice.length === 0) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
    });
  }

  return new Response(buildCharSitemapXml(origin, slice), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=900, stale-while-revalidate=3600',
    },
  });
};
