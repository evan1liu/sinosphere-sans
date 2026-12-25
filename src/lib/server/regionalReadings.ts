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
import rawChunks from './data/regionalReadingsData.json';

const RAW_CHUNKS = rawChunks as ReadonlyArray<string>;

let cache: Map<string, string> | null = null;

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
