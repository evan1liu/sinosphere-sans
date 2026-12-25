/**
 * Official Unicode 16.0 Unihan regional readings (61,604 entries).
 * - Resolves CJK Compatibility Ideographs via NFD / NFKC canonical fallback.
 * - For generic Unicode CJK fallback characters (`originNote.startsWith('Unicode CJK')`,
 *   e.g. `亽` `U+4EBD`), surfaces ALL official Unihan readings (`cn`/`tw`, `jp`, `kr`, `hk`)
 *   including official Korean readings (`kKorean`) instead of clipping to `BMP_EXT_GROUPS`.
 * - For curated national-standard characters (e.g. `愛` `U+611B`), preserves exact `groups`
 *   filtering so unused regional readings are excluded.
 */
import type { GlyphMeta, RegionalReading } from '$lib/types';
import { isDrawableUnicode18 } from '$lib/domain/catalogRanges';
import rawChunks from './data/regionalReadingsData.json';

const RAW_CHUNKS = rawChunks as ReadonlyArray<string>;

const TONE_MAP = new Map<string, readonly [string, number, boolean]>(
  ([
    ['āa1', 'áa2', 'ǎa3', 'àa4', 'ēe1', 'ée2', 'ěe3', 'èe4', 'īi1', 'íi2', 'ǐi3', 'ìi4'],
    ['ōo1', 'óo2', 'ǒo3', 'òo4', 'ūu1', 'úu2', 'ǔu3', 'ùu4', 'ńn2', 'ňn3', 'ǹn4', 'ḿm2'],
    ['ǖu1*', 'ǘu2*', 'ǚu3*', 'ǜu4*', 'üu0*'],
  ].flat()).map((s) => [s[0], [s[1], Number(s[2]), s.length > 3] as const])
);

export interface FoldedReadingToken {
  plain: string;
  tone: number;
  vForm: string;
}

/** Folds a reading token (Pinyin tone marks/ü, JP/KR romaji, HK Jyutping) to ASCII + tone. */
export function foldReadingToken(raw: string): FoldedReadingToken {
  let plain = '', tone = 0, vForm = '', hasUmlaut = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const code = ch.charCodeAt(0);
    if (code < 128) {
      const lc = code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch;
      plain += lc;
      if (hasUmlaut) vForm += lc;
      continue;
    }
    const lower = ch.toLowerCase();
    const hit = TONE_MAP.get(lower);
    if (hit) {
      const [base, t, isUmlaut] = hit;
      if (!tone && t) tone = t;
      if (isUmlaut) {
        if (!hasUmlaut) { vForm = plain; hasUmlaut = true; }
        vForm += 'v';
      } else if (hasUmlaut) vForm += base;
      plain += base;
    } else {
      const folded = lower.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      plain += folded;
      if (hasUmlaut) vForm += folded;
    }
  }
  return { plain, tone, vForm: hasUmlaut ? vForm : '' };
}

let cache: Map<string, string> | null = null;
let searchIndexCache: { byKey: Map<string, number[]>; pinyinSyllables: Set<string> } | null = null;

function getMap(): Map<string, string> {
  if (!cache) {
    cache = new Map<string, string>();
    for (const chunk of RAW_CHUNKS) {
      if (!chunk) continue;
      for (const item of chunk.split(';')) {
        const sep = item.indexOf(':');
        if (sep > 0) cache.set('U+' + item.slice(0, sep), item.slice(sep + 1));
      }
    }
  }
  return cache;
}

function getSearchIndex(): { byKey: Map<string, number[]>; pinyinSyllables: Set<string> } {
  if (searchIndexCache) return searchIndexCache;
  const byKey = new Map<string, number[]>();
  const pinyinSyllables = new Set<string>();
  const tokenCache = new Map<string, FoldedReadingToken>();
  const add = (key: string, cp: number): void => {
    const arr = byKey.get(key);
    if (!arr) byKey.set(key, [cp]);
    else if (arr[arr.length - 1] !== cp) arr.push(cp);
  };

  for (const chunk of RAW_CHUNKS) {
    if (!chunk) continue;
    for (let pos = 0, len = chunk.length; pos < len; ) {
      const rawEnd = chunk.indexOf(';', pos);
      const end = rawEnd === -1 ? len : rawEnd;
      const sep = chunk.indexOf(':', pos);
      if (sep > pos && sep < end) {
        const cp = Number.parseInt(chunk.slice(pos, sep), 16);
        if (isDrawableUnicode18(cp)) {
          for (let fPos = sep + 1, fieldIdx = 0; fPos <= end; fieldIdx++) {
            const rawPipe = chunk.indexOf('|', fPos);
            const pipe = rawPipe === -1 || rawPipe > end ? end : rawPipe;
            if (pipe > fPos && !(pipe === fPos + 1 && chunk.charCodeAt(fPos) === 61)) {
              for (let tStart = fPos, i = fPos; i <= pipe; i++) {
                const c = i < pipe ? chunk.charCodeAt(i) : 32;
                if (c !== 32 && c !== 47 && c !== 44) continue;
                if (i > tStart) {
                  const rawTok = chunk.slice(tStart, i);
                  let info = tokenCache.get(rawTok);
                  if (!info) { info = foldReadingToken(rawTok); tokenCache.set(rawTok, info); }
                  if (info.plain) {
                    add(info.plain, cp);
                    if (info.tone) add(info.plain + info.tone, cp);
                    if (info.vForm) {
                      add(info.vForm, cp);
                      if (info.tone) add(info.vForm + info.tone, cp);
                    }
                    if (fieldIdx <= 1) {
                      if (info.plain.length >= 2) pinyinSyllables.add(info.plain);
                      if (info.vForm.length >= 2) pinyinSyllables.add(info.vForm);
                    } else if (fieldIdx === 4 && info.plain.length > 1) {
                      const last = info.plain.charCodeAt(info.plain.length - 1);
                      if (last >= 49 && last <= 54) add(info.plain.slice(0, -1), cp);
                    }
                  }
                }
                tStart = i + 1;
              }
            }
            if (pipe === end) break;
            fPos = pipe + 1;
          }
        }
      }
      pos = end + 1;
    }
  }
  searchIndexCache = { byKey, pinyinSyllables };
  return searchIndexCache;
}

/** Searches all 61,604 Unihan readings (BMP + Ext B–H) with tone-exact → toneless → prefix resolution. */
export function searchRegionalReadingCodepoints(
  rawToken: string,
  options: { allowPrefix?: boolean; maxPrefixResults?: number } = {}
): { exact: number[]; prefix: number[] } {
  const info = foldReadingToken(String(rawToken || '').trim());
  if (!info.plain) return { exact: [], prefix: [] };
  const { byKey } = getSearchIndex();

  let exact: number[] | undefined;
  if (info.vForm) exact = (info.tone ? byKey.get(info.vForm + info.tone) : undefined) ?? byKey.get(info.vForm);
  if (!exact && info.tone) exact = byKey.get(info.plain + info.tone);
  if (!exact) exact = byKey.get(info.plain);
  if (!exact && /^[a-z]+[1-6]$/.test(info.plain)) exact = byKey.get(info.plain.slice(0, -1));
  if (exact && exact.length > 0) return { exact, prefix: [] };

  const prefixKey = info.vForm || info.plain;
  if (!options.allowPrefix || prefixKey.length < 3 || /[0-9]/.test(prefixKey)) return { exact: [], prefix: [] };

  const cap = options.maxPrefixResults ?? 300;
  const seen = new Set<number>();
  const prefix: number[] = [];
  for (const [key, cps] of byKey) {
    if (!key.startsWith(prefixKey) || key === prefixKey) continue;
    const last = key.charCodeAt(key.length - 1);
    if (last >= 49 && last <= 54) continue;
    for (let i = 0; i < cps.length; i++) {
      if (!seen.has(cps[i])) {
        seen.add(cps[i]);
        prefix.push(cps[i]);
        if (prefix.length >= cap) return { exact: [], prefix };
      }
    }
  }
  return { exact: [], prefix };
}

/** Segments unspaced compound Pinyin (e.g. `biangbiang`, `biángbiángmiàn`, `nihao`) via shortest-path DP. */
export function segmentPinyinCompound(raw: string): string[] | null {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (trimmed.length < 4 || trimmed.length > 32) return null;
  const chars: Array<{ base: string; tone: number; isDigit: boolean }> = [];
  for (const ch of trimmed) {
    if (ch >= 'a' && ch <= 'z') chars.push({ base: ch, tone: 0, isDigit: false });
    else if (ch >= '1' && ch <= '4') chars.push({ base: ch, tone: Number(ch), isDigit: true });
    else {
      const hit = TONE_MAP.get(ch);
      if (!hit) return null;
      chars.push({ base: hit[2] ? 'v' : hit[0], tone: hit[1], isDigit: false });
    }
  }
  const n = chars.length;
  const { pinyinSyllables } = getSearchIndex();
  const plainStr = chars.map((c) => c.base).join('');
  const dp = new Array<number>(n + 1).fill(Infinity);
  const prev = new Array<number>(n + 1).fill(-1);
  dp[0] = 0;

  for (let i = 0; i < n; i++) {
    if (dp[i] === Infinity) continue;
    for (let len = 2; len <= 6 && i + len <= n; len++) {
      if (!pinyinSyllables.has(plainStr.slice(i, i + len))) continue;
      let next = i + len;
      if (next < n && chars[next].isDigit) next++;
      if (dp[i] + 1 < dp[next]) { dp[next] = dp[i] + 1; prev[next] = i; }
    }
  }
  if (dp[n] === Infinity || dp[n] < 2) return null;

  const segs: string[] = [];
  for (let cur = n; cur > 0; cur = prev[cur]) {
    let text = '', tone = 0;
    for (let k = prev[cur]; k < cur; k++) {
      if (chars[k].isDigit) tone = chars[k].tone;
      else { text += chars[k].base; if (chars[k].tone) tone = chars[k].tone; }
    }
    segs.push(tone ? text + tone : text);
  }
  return segs.reverse();
}

function lookupRaw(glyphMeta: Pick<GlyphMeta, 'id' | 'char'>): string | null {
  const map = getMap();
  const direct = map.get(glyphMeta.id);
  if (direct) return direct;
  const ch = glyphMeta.char;
  if (ch) {
    for (const form of ['NFD', 'NFKC'] as const) {
      const norm = ch.normalize(form);
      if (norm && norm !== ch) {
        const cp = norm.codePointAt(0);
        if (cp !== undefined && norm.length === (cp > 0xffff ? 2 : 1)) {
          const canonId = 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
          const hit = map.get(canonId);
          if (hit) return hit;
        }
      }
    }
  }
  return null;
}

function formatReadings(
  cn: string,
  tw: string,
  jp: string,
  kr: string,
  hk: string,
  groups: Set<string> | null
): RegionalReading[] {
  const entries: RegionalReading[] = [];
  const allow = (g: string): boolean => !groups || groups.has(g);
  const hasCn = allow('cn') && Boolean(cn);
  const hasTw = allow('tw') && Boolean(tw);
  if (hasCn && hasTw && cn === tw) {
    entries.push({ flags: '🇨🇳🇹🇼', reading: cn });
  } else {
    if (hasCn) entries.push({ flags: '🇨🇳', reading: cn });
    if (hasTw) entries.push({ flags: '🇹🇼', reading: tw });
  }
  if (allow('jp') && jp) entries.push({ flags: '🇯🇵', reading: jp });
  if (allow('kr') && kr) entries.push({ flags: '🇰🇷', reading: kr });
  if (allow('hk') && hk) entries.push({ flags: '🇭🇰', reading: hk });
  return entries;
}

export function getRegionalReadings(
  glyphMeta: Partial<Pick<GlyphMeta, 'id' | 'char' | 'groups' | 'flags' | 'reading' | 'originNote'>> | null | undefined
): RegionalReading[] {
  if (!glyphMeta || !glyphMeta.id || !glyphMeta.char) return [];
  const raw = lookupRaw({ id: glyphMeta.id, char: glyphMeta.char });
  if (!raw) {
    const fallback = String(glyphMeta.reading || '').split('/')[0].trim();
    return fallback ? [{ flags: glyphMeta.flags || '', reading: fallback }] : [];
  }
  const [cn = '', twRaw = '', jp = '', kr = '', hk = ''] = raw.split('|');
  const tw = twRaw === '=' ? cn : twRaw;
  const isGenericUnicodeCjk = Boolean(glyphMeta.originNote?.startsWith('Unicode CJK'));
  const groups = isGenericUnicodeCjk ? null : new Set<string>(glyphMeta.groups || []);
  let entries = formatReadings(cn, tw, jp, kr, hk, groups);
  if (entries.length === 0) {
    entries = formatReadings(cn, tw, jp, kr, hk, null);
  }
  if (entries.length === 0) {
    const fallback = String(glyphMeta.reading || '').split('/')[0].trim();
    if (fallback) entries.push({ flags: glyphMeta.flags || '', reading: fallback });
  }
  return entries;
}
