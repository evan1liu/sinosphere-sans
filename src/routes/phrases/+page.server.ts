import type { PageServerLoad } from './$types';
import { PHRASE_CATALOG } from '$lib/domain/phraseCatalog';
import type { EmpiricalKerningEntry } from '$lib/domain/phraseAnalysis';
import type { PhraseRecentItem, PhraseRecentResponse, PhraseRoundResponse } from '$lib/utils/phraseApi';
import { CANONICAL_ORIGIN, SITE_NAME, normalizeRegionId } from '$lib/constants';
import {
  DEFAULT_OG_IMAGE_HEIGHT, DEFAULT_OG_IMAGE_PATH, DEFAULT_OG_IMAGE_WIDTH, safeJsonLdScript,
} from '$lib/server/seo';
import type { AtlasEntry, GlyphMeta, RegionId, SeoMeta } from '$lib/types';

const STUDIO_REGIONS = new Set<RegionId>(['cn', 'jp', 'kr', 'tw', 'hk']);

function buildPhrasesSeo(origin: string): SeoMeta {
  const canonical = `${origin}/phrases`;
  const title = `Freehand Phrases & Kerning Lab | ${SITE_NAME}`;
  const description =
    'Write natural East Asian words and phrases without rigid boxes to capture authentic character proportions, pen-lift rhythm, and empirical pair kerning.';
  return {
    title,
    description,
    canonical,
    ogType: 'website',
    ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
    ogImageType: 'image/png',
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: 'Sinosphere Sans — Freehand CJKV phrase writing & empirical kerning studio',
    twitterCard: 'summary_large_image',
    jsonLdScript: safeJsonLdScript({
      '@context': 'https://schema.org',
      '@type': 'WebPage',
      name: title,
      url: canonical,
      description,
    }),
  };
}

export const load: PageServerLoad = async ({ url, locals, fetch }) => {
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  const rawRegion = normalizeRegionId(url.searchParams.get('region'));
  const initialRegion: RegionId = STUDIO_REGIONS.has(rawRegion) ? rawRegion : 'jp';
  const defaultPrompt = PHRASE_CATALOG.find((p) => p.region === initialRegion) ?? PHRASE_CATALOG[0];
  const rawPhrase = url.searchParams.get('phrase')?.trim();
  const initialPhrase = rawPhrase && Array.from(rawPhrase).length >= 2 ? Array.from(rawPhrase).slice(0, 12).join('') : defaultPrompt.phrase;
  const initialDir: 'h' | 'v' = url.searchParams.get('dir') === 'v' ? 'v' : 'h';
  const initialTab: 'pad' | 'lab' = url.searchParams.get('tab') === 'lab' ? 'lab' : 'pad';

  let initialRecent: PhraseRecentItem[] = [];
  let initialKerning: EmpiricalKerningEntry[] = [];
  let initialSingleAtlas: Record<string, AtlasEntry> = {};
  let initialSingleMeta: Record<string, GlyphMeta> = {};
  let initialCounts: Record<string, number> = {};

  try {
    const [recentRes, roundRes] = await Promise.all([
      fetch(`/api/phrases/recent?phrase=${encodeURIComponent(initialPhrase)}&dir=${initialDir}&limit=24`).then((r) =>
        r.ok ? (r.json() as Promise<PhraseRecentResponse>) : null
      ),
      fetch(`/api/phrases/round?region=${initialRegion}&count=3`).then((r) =>
        r.ok ? (r.json() as Promise<PhraseRoundResponse>) : null
      ),
    ]);
    if (recentRes?.ok) {
      initialRecent = recentRes.items || [];
      initialKerning = recentRes.kerningPairs || [];
      initialSingleAtlas = recentRes.singleCharAtlas || {};
      initialSingleMeta = recentRes.singleCharMeta || {};
      if (initialRecent.length === 0) {
        const broad = await fetch(`/api/phrases/recent?dir=${initialDir}&limit=24`).then((r) =>
          r.ok ? (r.json() as Promise<PhraseRecentResponse>) : null
        );
        if (broad?.ok && broad.items?.length) initialRecent = broad.items;
      }
    }
    if (roundRes?.ok && roundRes.counts) {
      initialCounts = roundRes.counts;
    }
  } catch {
    // Graceful empty fallback if staging phrase DB is unavailable locally
  }

  return {
    seo: buildPhrasesSeo(origin),
    initialRegion,
    initialPhrase,
    initialDir,
    initialTab,
    initialRecent,
    initialKerning,
    initialSingleAtlas,
    initialSingleMeta,
    initialCounts,
  };
};
