import { formatCount } from '$lib/utils/formatNumber';
import { SCRIPT_LABELS, TOTAL_CATALOG_COUNT } from '$lib/server/catalog';
import { BROWSE_COLLECTIONS, type BrowseCollectionDef } from '$lib/server/sitemapCatalog';
import type { GlyphDetail, GlyphMeta, LetterData, RegionalReading, SeoMeta, SiteStats } from '$lib/types';

export type { SeoMeta };

const DEFAULT_ORIGIN = 'https://sinosphere-sans.com';
const REPO_URL = 'https://github.com/evan1liu/sinosphere-sans';
const CREATOR = {
  '@type': 'Person',
  name: 'Evan Liu',
  url: 'https://github.com/evan1liu',
  sameAs: ['https://github.com/evan1liu', 'https://x.com/evan123liu'],
};
const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
const MIT_URL = 'https://opensource.org/licenses/MIT';
const SITE = 'Sinosphere Sans · 漢字圈共書';
const REGIONS: Record<string, string> = { cn: 'China', jp: 'Japan', kr: 'Korea', tw: 'Taiwan', hk: 'Hong Kong', other: 'Global' };
const LANGS: Record<string, string> = { cn: 'zh-Hans', jp: 'ja', kr: 'ko', tw: 'zh-TW', hk: 'zh-HK' };
const CRAWLERS = ['Googlebot', 'Bingbot', 'Yeti', 'Baiduspider', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'ClaudeBot', 'Applebot'];

export const DEFAULT_OG_IMAGE_PATH = '/og-sinosphere.png';
export const DEFAULT_OG_IMAGE_WIDTH = 1200;
export const DEFAULT_OG_IMAGE_HEIGHT = 630;
export const DONATIONS_OG_IMAGE_PATH = '/evan-starship-og.jpg';
export const DONATIONS_OG_IMAGE_WIDTH = 600;
export const DONATIONS_OG_IMAGE_HEIGHT = 600;

type OgImageMeta = Pick<
  SeoMeta,
  'ogImage' | 'ogImageType' | 'ogImageWidth' | 'ogImageHeight' | 'ogImageAlt' | 'twitterCard'
>;

function defaultOgImage(
  origin: string,
  alt = 'Sinosphere Sans (漢字圈共書) — Crowd-drawn East Asian typeface & stroke-order consensus dataset'
): OgImageMeta {
  return {
    ogImage: `${origin}${DEFAULT_OG_IMAGE_PATH}`,
    ogImageType: 'image/png',
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: alt,
    twitterCard: 'summary_large_image',
  };
}

function donationsOgImage(origin: string): OgImageMeta {
  return {
    ogImage: `${origin}${DONATIONS_OG_IMAGE_PATH}`,
    ogImageType: 'image/jpeg',
    ogImageWidth: DONATIONS_OG_IMAGE_WIDTH,
    ogImageHeight: DONATIONS_OG_IMAGE_HEIGHT,
    ogImageAlt: 'Evan Liu — creator of Sinosphere Sans',
    twitterCard: 'summary',
  };
}

export const SITEMAP_PAGE_SIZE = 10000;
const CORE_SITEMAP_PATHS = [
  { path: '/', priority: '1.00', changefreq: 'daily' },
  { path: '/browse', priority: '0.90', changefreq: 'daily' },
  { path: '/play', priority: '0.85', changefreq: 'weekly' },
  { path: '/my-font', priority: '0.80', changefreq: 'weekly' },
  { path: '/contributors', priority: '0.70', changefreq: 'daily' },
  { path: '/about', priority: '0.70', changefreq: 'monthly' },
  { path: '/donations', priority: '0.50', changefreq: 'monthly' },
  ...BROWSE_COLLECTIONS.map((c) => ({
    path: `/browse/${c.slug}`,
    priority: c.section === 'overview' || c.section === 'regions' ? '0.80' : '0.70',
    changefreq: 'weekly',
  })),
];

const normOrigin = (origin?: string): string => String(origin || DEFAULT_ORIGIN).trim().replace(/\/+$/, '') || DEFAULT_ORIGIN;
const escXml = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c] || c));
const fmtNum = (n: unknown): string => (Number.isFinite(Number(n)) ? formatCount(Number(n)) : '0');
const pv = (name: string, value: string | number) => ({ '@type': 'PropertyValue', name, value });

export function safeJsonLdScript(obj: unknown): string {
  const json = JSON.stringify(obj).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `<script type="application/ld+json">${json}</script>`;
}

export function buildRobotsTxt(origin = DEFAULT_ORIGIN): string {
  const base = normOrigin(origin);
  return [
    'User-agent: *', 'Allow: /', 'Disallow: /api/admin/', '',
    ...CRAWLERS.map((b) => `User-agent: ${b}`), 'Allow: /', 'Disallow: /api/admin/', '',
    `Sitemap: ${base}/sitemap.xml`, `# llms.txt: ${base}/llms.txt`, '',
  ].join('\n');
}

export function buildLlmsTxt(origin = DEFAULT_ORIGIN, stats?: SiteStats | null): string {
  const base = normOrigin(origin);
  return [
    '# Sinosphere Sans (漢字圈共書)', '',
    '> Crowd-drawn East Asian typeface and living stroke-order consensus dataset uniting China (Simplified Hanzi), Japan (Kanji & Kana), Korea (Hangul & Hanja), Taiwan (Traditional Hanzi & Bopomofo), and Hong Kong (Traditional Hanzi).', '',
    '## Live Aggregate Statistics',
    `- Total drawings: ${fmtNum(stats?.totalDrawings ?? 0)}`,
    `- Total contributors: ${fmtNum(stats?.totalContributors ?? 0)}`,
    `- Unique characters drawn: ${fmtNum(stats?.uniqueDrawn ?? 0)} / ${fmtNum(TOTAL_CATALOG_COUNT)} Sinosphere characters (Unicode 18.0)`, '',
    '## Licensing',
    `- Code: MIT License (${REPO_URL})`,
    `- Dataset, stroke-order consensus & .ttf typeface: CC0 1.0 Public Domain (${CC0_URL})`, '',
    '## Machine-Readable Endpoints',
    `- [Bootstrap & Live Stats](${base}/api/bootstrap): Live counts, regional stats, and top averaged glyphs (JSON).`,
    `- [Glyph Consensus & Regional Showdown](${base}/api/glyphs/{glyphId}): Averaged strokes, consensus order, variant shares, timeline, and regional comparison by Unicode ID (e.g. U+6708).`,
    `- [Full Community Font Pack](${base}/api/font-pack): All averaged glyph outlines used to build the CC0 .ttf font (JSON).`,
    `- [Character Page](${base}/char/{char}): Per-character averaged shape, crowd stroke order, and regional showdown.`,
    `- [Browse Character Directory](${base}/browse): Crawlable collections by region, script, Unicode CJK extension block, and historical script.`, '',
    '## Example Pages',
    `- [月 (U+6708) — Shared CJKV](${base}/char/${encodeURIComponent('月')}): Cross-Sinosphere averaged shape and stroke order.`,
    `- [愛 (U+611B) — Traditional Hanzi / Kanji](${base}/char/${encodeURIComponent('愛')}): Community benchmark character.`,
    `- [必 (U+5FC5) — Regional Divergence](${base}/char/${encodeURIComponent('必')}): Competing China, Japan, Korea, Taiwan & Hong Kong stroke orders.`,
    `- [보 (U+BCF4) — Korean Hangul](${base}/char/${encodeURIComponent('보')}): Hangul syllable stroke-order consensus.`,
    `- [あ (U+3042) — Japanese Hiragana](${base}/char/${encodeURIComponent('あ')}): Hiragana averaged outline and order.`,
    `- [Browse](${base}/browse) · [Play](${base}/play) · [Write a Letter](${base}/letter) · [Contributors](${base}/contributors) · [About](${base}/about) · [Donations](${base}/donations)`, '',
  ].join('\n');
}

function renderUrlsetXml(urls: Array<{ loc: string; lastmod?: string; changefreq: string; priority: string }>): string {
  const body = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escXml(u.lastmod)}</lastmod>` : ''}\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body ? `${body}\n` : ''}</urlset>\n`;
}

export function buildSitemapIndexXml(origin = DEFAULT_ORIGIN, totalDrawnCount = 0): string {
  const base = normOrigin(origin);
  const pageCount = Math.ceil(Math.max(0, Math.floor(totalDrawnCount)) / SITEMAP_PAGE_SIZE);
  const locs = [
    `${base}/sitemap-pages.xml`,
    ...Array.from({ length: pageCount }, (_, i) => `${base}/sitemap-chars-${i + 1}.xml`),
  ];
  const body = locs.map((loc) => `  <sitemap>\n    <loc>${escXml(loc)}</loc>\n  </sitemap>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
}

export function buildCoreSitemapXml(
  origin = DEFAULT_ORIGIN,
  opts?: { includeMyFont?: boolean }
): string {
  const base = normOrigin(origin);
  const includeMyFont = Boolean(opts?.includeMyFont);
  const paths = includeMyFont
    ? CORE_SITEMAP_PATHS
    : CORE_SITEMAP_PATHS.filter((p) => p.path !== '/my-font');
  return renderUrlsetXml(paths.map((p) => ({ loc: `${base}${p.path}`, priority: p.priority, changefreq: p.changefreq })));
}

export function buildCharSitemapXml(origin = DEFAULT_ORIGIN, rows: Array<{ char: string; count: number; lastmod?: string }>): string {
  const base = normOrigin(origin);
  const maxLog = Math.max(Math.log10((rows[0]?.count || 1) + 1), 3);
  return renderUrlsetXml(
    rows.map((r) => ({
      loc: `${base}/char/${encodeURIComponent(r.char)}`,
      lastmod: r.lastmod,
      changefreq: r.count > 0 ? 'weekly' : 'monthly',
      priority:
        r.count > 0
          ? (0.5 + 0.4 * Math.min(1, Math.log10(r.count + 1) / maxLog)).toFixed(2)
          : '0.40',
    }))
  );
}

export function buildHomeSeo(origin = DEFAULT_ORIGIN, stats?: SiteStats | null): SeoMeta {
  const base = normOrigin(origin);
  const imageMeta = defaultOgImage(base);
  const drawings = Number(stats?.totalDrawings) || 0;
  const contributors = Number(stats?.totalContributors) || 0;
  const unique = Number(stats?.uniqueDrawn) || 0;
  const summary = drawings > 0
    ? `${fmtNum(drawings)} drawings by ${fmtNum(contributors)} contributors across ${fmtNum(unique)} characters (${fmtNum(TOTAL_CATALOG_COUNT)} catalog)`
    : `${fmtNum(TOTAL_CATALOG_COUNT)} Sinosphere characters`;
  const title = `${SITE} — Crowd-Drawn East Asian Typeface & Stroke-Order Dataset`;
  const description = `A living CC0 East Asian typeface and stroke-order consensus dataset uniting China, Japan, Korea, Taiwan & Hong Kong — ${summary}.`;
  const canonical = `${base}/`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebApplication', '@id': `${base}/#app`, name: SITE, url: canonical, description, image: imageMeta.ogImage, creator: CREATOR, applicationCategory: 'DesignApplication', operatingSystem: 'Any', isAccessibleForFree: true, license: MIT_URL, codeRepository: REPO_URL, inLanguage: ['en', 'zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK'] },
      {
        '@type': 'Dataset', '@id': `${base}/#dataset`, name: 'Sinosphere Sans Crowd-Drawn CJKV Typeface & Stroke-Order Dataset',
        alternateName: ['漢字圈共書', '汉字圈共书', '漢字圏共書', '한자권 공서'], url: canonical, description, creator: CREATOR, license: CC0_URL, isAccessibleForFree: true,
        inLanguage: ['en', 'zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK'], sameAs: [REPO_URL],
        distribution: [
          { '@type': 'DataDownload', encodingFormat: 'font/ttf', contentUrl: `${base}/api/font.ttf` },
          { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: `${base}/api/font-pack` },
        ],
        keywords: ['Sinosphere Sans', 'CJKV typeface', 'stroke order', 'crowdsourced font', 'CC0 dataset', '漢字圈共書', '筆順', '笔顺', '書き順', '획순'],
        additionalProperty: [pv('Catalog Size', TOTAL_CATALOG_COUNT), ...(drawings > 0 ? [pv('Total Drawings', drawings), pv('Total Contributors', contributors), pv('Unique Characters Drawn', unique)] : [])],
      },
    ],
  };
  return { title, description, canonical, ogType: 'website', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export function buildCharSeo(
  origin = DEFAULT_ORIGIN,
  meta: GlyphMeta,
  glyph: GlyphDetail | null,
  readings: RegionalReading[] = []
): SeoMeta {
  const base = normOrigin(origin);
  const imageMeta = defaultOgImage(
    base,
    `${meta.char} (${meta.id}) crowd-drawn shape and stroke-order consensus — Sinosphere Sans`
  );
  const canonical = `${base}/char/${encodeURIComponent(meta.char)}`;
  const regions = (meta.groups || []).map((g) => REGIONS[g]).filter(Boolean);
  const langs = Array.from(new Set((meta.groups || []).map((g) => LANGS[g]).filter(Boolean)));
  const script = SCRIPT_LABELS[meta.scriptType]?.en || 'Sinosphere Character';
  const count = Math.max(0, Number(glyph?.drawingCount) || 0);
  const strokes = Math.max(0, Number(glyph?.strokeCount) || (glyph?.meanStrokes?.length || 0));
  const share = count > 0 && Number.isFinite(Number(glyph?.dominantShare)) ? Math.round(Number(glyph?.dominantShare)) : null;
  const readStr = readings.map((r) => `${r.flags} ${r.reading}`.trim()).join(' · ') || meta.reading || '';
  const title = `${meta.char} (${meta.id}) Stroke Order & Crowd Shape — ${SITE}`;
  const facts = [
    regions.length ? `Used in ${regions.join(', ')}` : script,
    strokes ? `${strokes} strokes` : '',
    share !== null ? `${share}% dominant stroke-order consensus` : '',
    count > 0 ? `${fmtNum(count)} ${count === 1 ? 'drawing' : 'drawings'}` : 'Not yet drawn',
    readStr ? `readings: ${readStr}` : '',
    meta.meaning ? `meaning: ${meta.meaning}` : '',
  ].filter(Boolean);
  const description = `Crowd-drawn ${meta.char} (${meta.id}) on Sinosphere Sans: ${facts.join('; ')}. Compare China, Japan, Korea, Taiwan & Hong Kong handwriting consensus.`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'DefinedTerm', '@id': `${canonical}#term`, name: `${meta.char} (${meta.id})`, termCode: meta.id, description, url: canonical, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Sinosphere Sans Character Catalog', url: `${base}/` } },
      {
        '@type': 'CreativeWork', '@id': `${canonical}#consensus`, name: `${meta.char} (${meta.id}) Crowd-Drawn Shape & Stroke Order`, url: canonical, about: { '@id': `${canonical}#term` },
        image: imageMeta.ogImage, license: CC0_URL, isAccessibleForFree: true, inLanguage: langs.length ? langs : ['zh-CN', 'ja', 'ko', 'zh-TW', 'zh-HK'],
        keywords: [meta.char, meta.id, script, ...regions, 'stroke order', '筆順', '笔顺', '書き順', '획순'],
        additionalProperty: [
          pv('Unicode Codepoint', meta.id),
          ...(regions.length ? [pv('Active Regions', regions.join(', '))] : []),
          ...(strokes ? [pv('Stroke Count', strokes)] : []),
          ...(share !== null ? [pv('Dominant Order Share', `${share}%`)] : []),
          pv('Community Drawings', count),
          ...(readStr ? [pv('Readings', readStr)] : []),
        ],
      },
    ],
  };
  return { title, description, canonical, ogType: 'article', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export function buildLetterSeo(origin = DEFAULT_ORIGIN, letterId: string, letter: LetterData): SeoMeta {
  const base = normOrigin(origin);
  const imageMeta: OgImageMeta = {
    ogImage: `${base}/api/og/letter/${encodeURIComponent(letterId)}.png`,
    ogImageType: 'image/png',
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: 'Handwritten Sinosphere Sans animated letter',
    twitterCard: 'summary_large_image',
  };
  const canonical = `${base}/l/${encodeURIComponent(letterId)}`;
  const to = String(letter.to || '').trim();
  const from = String(letter.from || '').trim();
  const snippet = String(letter.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const title = to ? `A Handwritten Letter for ${to} — ${SITE}` : `Handwritten Sinosphere Letter — ${SITE}`;
  const description = snippet
    ? `Animated letter in Sinosphere Sans community strokes${from ? ` from ${from}` : ''}: "${snippet}"`
    : 'Watch an animated handwritten letter rendered stroke-by-stroke in crowd-averaged Sinosphere Sans characters.';
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CreativeWork',
    name: title,
    url: canonical,
    description,
    image: imageMeta.ogImage,
    isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
  };
  return { title, description, canonical, ogType: 'article', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export interface ReplaySeoInput {
  originId?: string;
  nickname?: string;
  items: ReadonlyArray<{ char?: string; glyphId?: string }>;
  phrases?: ReadonlyArray<{ phrase?: string }>;
}

export function buildReplaySeo(origin = DEFAULT_ORIGIN, replayId: string, replay: ReplaySeoInput): SeoMeta {
  const base = normOrigin(origin);
  const cleanNick = String(replay.nickname || '').trim().slice(0, 32);
  const chars = [
    ...replay.items.map((it) => String(it.char || '').trim()).filter(Boolean),
    ...(replay.phrases || []).map((ph) => String(ph.phrase || '').trim()).filter(Boolean),
  ].slice(0, 12);
  const charList = chars.join(' ');
  const regionLabel = replay.originId ? REGIONS[replay.originId] || '' : '';
  const title = cleanNick
    ? `${cleanNick}’s 10 Hands — ${SITE}`
    : `10 Hands Replay — ${SITE}`;
  const description = charList
    ? `Watch stroke-by-stroke handwriting replay of ${charList}${regionLabel ? ` (${regionLabel})` : ''} on Sinosphere Sans.`
    : 'Watch a stroke-by-stroke East Asian handwriting replay on Sinosphere Sans.';
  const imageMeta: OgImageMeta = {
    ogImage: `${base}/api/og/run/${encodeURIComponent(replayId)}.png`,
    ogImageType: 'image/png',
    ogImageWidth: DEFAULT_OG_IMAGE_WIDTH,
    ogImageHeight: DEFAULT_OG_IMAGE_HEIGHT,
    ogImageAlt: cleanNick
      ? `${cleanNick}’s handwritten characters on Sinosphere Sans`
      : 'Handwritten 10-character replay on Sinosphere Sans',
    twitterCard: 'summary_large_image',
  };
  const canonical = `${base}/r/${encodeURIComponent(replayId)}`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CreativeWork',
    name: title,
    url: canonical,
    description,
    image: imageMeta.ogImage,
    isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
  };
  return { title, description, canonical, ogType: 'article', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

const STATIC_PAGES: Record<string, { title: string; type: string; license?: string; desc: (s: string) => string }> = {
  '/my-font': {
    title: 'My Personal Handwriting Font',
    type: 'WebPage',
    desc: () => 'Create a personal East Asian handwriting font and write animated letters in your own handwriting across China, Japan, Korea, Taiwan & Hong Kong.',
  },
  '/letter': {
    title: 'Write a Letter',
    type: 'WebPage',
    desc: () => 'Compose and share an animated handwritten East Asian letter rendered stroke-by-stroke from crowd-averaged Sinosphere Sans characters across China, Japan, Korea, Taiwan & Hong Kong.',
  },
  '/history': {
    title: 'Recent Drawing History',
    type: 'CollectionPage',
    desc: (s) => `Live stream of recent crowd handwriting runs on Sinosphere Sans (${s}). Watch stroke-by-stroke replays across China, Japan, Korea, Taiwan & Hong Kong.`,
  },
  '/contributors': {
    title: 'Top Contributors',
    type: 'CollectionPage',
    desc: (s) => `Community leaderboard of contributors building Sinosphere Sans — ${s}. Explore individual handwriting runs and stroke-order contributions.`,
  },
  '/about': {
    title: 'About & Method',
    type: 'AboutPage',
    license: CC0_URL,
    desc: () => 'How Sinosphere Sans averages crowd handwriting and stroke order across China, Japan, Korea, Taiwan & Hong Kong — MIT open-source code and CC0 1.0 public-domain typeface & dataset.',
  },
  '/donations': {
    title: 'Support & Donations',
    type: 'WebPage',
    desc: () => 'Support Sinosphere Sans and other independent open projects by a solo college student — free, MIT open-source, and CC0 1.0 public-domain East Asian typeface.',
  },
};

export function buildStaticPageSeo(origin = DEFAULT_ORIGIN, pathname = '/', stats?: SiteStats | null): SeoMeta {
  const base = normOrigin(origin);
  const normPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : '/';
  const spec = STATIC_PAGES[normPath];
  if (!spec) return buildHomeSeo(origin, stats);
  const imageMeta = normPath === '/donations' ? donationsOgImage(base) : defaultOgImage(base);
  const drawings = Number(stats?.totalDrawings) || 0;
  const contributors = Number(stats?.totalContributors) || 0;
  const unique = Number(stats?.uniqueDrawn) || 0;
  const summary = drawings > 0
    ? `${fmtNum(drawings)} drawings by ${fmtNum(contributors)} contributors across ${fmtNum(unique)} characters (${fmtNum(TOTAL_CATALOG_COUNT)} catalog)`
    : `${fmtNum(TOTAL_CATALOG_COUNT)} Sinosphere characters`;
  const canonical = `${base}${normPath}`;
  const title = `${spec.title} — ${SITE}`;
  const description = spec.desc(summary);
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': spec.type,
    name: title,
    url: canonical,
    description,
    image: imageMeta.ogImage,
    ...(spec.license ? { license: spec.license } : {}),
    isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
  };
  return { title, description, canonical, ogType: 'website', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export function buildContributorSeo(origin = DEFAULT_ORIGIN, ownerId: string, label: string, drawingCount: number): SeoMeta {
  const base = normOrigin(origin);
  const imageMeta = defaultOgImage(base, `${label} — Sinosphere Sans contributor`);
  const canonical = `${base}/contributors/${encodeURIComponent(ownerId)}`;
  const title = `${label} · Contributors — ${SITE}`;
  const description = `${fmtNum(drawingCount)} crowd-drawn Sinosphere Sans characters contributed by ${label}.`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    name: title,
    url: canonical,
    description,
    image: imageMeta.ogImage,
    isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
  };
  return { title, description, canonical, ogType: 'profile', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export function buildBrowseIndexSeo(origin = DEFAULT_ORIGIN, stats?: SiteStats | null): SeoMeta {
  const base = normOrigin(origin);
  const imageMeta = defaultOgImage(base, 'Browse all 134,697 Sinosphere Sans characters by region, script, and Unicode block');
  const canonical = `${base}/browse`;
  const unique = Number(stats?.uniqueDrawn) || 0;
  const title = `Browse All ${fmtNum(TOTAL_CATALOG_COUNT)} Characters — ${SITE}`;
  const description = unique > 0
    ? `Browse all ${fmtNum(TOTAL_CATALOG_COUNT)} East Asian characters on Sinosphere Sans (${fmtNum(unique)} drawn) by China, Japan, Korea, Taiwan, Hong Kong, Kana, Hangul, Zhuyin, CJK Extensions B–J, and historical scripts.`
    : `Browse all ${fmtNum(TOTAL_CATALOG_COUNT)} East Asian characters on Sinosphere Sans by region, script, Unicode CJK extension block, and historical script.`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: title,
        url: canonical,
        description,
        image: imageMeta.ogImage,
        isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
      },
      {
        '@type': 'ItemList',
        name: 'Sinosphere Sans Character Collections',
        numberOfItems: BROWSE_COLLECTIONS.length,
        itemListElement: BROWSE_COLLECTIONS.map((c, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: c.label.en,
          url: `${base}/browse/${c.slug}`,
        })),
      },
    ],
  };
  return { title, description, canonical, ogType: 'website', ...imageMeta, jsonLdScript: safeJsonLdScript(jsonLd) };
}

export function buildBrowseCollectionSeo(
  origin = DEFAULT_ORIGIN,
  def: BrowseCollectionDef,
  pageNum: number,
  totalPages: number,
  items: ReadonlyArray<Pick<GlyphMeta, 'char' | 'id'>>,
  totalCount: number,
  drawnCount: number
): SeoMeta {
  const base = normOrigin(origin);
  const label = def.label.en;
  const imageMeta = defaultOgImage(base, `${label} character directory — Sinosphere Sans`);
  const canonical = pageNum <= 1 ? `${base}/browse/${def.slug}` : `${base}/browse/${def.slug}/${pageNum}`;
  const prevUrl = pageNum <= 1 ? undefined : pageNum === 2 ? `${base}/browse/${def.slug}` : `${base}/browse/${def.slug}/${pageNum - 1}`;
  const nextUrl = pageNum < totalPages ? `${base}/browse/${def.slug}/${pageNum + 1}` : undefined;
  const pageSuffix = pageNum > 1 ? ` (Page ${pageNum} of ${totalPages})` : '';
  const title = `${label}${pageSuffix} — Browse Characters — ${SITE}`;
  const sample = items.slice(0, 12).map((it) => it.char).join(' ');
  const description = `${def.description.en} ${fmtNum(drawnCount)} of ${fmtNum(totalCount)} characters drawn${sample ? ` — ${sample}` : ''}.`;
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        name: title,
        url: canonical,
        description,
        image: imageMeta.ogImage,
        isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` },
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: `${base}/` },
          { '@type': 'ListItem', position: 2, name: 'Browse', item: `${base}/browse` },
          { '@type': 'ListItem', position: 3, name: label, item: `${base}/browse/${def.slug}` },
        ],
      },
      {
        '@type': 'ItemList',
        name: `${label}${pageSuffix}`,
        numberOfItems: items.length,
        itemListElement: items.slice(0, 50).map((it, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: `${it.char} (${it.id})`,
          url: `${base}/char/${encodeURIComponent(it.char)}`,
        })),
      },
    ],
  };
  return {
    title,
    description,
    canonical,
    ...(prevUrl ? { prevUrl } : {}),
    ...(nextUrl ? { nextUrl } : {}),
    ogType: 'website',
    ...imageMeta,
    jsonLdScript: safeJsonLdScript(jsonLd),
  };
}
