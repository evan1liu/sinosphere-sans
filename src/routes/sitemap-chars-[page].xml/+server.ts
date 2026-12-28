import type { RequestHandler } from './$types';
import { buildCharSitemapXml, SITEMAP_PAGE_SIZE } from '$lib/server/seo';
import { getRequestBootstrap } from '$lib/server/upstream';
import { TOTAL_CATALOG_COUNT } from '$lib/server/catalog';
import { getSitemapCharSlice } from '$lib/server/sitemapCatalog';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { readDb } from '$lib/server/api/d1Types';

const TOTAL_SITEMAP_PAGES = Math.ceil(TOTAL_CATALOG_COUNT / SITEMAP_PAGE_SIZE);

export const GET: RequestHandler = async ({ params, url, locals }) => {
  const pageNum = Number(params.page);
  if (
    !/^[1-9]\d*$/.test(params.page || '') ||
    !Number.isInteger(pageNum) ||
    pageNum < 1 ||
    pageNum > TOTAL_SITEMAP_PAGES
  ) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=600' },
    });
  }

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const offset = (pageNum - 1) * SITEMAP_PAGE_SIZE;

  const bootstrap = await getRequestBootstrap(locals);
  let counts: Record<string, number> = bootstrap.counts || {};

  // Fallback to lightweight count scan ONLY if bootstrap cache returned an empty counts map while D1 is bound.
  if (Object.keys(counts).length === 0 && locals.db) {
    try {
      const res = await readDb(locals.db)
        .prepare('SELECT glyph_id, drawing_count FROM glyphs WHERE drawing_count > 0')
        .all<{ glyph_id: string; drawing_count: number }>();
      const fresh: Record<string, number> = {};
      for (const r of res.results || []) {
        const n = Number(r.drawing_count) || 0;
        if (r.glyph_id && n > 0) fresh[r.glyph_id] = n;
      }
      counts = fresh;
    } catch {
      // Keep canonical catalog order even if D1 is briefly unavailable so sitemap never drops characters.
    }
  }

  const slice = getSitemapCharSlice(counts, offset, SITEMAP_PAGE_SIZE);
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
