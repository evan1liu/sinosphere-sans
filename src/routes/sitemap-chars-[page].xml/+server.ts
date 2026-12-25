import type { RequestHandler } from './$types';
import { buildCharSitemapXml, SITEMAP_PAGE_SIZE } from '$lib/server/seo';
import { fetchBootstrapCached } from '$lib/server/upstream';
import { lookupGlyphById } from '$lib/server/catalog';
import { CANONICAL_ORIGIN } from '$lib/constants';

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
    const res = await locals.db
      .prepare('SELECT glyph_id, char, drawing_count, updated_at FROM glyphs WHERE drawing_count > 0 ORDER BY drawing_count DESC, glyph_id ASC LIMIT ? OFFSET ?')
      .bind(SITEMAP_PAGE_SIZE, offset)
      .all<{ glyph_id: string; char: string; drawing_count: number; updated_at?: string }>();
    slice = (res.results || [])
      .filter((r) => r.char && Number(r.drawing_count) > 0)
      .map((r) => ({
        char: r.char.trim(),
        count: Number(r.drawing_count),
        lastmod: /^\d{4}-\d{2}-\d{2}/.test(String(r.updated_at || '')) ? String(r.updated_at).slice(0, 10) : undefined,
      }));
  } else {
    const bootstrap = await fetchBootstrapCached(locals.upstreamOrigin);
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
