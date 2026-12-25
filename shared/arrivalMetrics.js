export const ARRIVAL_KINDS = Object.freeze([
  'arrival_home',
  'arrival_char',
  'arrival_replay',
  'arrival_letter',
  'arrival_contributor',
]);

export const REFERRER_BUCKETS = Object.freeze([
  'direct',
  'x',
  'threads',
  'instagram',
  'line',
  'discord',
  'reddit',
  'hn',
  'zenn',
  'geeknews',
  'search',
  'forums_ea',
  'other',
]);

export const ARRIVAL_KIND_SET = new Set(ARRIVAL_KINDS);
export const REFERRER_BUCKET_SET = new Set(REFERRER_BUCKETS);

const HOST_MATCHERS = [
  ['x', /(^|\.)(t\.co|x\.com|twitter\.com)$/],
  ['threads', /(^|\.)(threads\.net|threads\.com)$/],
  ['instagram', /(^|\.)instagram\.com$/],
  ['line', /(^|\.)line\.me$/],
  ['discord', /(^|\.)(discord\.com|discordapp\.com)$/],
  ['reddit', /(^|\.)reddit\.com$/],
  ['hn', /(^|\.)ycombinator\.com$/],
  ['zenn', /(^|\.)zenn\.dev$/],
  ['geeknews', /(^|\.)hada\.io$/],
  ['search', /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.[a-z.]+|naver\.com|baidu\.com|yandex\.[a-z.]+|kagi\.com|ecosia\.org)$/],
  ['forums_ea', /(^|\.)(dcard\.tw|ptt\.cc|dcinside\.com|fmkorea\.com|theqoo\.net|ruliweb\.com|clien\.net|hatena\.ne\.jp|qiita\.com|note\.com|xiaohongshu\.com|zhihu\.com|bilibili\.com|v2ex\.com|lihkg\.com|bahamut\.com\.tw|gamer\.com\.tw|plurk\.com)$/],
];

export function classifyReferrerBucket(rawReferrer, selfHost = 'sinosphere-sans.com') {
  const raw = String(rawReferrer || '').trim();
  if (!raw) return 'direct';
  let host = '';
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return 'direct';
  }
  const own = String(selfHost || '').toLowerCase();
  if (!host || host === own || host === `www.${own}` || host.endsWith('.sinosphere-sans.pages.dev') || host === 'sinosphere-sans.pages.dev') {
    return 'direct';
  }
  for (const [bucket, re] of HOST_MATCHERS) {
    if (re.test(host)) return bucket;
  }
  return 'other';
}

export function classifyArrivalKind({ pathname = '/', search = '', hash = '' } = {}) {
  const rawPath = String(pathname || '/');
  const p = rawPath.length > 1 ? rawPath.replace(/\/+$/, '') || '/' : '/';
  const h = String(hash || '');
  if (p === '/letter' || /^\/l\/[a-z0-9]{6,16}$/i.test(p) || h.startsWith('#letter=')) return 'arrival_letter';
  if (h.startsWith('#replay=')) return 'arrival_replay';
  if (/^\/char\/[^/]+$/.test(p)) return 'arrival_char';
  const params = new URLSearchParams(String(search || ''));
  if (params.get('char') || params.get('g')) return 'arrival_char';
  if (params.get('contributor')) return 'arrival_contributor';
  return 'arrival_home';
}
