import { error } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { CANONICAL_ORIGIN, SITE_NAME } from '$lib/constants';
import {
  DEFAULT_OG_IMAGE_HEIGHT,
  DEFAULT_OG_IMAGE_PATH,
  DEFAULT_OG_IMAGE_WIDTH,
  safeJsonLdScript,
} from '$lib/server/seo';
import type { SeoMeta } from '$lib/types';

function normalizeOrigin(origin?: string): string {
  return String(origin || CANONICAL_ORIGIN).trim().replace(/\/+$/, '') || CANONICAL_ORIGIN;
}

export function _buildMyFontSeo(origin = CANONICAL_ORIGIN): SeoMeta {
  const base = normalizeOrigin(origin);
  const canonical = `${base}/my-font`;
  const title = `Personal Handwriting Font — ${SITE_NAME}`;
  const description =
    'Write Pan-Sinosphere characters, compare live handwriting predictions as your font adapts with every character, write letters in your own handwriting, and generate an installable TrueType (.ttf) font across Chinese, Japanese, Korean, and Bopomofo — privately in your browser.';
  const ogImage = `${base}${DEFAULT_OG_IMAGE_PATH}`;
  const ogImageAlt = 'Personal Handwriting Font Generator — Sinosphere Sans';

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: title,
    url: canonical,
    description,
    image: ogImage,
    applicationCategory: 'DesignApplication',
    operatingSystem: 'Any',
    isAccessibleForFree: true,
    inLanguage: ['en', 'zh-Hant', 'zh-Hans', 'ja', 'ko'],
    isPartOf: {
      '@type': 'WebApplication',
      name: SITE_NAME,
      url: `${base}/`,
    },
  };

  return {
    title,
    description,
    canonical,
    ogType: 'website',
    ogImage,
    ogImageType: 'image/png',
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt,
    twitterCard: 'summary_large_image',
    jsonLdScript: safeJsonLdScript(jsonLd),
  };
}

export const load: PageServerLoad = async ({ url, locals }) => {
  if (!locals.myFontEnabled) {
    throw error(404, 'Not found');
  }
  const origin = locals.isProductionHost ? CANONICAL_ORIGIN : url.origin;
  return {
    seo: _buildMyFontSeo(origin),
    sessionSeed: Math.floor(Math.random() * 0x7fffffff),
  };
};
