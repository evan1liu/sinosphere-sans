import { CATALOG_BY_CHAR, CATALOG_BY_ID, SCRIPT_LABELS, TOTAL_CATALOG_COUNT } from '../shared/catalog.js';

const DEFAULT_ORIGIN = 'https://sinosphere-sans.com';
const REPO_URL = 'https://github.com/evan1liu/sinosphere-sans';
const CC0_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';
const MIT_URL = 'https://opensource.org/licenses/MIT';
const SITE = 'Sinosphere Sans · 漢字圈共書';
const REGIONS = { cn: 'China', jp: 'Japan', kr: 'Korea', tw: 'Taiwan', hk: 'Hong Kong', other: 'Global' };
const LANGS = { cn: 'zh-Hans', jp: 'ja', kr: 'ko', tw: 'zh-Hant', hk: 'zh-Hant' };
const CRAWLERS = ['Googlebot', 'Bingbot', 'Yeti', 'Baiduspider', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'Claude-SearchBot', 'ClaudeBot', 'Applebot'];
const SHOWCASE_CHARS = ['愛', '月', '必', '永', '水', '木', '火', '心', '人', '日', '山', '川', '보', '한', '가', 'あ', 'の', '書', '龍', '花'];
const STATIC_PAGES = {
  '/letter': { title: 'Write a Letter', type: 'WebPage', desc: () => 'Compose and share an animated handwritten East Asian letter rendered stroke-by-stroke from crowd-averaged Sinosphere Sans characters across China, Japan, Korea, Taiwan & Hong Kong.' },
  '/history': { title: 'Recent Drawing History', type: 'CollectionPage', desc: (s) => `Live stream of recent crowd handwriting runs on Sinosphere Sans (${s}). Watch stroke-by-stroke replays across China, Japan, Korea, Taiwan & Hong Kong.` },
  '/contributors': { title: 'Top Contributors', type: 'CollectionPage', desc: (s) => `Community leaderboard of contributors building Sinosphere Sans — ${s}. Explore individual handwriting runs and stroke-order contributions.` },
  '/about': { title: 'About & Method', type: 'AboutPage', license: CC0_URL, desc: () => 'How Sinosphere Sans averages crowd handwriting and stroke order across China, Japan, Korea, Taiwan & Hong Kong — MIT open-source code and CC0 1.0 public-domain typeface & dataset.' },
  '/donations': { title: 'Support & Donations', type: 'WebPage', desc: () => 'Support hosting and infrastructure for Sinosphere Sans, a free MIT open-source and CC0 1.0 public-domain crowd-drawn East Asian typeface and stroke-order dataset.' },
};
const normPathname = (p) => { const s = String(p || '/') || '/'; return s.length > 1 ? s.replace(/\/+$/, '') || '/' : '/'; };

const normOrigin = (origin, url) => {
  const raw = String(origin || '').trim().replace(/\/+$/, '');
  if (raw) return raw;
  try { return new URL(String(url || '')).origin.replace(/\/+$/, ''); } catch { return DEFAULT_ORIGIN; }
};
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const escXml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const safeJsonLd = (o) => JSON.stringify(o).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const fmtNum = (n) => (Number.isFinite(Number(n)) ? Number(n).toLocaleString('en-US') : '0');
const pv = (name, value) => ({ '@type': 'PropertyValue', name, value });

function fmtOrder(order) {
  const arr = Array.isArray(order) ? order : typeof order === 'string' && order.trim() ? order.trim().split(/[-,\s]+/).map(Number) : [];
  return arr.length > 0 && arr.every((n) => Number.isInteger(n) && n >= 0) ? arr.map((n) => n + 1).join(' → ') : '';
}

function fmtReadings(readings, fallback = '') {
  if (Array.isArray(readings)) {
    const out = readings.map((r) => (typeof r === 'string' ? r.trim() : [r?.flags || REGIONS[r?.region] || '', r?.reading || ''].filter(Boolean).join(' ').trim())).filter(Boolean);
    if (out.length) return out.join(' · ');
  } else if (readings && typeof readings === 'object') {
    const out = Object.entries(readings).filter(([, v]) => typeof v === 'string' && v.trim()).map(([k, v]) => `${REGIONS[k] || k}: ${v.trim()}`);
    if (out.length) return out.join(' · ');
  } else if (typeof readings === 'string' && readings.trim()) return readings.trim();
  return String(fallback || '').trim();
}

export function extractCharPathToken(pathname) {
  const m = /^\/char\/([^/]+)\/?$/.exec(String(pathname || ''));
  if (!m) return '';
  try { return decodeURIComponent(m[1]).trim(); } catch { return ''; }
}

export function resolveCatalogToken(rawToken) {
  const tok = String(rawToken || '').trim();
  if (!tok) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(tok)) return CATALOG_BY_ID[tok.toUpperCase()] || null;
  const chars = Array.from(tok);
  return chars.length === 1 ? CATALOG_BY_CHAR[chars[0]] || null : CATALOG_BY_ID[tok.toUpperCase()] || null;
}

function resolveGlyph(urlObj, glyphState) {
  let meta = resolveCatalogToken(extractCharPathToken(urlObj.pathname)) || resolveCatalogToken(urlObj.searchParams.get('char') || urlObj.searchParams.get('g') || '');
  if (!meta && glyphState?.glyphId) meta = CATALOG_BY_ID[String(glyphState.glyphId).toUpperCase()] || null;
  if (!meta && glyphState?.char) meta = CATALOG_BY_CHAR[Array.from(String(glyphState.char))[0]] || null;
  if (!meta && !glyphState?.char) return null;
  const char = meta?.char || Array.from(String(glyphState.char))[0];
  return { meta, char, codepoint: meta?.id || `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}` };
}

function renderNoscriptNav(includeHome = true) {
  const links = [...(includeHome ? [['/', 'Sinosphere Sans']] : []), ['/letter', 'Write a Letter'], ['/history', 'History'], ['/contributors', 'Contributors'], ['/about', 'About'], ['/donations', 'Donations']];
  return `<nav aria-label="Primary navigation">${links.map(([h, l]) => `<a href="${h}">${escHtml(l)}</a>`).join(' · ')}</nav>`;
}

function renderCharLinks(topChars, { exclude = '', limit = 80 } = {}) {
  const seen = new Set(exclude ? [exclude] : []), out = [];
  for (const item of [...(Array.isArray(topChars) ? topChars : []), ...SHOWCASE_CHARS]) {
    const ch = typeof item === 'string' ? item.trim() : typeof item?.char === 'string' ? item.char.trim() : '';
    if (!ch || seen.has(ch)) continue;
    seen.add(ch); out.push(ch);
    if (out.length >= limit) break;
  }
  return out.length ? `<section aria-label="Popular characters"><h2>Popular characters</h2><p>${out.map((ch) => `<a href="/char/${encodeURIComponent(ch)}">${escHtml(ch)}</a>`).join(' ')}</p></section>` : '';
}

export function buildRobotsTxt(origin = DEFAULT_ORIGIN) {
  const base = normOrigin(origin);
  return [
    'User-agent: *', 'Allow: /', 'Disallow: /api/admin/', '',
    ...CRAWLERS.map((b) => `User-agent: ${b}`), 'Allow: /', 'Disallow: /api/admin/', '',
    `Sitemap: ${base}/sitemap.xml`, `# llms.txt: ${base}/llms.txt`, '',
  ].join('\n');
}

export function buildLlmsTxt(origin = DEFAULT_ORIGIN, stats = {}) {
  const base = normOrigin(origin);
  return [
    '# Sinosphere Sans (漢字圈共書)', '',
    '> Crowd-drawn East Asian typeface and living stroke-order consensus dataset uniting China (Simplified Hanzi), Japan (Kanji & Kana), Korea (Hangul & Hanja), Taiwan (Traditional Hanzi & Bopomofo), and Hong Kong (Traditional Hanzi).', '',
    '## Live Aggregate Statistics',
    `- Total drawings: ${fmtNum(stats?.totalDrawings ?? 0)}`,
    `- Total contributors: ${fmtNum(stats?.totalContributors ?? 0)}`,
    `- Unique characters drawn: ${fmtNum(stats?.uniqueDrawn ?? 0)} / ${fmtNum(stats?.catalogCount ?? TOTAL_CATALOG_COUNT)} Sinosphere characters (Unicode 16.0)`, '',
    '## Licensing',
    `- Code: MIT License (${REPO_URL})`,
    `- Dataset, stroke-order consensus & .ttf typeface: CC0 1.0 Public Domain (${CC0_URL})`, '',
    '## Machine-Readable Endpoints',
    `- [Bootstrap & Live Stats](${base}/api/bootstrap): Live counts, regional stats, and top averaged glyphs (JSON).`,
    `- [Glyph Consensus & Regional Showdown](${base}/api/glyphs/{glyphId}): Averaged strokes, consensus order, variant shares, timeline, and regional comparison by Unicode ID (e.g. U+6708).`,
    `- [Full Community Font Pack](${base}/api/font-pack): All averaged glyph outlines used to build the CC0 .ttf font (JSON).`,
    `- [Character Page](${base}/char/{char}): Per-character averaged shape, crowd stroke order, and regional showdown.`, '',
    '## Example Pages',
    `- [月 (U+6708) — Shared CJKV](${base}/char/${encodeURIComponent('月')}): Cross-Sinosphere averaged shape and stroke order.`,
    `- [愛 (U+611B) — Traditional Hanzi / Kanji](${base}/char/${encodeURIComponent('愛')}): Community benchmark character.`,
    `- [必 (U+5FC5) — Regional Divergence](${base}/char/${encodeURIComponent('必')}): Competing China, Japan, Korea, Taiwan & Hong Kong stroke orders.`,
    `- [보 (U+BCF4) — Korean Hangul](${base}/char/${encodeURIComponent('보')}): Hangul syllable stroke-order consensus.`,
    `- [あ (U+3042) — Japanese Hiragana](${base}/char/${encodeURIComponent('あ')}): Hiragana averaged outline and order.`,
    `- [Write a Letter](${base}/letter) · [History](${base}/history) · [Contributors](${base}/contributors) · [About](${base}/about) · [Donations](${base}/donations)`, '',
  ].join('\n');
}

export const SITEMAP_PAGE_SIZE = 10000;

const CORE_SITEMAP_PATHS = [
  { path: '/', priority: '1.00', changefreq: 'daily' },
  { path: '/letter', priority: '0.80', changefreq: 'weekly' },
  { path: '/history', priority: '0.80', changefreq: 'daily' },
  { path: '/contributors', priority: '0.70', changefreq: 'daily' },
  { path: '/about', priority: '0.70', changefreq: 'monthly' },
  { path: '/donations', priority: '0.50', changefreq: 'monthly' },
];

function renderUrlsetXml(urls) {
  const body = urls
    .map(
      (u) =>
        `  <url>\n    <loc>${escXml(u.loc)}</loc>${u.lastmod ? `\n    <lastmod>${escXml(u.lastmod)}</lastmod>` : ''}\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body ? `${body}\n` : ''}</urlset>\n`;
}

function normalizeSitemapRows(glyphRows, { minCount = 0, limit = SITEMAP_PAGE_SIZE } = {}) {
  const seen = new Set();
  const rows = [];
  for (const r of Array.isArray(glyphRows) ? glyphRows : []) {
    const char = typeof r?.char === 'string' ? r.char.trim() : '';
    const count = Math.max(0, Number(r?.drawing_count ?? r?.drawingCount ?? r?.count) || 0);
    if (!char || count < minCount || seen.has(char)) continue;
    seen.add(char);
    const rawMod = String(r.updated_at || r.updatedAt || r.lastmod || '').trim();
    rows.push({
      char,
      glyphId: String(r.glyph_id || r.glyphId || ''),
      count,
      lastmod: /^\d{4}-\d{2}-\d{2}(?:$|[T\s])/.test(rawMod) ? rawMod.slice(0, 10) : '',
    });
  }
  rows.sort((a, b) => (b.count - a.count) || (a.glyphId < b.glyphId ? -1 : a.glyphId > b.glyphId ? 1 : 0));
  return rows.slice(0, limit);
}

export function buildSitemapIndexXml(origin = DEFAULT_ORIGIN, totalDrawnCount = 0) {
  const base = normOrigin(origin);
  const total = Math.max(0, Math.floor(Number(totalDrawnCount) || 0));
  const pageCount = Math.ceil(total / SITEMAP_PAGE_SIZE);
  const locs = [
    `${base}/sitemap-pages.xml`,
    ...Array.from({ length: pageCount }, (_, i) => `${base}/sitemap-chars-${i + 1}.xml`),
  ];
  const body = locs.map((loc) => `  <sitemap>\n    <loc>${escXml(loc)}</loc>\n  </sitemap>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`;
}

export function buildCoreSitemapXml(origin = DEFAULT_ORIGIN) {
  const base = normOrigin(origin);
  return renderUrlsetXml(
    CORE_SITEMAP_PATHS.map((p) => ({ loc: `${base}${p.path}`, priority: p.priority, changefreq: p.changefreq }))
  );
}

export function buildCharSitemapXml(origin = DEFAULT_ORIGIN, glyphRows = []) {
  const base = normOrigin(origin);
  const rows = normalizeSitemapRows(glyphRows, { minCount: 1, limit: SITEMAP_PAGE_SIZE });
  const maxLog = Math.max(Math.log10((rows[0]?.count || 1) + 1), 3);
  const urls = rows.map((r) => ({
    loc: `${base}/char/${encodeURIComponent(r.char)}`,
    lastmod: r.lastmod,
    changefreq: 'weekly',
    priority: (0.5 + 0.4 * Math.min(1, Math.log10(r.count + 1) / maxLog)).toFixed(2),
  }));
  return renderUrlsetXml(urls);
}

export function buildSitemapXml(origin = DEFAULT_ORIGIN, glyphRows = []) {
  const base = normOrigin(origin);
  const top = normalizeSitemapRows(glyphRows, { minCount: 0, limit: 1000 });
  const maxLog = Math.log10((top[0]?.count || 1) + 1) || 1;
  const urls = [
    ...CORE_SITEMAP_PATHS.map((p) => ({ loc: `${base}${p.path}`, priority: p.priority, changefreq: p.changefreq })),
    ...top.map((r) => ({
      loc: `${base}/char/${encodeURIComponent(r.char)}`,
      lastmod: r.lastmod,
      changefreq: 'weekly',
      priority: (0.5 + 0.4 * Math.min(1, Math.log10(r.count + 1) / maxLog)).toFixed(2),
    })),
  ];
  return renderUrlsetXml(urls);
}

export function injectDynamicHtmlMeta(html, { origin, url = '/', glyphState = null, stats = null, readings = null, letter = null, topChars = [] } = {}) {
  const base = normOrigin(origin, url);
  let urlObj;
  try { urlObj = url instanceof URL ? url : new URL(String(url || '/'), base); } catch { urlObj = new URL('/', base); }
  const normPath = normPathname(urlObj.pathname);
  const catalogCount = Number(stats?.catalogCount) || TOTAL_CATALOG_COUNT;
  const resolved = resolveGlyph(urlObj, glyphState);
  const letterMatch = /^\/l\/([a-z0-9]{6,16})$/i.exec(normPath);
  const staticSpec = !resolved && !letterMatch && Object.hasOwn(STATIC_PAGES, normPath) ? STATIC_PAGES[normPath] : null;
  let title, desc, canonical, ogType = 'website', jsonLd, noscript;

  if (resolved) {
    const { meta, char, codepoint } = resolved;
    const regions = (meta?.groups || []).map((g) => REGIONS[g]).filter(Boolean);
    const langs = Array.from(new Set((meta?.groups || []).map((g) => LANGS[g]).filter(Boolean)));
    const script = SCRIPT_LABELS[meta?.scriptType]?.en || 'Sinosphere Character';
    const count = Math.max(0, Number(glyphState?.drawingCount) || 0);
    const strokes = Math.max(0, Number(glyphState?.strokeCount) || (Array.isArray(glyphState?.meanStrokes) ? glyphState.meanStrokes.length : 0));
    const order = fmtOrder(glyphState?.consensusOrder);
    const share = count > 0 && Number.isFinite(Number(glyphState?.dominantShare)) ? Math.round(Number(glyphState.dominantShare)) : null;
    const readStr = fmtReadings(readings ?? glyphState?.readings, meta?.reading);
    const meaning = String(meta?.meaning || '').trim();
    const countLabel = `${fmtNum(count)} ${count === 1 ? 'drawing' : 'drawings'}`;

    canonical = `${base}/char/${encodeURIComponent(char)}`;
    ogType = 'article';
    title = `${char} (${codepoint}) Stroke Order & Crowd Shape — ${SITE}`;
    const facts = [
      regions.length ? `Used in ${regions.join(', ')}` : script,
      strokes ? `${strokes} strokes` : '',
      order ? `consensus order ${order}${share !== null ? ` (${share}%)` : ''}` : '',
      count > 0 ? countLabel : 'Not yet drawn',
      readStr ? `readings: ${readStr}` : '',
      meaning ? `meaning: ${meaning}` : '',
    ].filter(Boolean);
    desc = `Crowd-drawn ${char} (${codepoint}) on Sinosphere Sans: ${facts.join('; ')}. Compare China, Japan, Korea, Taiwan & Hong Kong handwriting consensus.`;
    jsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'DefinedTerm', '@id': `${canonical}#term`, name: `${char} (${codepoint})`, termCode: codepoint, description: desc, url: canonical, inDefinedTermSet: { '@type': 'DefinedTermSet', name: 'Sinosphere Sans Character Catalog', url: `${base}/` } },
        {
          '@type': 'CreativeWork', '@id': `${canonical}#consensus`, name: `${char} (${codepoint}) Crowd-Drawn Shape & Stroke Order`, url: canonical, about: { '@id': `${canonical}#term` },
          license: CC0_URL, isAccessibleForFree: true, inLanguage: langs.length ? langs : ['zh-Hant', 'zh-Hans', 'ja', 'ko'],
          keywords: [char, codepoint, script, ...regions, 'stroke order', '筆順', '笔顺', '書き順', '획순'],
          additionalProperty: [
            pv('Unicode Codepoint', codepoint),
            ...(regions.length ? [pv('Active Regions', regions.join(', '))] : []),
            ...(strokes ? [pv('Stroke Count', strokes)] : []),
            ...(order ? [pv('Consensus Stroke Order', order)] : []),
            ...(share !== null ? [pv('Dominant Order Share', `${share}%`)] : []),
            pv('Community Drawings', count),
            ...(readStr ? [pv('Readings', readStr)] : []),
          ],
        },
      ],
    };
    const rows = [
      ['Codepoint', codepoint], ['Script', script],
      ...(regions.length ? [['Regions', regions.join(', ')]] : []),
      ...(readStr ? [['Readings', readStr]] : []),
      ...(meaning ? [['Meaning', meaning]] : []),
      ...(strokes ? [['Stroke Count', `${strokes} strokes`]] : []),
      ...(order ? [['Consensus Stroke Order', share !== null ? `${order} (${share}% dominant share)` : order]] : []),
      ['Community Drawings', countLabel],
    ];
    noscript = `<noscript><main><h1>${escHtml(char)} (${escHtml(codepoint)}) — ${escHtml(SITE)}</h1><p>${escHtml(desc)}</p><dl>${rows.map(([k, v]) => `<dt>${escHtml(k)}</dt><dd>${escHtml(v)}</dd>`).join('')}</dl>${renderNoscriptNav(true)}${renderCharLinks(topChars, { exclude: char, limit: 18 })}<p><a href="${escHtml(`${base}/api/glyphs/${encodeURIComponent(codepoint)}`)}">JSON API</a></p></main></noscript>`;
  } else if (letterMatch) {
    canonical = `${base}/l/${encodeURIComponent(letterMatch[1])}`;
    ogType = 'article';
    const to = String(letter?.to || '').trim(), from = String(letter?.from || '').trim();
    const snippet = String(letter?.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    title = to ? `A Handwritten Letter for ${to} — ${SITE}` : `Handwritten Sinosphere Letter — ${SITE}`;
    desc = snippet ? `Animated letter in Sinosphere Sans community strokes${from ? ` from ${from}` : ''}: "${snippet}"` : 'Watch an animated handwritten letter rendered stroke-by-stroke in crowd-averaged Sinosphere Sans characters.';
    jsonLd = { '@context': 'https://schema.org', '@type': 'CreativeWork', name: title, url: canonical, description: desc, isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` } };
    noscript = `<noscript><main><h1>${escHtml(title)}</h1><p>${escHtml(desc)}</p>${renderNoscriptNav(true)}</main></noscript>`;
  } else if (staticSpec) {
    const drawings = Number(stats?.totalDrawings) || 0, contributors = Number(stats?.totalContributors) || 0, unique = Number(stats?.uniqueDrawn) || 0;
    const summary = drawings > 0 ? `${fmtNum(drawings)} drawings by ${fmtNum(contributors)} contributors across ${fmtNum(unique)} characters (${fmtNum(catalogCount)} catalog)` : `${fmtNum(catalogCount)} Sinosphere characters`;
    canonical = `${base}${normPath}`;
    title = `${staticSpec.title} — ${SITE}`;
    desc = staticSpec.desc(summary);
    jsonLd = { '@context': 'https://schema.org', '@type': staticSpec.type, name: title, url: canonical, description: desc, ...(staticSpec.license ? { license: staticSpec.license } : {}), isPartOf: { '@type': 'WebApplication', name: SITE, url: `${base}/` } };
    noscript = `<noscript><main><h1>${escHtml(title)}</h1><p>${escHtml(desc)}</p>${renderNoscriptNav(true)}</main></noscript>`;
  } else {
    canonical = `${base}/`;
    const drawings = Number(stats?.totalDrawings) || 0, contributors = Number(stats?.totalContributors) || 0, unique = Number(stats?.uniqueDrawn) || 0;
    const summary = drawings > 0 ? `${fmtNum(drawings)} drawings by ${fmtNum(contributors)} contributors across ${fmtNum(unique)} characters (${fmtNum(catalogCount)} catalog)` : `${fmtNum(catalogCount)} Sinosphere characters`;
    title = `${SITE} — Crowd-Drawn East Asian Typeface & Stroke-Order Dataset`;
    desc = `A living CC0 East Asian typeface and stroke-order consensus dataset uniting China, Japan, Korea, Taiwan & Hong Kong — ${summary}.`;
    jsonLd = {
      '@context': 'https://schema.org',
      '@graph': [
        { '@type': 'WebApplication', '@id': `${base}/#app`, name: SITE, url: canonical, description: desc, applicationCategory: 'DesignApplication', operatingSystem: 'Any', isAccessibleForFree: true, license: MIT_URL, codeRepository: REPO_URL, inLanguage: ['en', 'zh-Hant', 'zh-Hans', 'ja', 'ko'] },
        {
          '@type': 'Dataset', '@id': `${base}/#dataset`, name: 'Sinosphere Sans Crowd-Drawn CJKV Typeface & Stroke-Order Dataset',
          alternateName: ['漢字圈共書', '汉字圈共书', '漢字圏共書', '한자권 공서'], url: canonical, description: desc, license: CC0_URL, isAccessibleForFree: true,
          inLanguage: ['en', 'zh-Hant', 'zh-Hans', 'ja', 'ko'], sameAs: [REPO_URL],
          keywords: ['Sinosphere Sans', 'CJKV typeface', 'stroke order', 'crowdsourced font', 'CC0 dataset', '漢字圈共書', '筆順', '繁體漢字', '注音符號', '汉字圈共书', '笔顺', '简体汉字', '書き順', '漢字', '仮名', '한글 필순', '획순', '한자'],
          variableMeasured: ['averaged glyph vector strokes', 'consensus stroke order', 'regional stroke-order divergence'],
          additionalProperty: [pv('Catalog Size', catalogCount), ...(drawings > 0 ? [pv('Total Drawings', drawings), pv('Total Contributors', contributors), pv('Unique Characters Drawn', unique)] : [])],
          distribution: [
            { '@type': 'DataDownload', name: 'Community Averaged Glyph Pack', encodingFormat: 'application/json', contentUrl: `${base}/api/font-pack` },
            { '@type': 'DataDownload', name: 'Live Dataset Bootstrap', encodingFormat: 'application/json', contentUrl: `${base}/api/bootstrap` },
          ],
        },
      ],
    };
    noscript = `<noscript><main><h1>${escHtml(SITE)}</h1><p>${escHtml(desc)}</p>${renderNoscriptNav(false)}${renderCharLinks(topChars, { limit: 80 })}<p>Code: MIT · Dataset &amp; .ttf font: CC0 1.0 Public Domain · <a href="${escHtml(`${base}/llms.txt`)}">llms.txt</a> · <a href="${escHtml(`${base}/sitemap.xml`)}">sitemap.xml</a></p></main></noscript>`;
  }

  const head = [
    `    <link rel="canonical" href="${escHtml(canonical)}" />`,
    `    <meta property="og:title" content="${escHtml(title)}" />`,
    `    <meta property="og:description" content="${escHtml(desc)}" />`,
    `    <meta property="og:url" content="${escHtml(canonical)}" />`,
    `    <meta property="og:type" content="${ogType}" />`,
    `    <meta property="og:site_name" content="${escHtml(SITE)}" />`,
    `    <meta name="twitter:card" content="summary" />`,
    `    <meta name="twitter:title" content="${escHtml(title)}" />`,
    `    <meta name="twitter:description" content="${escHtml(desc)}" />`,
    `    <script type="application/ld+json">${safeJsonLd(jsonLd)}</script>`,
  ].join('\n');

  let out = String(html || '');
  const titleTag = `<title>${escHtml(title)}</title>`, descTag = `<meta name="description" content="${escHtml(desc)}" />`;
  const hasTitle = /<title>[\s\S]*?<\/title>/i.test(out);
  const hasDesc = /<meta\b[^>]*\bname=["']description["'][^>]*>/i.test(out);
  if (hasTitle) out = out.replace(/<title>[\s\S]*?<\/title>/i, () => titleTag);
  if (hasDesc) out = out.replace(/<meta\b[^>]*\bname=["']description["'][^>]*>/i, () => descTag);
  const headBlock = [...(hasTitle ? [] : [`    ${titleTag}`]), ...(hasDesc ? [] : [`    ${descTag}`]), head].join('\n');
  out = /<\/head>/i.test(out) ? out.replace(/<\/head>/i, () => `${headBlock}\n  </head>`) : `${headBlock}\n${out}`;
  return /<\/body>/i.test(out) ? out.replace(/<\/body>/i, () => `    ${noscript}\n  </body>`) : `${out}\n${noscript}`;
}
