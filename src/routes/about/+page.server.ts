import type { PageServerLoad } from './$types';
import { fetchGlyphDetail } from '$lib/server/upstream';
import { buildStaticPageSeo } from '$lib/server/seo';
import { CANONICAL_ORIGIN } from '$lib/constants';

export const load: PageServerLoad = async ({ url, locals, parent }) => {
  const [aiRes, parentData] = await Promise.all([
    fetchGlyphDetail(locals.upstreamOrigin, 'U+611B', locals.db, locals.ctx).catch((err) => {
      console.error('[about] fetchGlyphDetail failed:', err);
      return { glyph: null };
    }),
    parent(),
  ]);
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return {
    aiGlyph: aiRes.glyph,
    seo: buildStaticPageSeo(origin, '/about', parentData.stats),
  };
};
