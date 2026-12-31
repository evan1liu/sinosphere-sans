import { error, redirect } from '@sveltejs/kit';
import { CANONICAL_ORIGIN } from '$lib/constants';
import { buildBrowseCollectionSeo } from '$lib/server/seo';
import {
  buildBrowsePaginationPages,
  queryBrowseCollectionPage,
} from '$lib/server/sitemapCatalog';
import { fetchAtlasBatch, getRequestBootstrap } from '$lib/server/upstream';
import type { AtlasEntry, GlyphMeta, SeoMeta } from '$lib/types';

export interface BrowseCollectionPageData {
  slug: string;
  badge: string;
  section: string;
  label: string;
  items: GlyphMeta[];
  atlas: Record<string, AtlasEntry>;
  counts: Record<string, number>;
  totalCount: number;
  drawnCount: number;
  page: number;
  totalPages: number;
  paginationPages: number[];
  seo: SeoMeta;
}

export async function loadBrowseCollectionRoute(opts: {
  collection: string;
  rawPage?: string;
  url: URL;
  locals: App.Locals;
}): Promise<BrowseCollectionPageData> {
  const { collection, rawPage, url, locals } = opts;

  let pageNum = 1;
  if (rawPage !== undefined) {
    if (rawPage === '1') {
      throw redirect(301, `/browse/${encodeURIComponent(collection.toLowerCase())}`);
    }
    if (!/^[1-9]\d*$/.test(rawPage)) {
      throw error(404, 'Page not found');
    }
    pageNum = Number(rawPage);
  }

  const bootstrap = await getRequestBootstrap(locals);
  const res = queryBrowseCollectionPage(collection, pageNum, bootstrap.counts || {});
  if (!res) {
    throw error(404, 'Collection not found');
  }

  const pageAtlas: Record<string, AtlasEntry> = {};
  const pageCounts: Record<string, number> = {};
  const needIds: string[] = [];

  for (const item of res.items) {
    const hit = bootstrap.atlas?.[item.id];
    const cnt = bootstrap.counts?.[item.id] ?? hit?.n ?? 0;
    if (cnt > 0) pageCounts[item.id] = cnt;
    if (hit?.s?.length) {
      pageAtlas[item.id] = { ...hit, n: Math.max(hit.n || 0, cnt) };
    } else if (cnt > 0) {
      pageAtlas[item.id] = { n: cnt };
      needIds.push(item.id);
    }
  }

  if (needIds.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, needIds, locals.db, locals.ctx);
    for (const [id, entry] of Object.entries(fetched)) {
      if (entry?.s?.length) {
        pageAtlas[id] = { ...entry, n: Math.max(entry.n || 0, pageCounts[id] || 0) };
      }
    }
  }

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const seo = buildBrowseCollectionSeo(
    origin,
    res.def,
    res.page,
    res.totalPages,
    res.items,
    res.totalCount,
    res.drawnCount
  );

  return {
    slug: res.def.slug,
    badge: res.def.badge,
    section: res.def.section,
    label: res.def.label[locals.lang] || res.def.label.en,
    items: res.items,
    atlas: pageAtlas,
    counts: pageCounts,
    totalCount: res.totalCount,
    drawnCount: res.drawnCount,
    page: res.page,
    totalPages: res.totalPages,
    paginationPages: buildBrowsePaginationPages(res.page, res.totalPages),
    seo,
  };
}
