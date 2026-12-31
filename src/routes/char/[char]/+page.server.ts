import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { compactMeta, getRelatedGlyphs, resolveGlyphParam } from '$lib/server/catalogQuery';
import { getCharLexiconAsync } from '$lib/server/charLexicon';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { getPrimaryBrowseHubForGlyph } from '$lib/server/sitemapCatalog';
import { fetchAtlasBatch, fetchGlyphDetail, getRequestBootstrap } from '$lib/server/upstream';
import { buildCharSeo } from '$lib/server/seo';
import { SCRIPT_LABELS } from '$lib/server/catalog';
import { CANONICAL_ORIGIN, VALID_SHOWDOWN_REGIONS } from '$lib/constants';
import type { AtlasEntry, LangCode } from '$lib/types';

function preferredRegionForLang(lang: LangCode): string | null {
  if (lang === 'zh-TW') return 'tw';
  if (lang === 'zh-HK') return 'hk';
  if (lang === 'zh-CN') return 'cn';
  if (lang === 'ja') return 'jp';
  if (lang === 'ko') return 'kr';
  return null;
}

export const load: PageServerLoad = async ({ params, url, locals, setHeaders }) => {
  const rawToken = decodeURIComponent(params.char || '').trim();
  const resolved = resolveGlyphParam(rawToken);
  if (!resolved) {
    throw error(404, 'Character not found');
  }

  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const rawRegion = String(url.searchParams.get('region') || '').trim().toLowerCase();
  const selectedRegion =
    rawRegion === 'tw_hk'
      ? (locals.lang === 'zh-HK' ? 'hk' : 'tw')
      : VALID_SHOWDOWN_REGIONS.has(rawRegion)
        ? rawRegion
        : null;
  const preferredRegion = selectedRegion ?? preferredRegionForLang(locals.lang);

  const meta = compactMeta(resolved);
  const regionalReadings = getRegionalReadings(resolved);
  const [detailRes, bootstrap, lexicon] = await Promise.all([
    fetchGlyphDetail(locals.upstreamOrigin, resolved.id, locals.db, locals.ctx),
    getRequestBootstrap(locals),
    getCharLexiconAsync(resolved.char, resolved, regionalReadings, locals.bucket, locals.ctx),
  ]);
  if (detailRes.status >= 500) {
    setHeaders({ 'Retry-After': '10', 'Cache-Control': 'no-store' });
    throw error(503, 'Character data temporarily unavailable');
  }
  const related = getRelatedGlyphs(resolved, bootstrap.counts || {}, 12);

  const relatedAtlas: Record<string, AtlasEntry> = {};
  const needIds: string[] = [];
  for (const r of related) {
    const hit = bootstrap.atlas?.[r.id];
    const cnt = bootstrap.counts?.[r.id] ?? hit?.n ?? 0;
    if (hit?.s?.length) relatedAtlas[r.id] = hit;
    else if (cnt > 0) {
      relatedAtlas[r.id] = { n: cnt };
      needIds.push(r.id);
    }
  }
  if (needIds.length > 0) {
    const fetched = await fetchAtlasBatch(locals.upstreamOrigin, needIds, locals.db, locals.ctx);
    Object.assign(relatedAtlas, fetched);
  }

  const seo = buildCharSeo(origin, meta, detailRes.glyph, regionalReadings);
  const scriptLabel = SCRIPT_LABELS[resolved.scriptType]?.[locals.lang] || SCRIPT_LABELS[resolved.scriptType]?.en || '';
  const browseHub = getPrimaryBrowseHubForGlyph(resolved, locals.lang);

  return {
    meta,
    scriptLabel,
    browseHub,
    glyphDetail: detailRes.glyph,
    regionalReadings,
    lexicon,
    selectedRegion,
    preferredRegion,
    related,
    relatedAtlas,
    seo,
  };
};
