import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  getCatalogByGroup,
  lookupGlyphByChar,
  lookupGlyphById,
  rankCatalogForView,
} from '$lib/server/catalog';
import type { AtlasEntry, GlyphMeta, GroupId } from '$lib/types';
import { VALID_GROUPS } from '$lib/constants';
import {
  getHistoricalCodepointAt,
  getHistoricalScriptIndex,
  lookupExtendedRange,
  matchesHistoricalScript,
  normalizeHistoricalScript,
  type HistoricalScriptId,
} from '$lib/domain/catalogRanges';
import { isKnownMissingV2Glyph } from '$lib/domain/tofuGuard';
import { mergeAtlasEntry } from '$lib/state/statsMerge';
import type { D1Database, ExecutionCtx, R2Bucket } from '$lib/server/api/d1Types';
import { fetchAtlasBatch, fetchBootstrapCached } from './upstream';

export function normalizeGroup(raw: string | null | undefined): GroupId {
  const g = String(raw || '').trim().toLowerCase();
  return VALID_GROUPS.has(g) ? (g as GroupId) : 'all';
}

export function resolveGlyphParam(rawToken: string | null | undefined): GlyphMeta | null {
  const token = String(rawToken || '').trim();
  if (!token) return null;
  if (/^U\+[0-9A-Fa-f]{4,6}$/i.test(token)) return lookupGlyphById(token.toUpperCase()) ?? null;
  const [first] = Array.from(token);
  return lookupGlyphByChar(first) ?? lookupGlyphById(token.toUpperCase()) ?? null;
}

export function compactMeta(g: GlyphMeta): GlyphMeta {
  return {
    id: g.id,
    char: g.char,
    flags: g.flags,
    groups: g.groups,
    scriptType: g.scriptType,
    reading: g.reading || '',
    meaning: g.meaning || '',
    tier: g.tier,
    ...(g.isCrossRegion ? { isCrossRegion: true } : {}),
    ...(g.crossGroup ? { crossGroup: g.crossGroup } : {}),
  };
}

export function buildRankedCatalog(
  groupId: GroupId,
  searchQuery: string,
  counts: Record<string, number>
): GlyphMeta[] {
  const base = getCatalogByGroup(groupId);
  const rawQ = String(searchQuery || '').trim().slice(0, 64);
  if (!rawQ) {
    let list = base;
    if (groupId === 'all' && counts && typeof counts === 'object') {
      const drawnExt: GlyphMeta[] = [];
      for (const [id, n] of Object.entries(counts)) {
        if ((n || 0) <= 0) continue;
        const meta = lookupGlyphById(id);
        if (meta && meta.tier === 3) drawnExt.push(meta);
      }
      if (drawnExt.length > 0) list = [...base, ...drawnExt];
    }
    return rankCatalogForView(list, groupId, counts);
  }

  const q = rawQ.toLowerCase();
  const matched = base.filter(
    (g) =>
      g.char.includes(rawQ) ||
      (g.reading && g.reading.toLowerCase().includes(q)) ||
      (g.meaning && g.meaning.toLowerCase().includes(q))
  );
  const seenIds = new Set(matched.map((g) => g.id));
  const extras: GlyphMeta[] = [];
  const byId = lookupGlyphById(rawQ.toUpperCase());
  if (byId && !seenIds.has(byId.id) && (groupId === 'all' || byId.groups.includes(groupId))) {
    seenIds.add(byId.id);
    extras.push(byId);
  }
  for (const ch of Array.from(rawQ)) {
    const meta = lookupGlyphByChar(ch);
    if (meta && !seenIds.has(meta.id) && (groupId === 'all' || meta.groups.includes(groupId))) {
      seenIds.add(meta.id);
      extras.push(meta);
    }
  }
  const combined = extras.length > 0 ? [...extras, ...matched] : matched;
  return rankCatalogForView(combined, groupId, counts);
}

const HISTORICAL_SEARCH_ALIASES: ReadonlyArray<readonly [HistoricalScriptId, RegExp]> = [
  ['seal', /seal|xiaozhuan|小篆|소전/i],
  ['tangut', /tangut|西夏|서하/i],
  ['jurchen', /jurchen|女真|女眞|여진/i],
  ['khitan', /khitan|契丹|거란/i],
  ['nushu', /nushu|nüshu|女書|女书|여서/i],
  ['hentaigana', /hentaigana|kana|假名|仮名|가나/i],
  ['old_hangul', /hangul|jamo|古韓|古韩|옛한글|ハングル/i],
];

const HEX_ID_PARSE_RE = /^U\+([0-9A-F]{4,6})$/;

/** Fast O(drawnHistorical + limit) slice builder for the Historical tab (<5ms CPU, never sorts 135k entries). */
function sliceHistoricalCatalog(
  scriptId: HistoricalScriptId,
  searchQuery: string,
  counts: Record<string, number>,
  offset: number,
  limit: number
): { items: GlyphMeta[]; total: number } {
  const rawQ = String(searchQuery || '').trim().slice(0, 64);
  let targetScript: HistoricalScriptId = normalizeHistoricalScript(scriptId);

  if (rawQ) {
    const direct: GlyphMeta[] = [];
    const seen = new Set<string>();
    const addIfMatch = (meta: GlyphMeta | undefined) => {
      if (!meta || seen.has(meta.id)) return;
      const cp = meta.char.codePointAt(0) ?? -1;
      if (!matchesHistoricalScript(cp, targetScript)) return;
      seen.add(meta.id);
      direct.push(meta);
    };
    addIfMatch(lookupGlyphById(rawQ.toUpperCase()));
    for (const ch of Array.from(rawQ)) addIfMatch(lookupGlyphByChar(ch));
    if (direct.length > 0) {
      return { items: direct.slice(offset, offset + limit), total: direct.length };
    }
    const aliasHit = HISTORICAL_SEARCH_ALIASES.find(([, re]) => re.test(rawQ));
    if (!aliasHit) return { items: [], total: 0 };
    targetScript = aliasHit[0];
  }

  // 1. Collect only drawn characters within this historical script (typically small), sorted by count DESC
  const drawnEntries: Array<{ id: string; n: number; meta: GlyphMeta }> = [];
  const drawnIds = new Set<string>();
  if (counts && typeof counts === 'object') {
    for (const [id, n] of Object.entries(counts)) {
      if ((n || 0) <= 0) continue;
      const m = HEX_ID_PARSE_RE.exec(id);
      if (!m) continue;
      const cp = Number.parseInt(m[1], 16);
      if (!matchesHistoricalScript(cp, targetScript)) continue;
      const meta = lookupGlyphById(id);
      if (meta) {
        drawnIds.add(meta.id);
        drawnEntries.push({ id: meta.id, n, meta });
      }
    }
  }
  if (drawnEntries.length > 1) drawnEntries.sort((a, b) => b.n - a.n);

  const idx = getHistoricalScriptIndex(targetScript);
  const total = idx.total;
  const items: GlyphMeta[] = [];

  if (offset < drawnEntries.length) {
    const takeDrawn = Math.min(limit, drawnEntries.length - offset);
    for (let i = 0; i < takeDrawn; i++) items.push(drawnEntries[offset + i].meta);
  }

  // 2. Skip undrawn entries accurately over missing-v2 & already-drawn codepoints without page overlap
  if (items.length < limit) {
    const targetUndrawnSkip = Math.max(0, offset - drawnEntries.length);
    const hasDrawn = drawnIds.size > 0;
    let skipped = 0;
    let cursor = 0;
    while (items.length < limit && cursor < total) {
      const cp = getHistoricalCodepointAt(targetScript, cursor++);
      if (cp === null || isKnownMissingV2Glyph(cp)) continue;
      if (hasDrawn && drawnIds.has('U+' + cp.toString(16).toUpperCase().padStart(4, '0'))) continue;
      if (skipped < targetUndrawnSkip) {
        skipped++;
        continue;
      }
      const meta = lookupGlyphById('U+' + cp.toString(16).toUpperCase().padStart(4, '0'));
      if (meta) items.push(meta);
    }
  }
  return { items, total };
}

export async function queryCatalogPage(
  upstreamOrigin: string,
  {
    group = 'all',
    script = 'all',
    q = '',
    offset = 0,
    limit = 72,
    bootstrapInput = null,
    db = null,
    ctx = null,
    bucket = null,
  }: {
    group?: GroupId;
    script?: HistoricalScriptId | string;
    q?: string;
    offset?: number;
    limit?: number;
    bootstrapInput?: Awaited<ReturnType<typeof fetchBootstrapCached>> | null;
    db?: D1Database | null;
    ctx?: ExecutionCtx | null;
    bucket?: R2Bucket | null;
  }
): Promise<{
  items: GlyphMeta[];
  atlas: Record<string, AtlasEntry>;
  total: number;
  offset: number;
  limit: number;
  hasMore: boolean;
  incomplete: boolean;
}> {
  const bootstrap = bootstrapInput || (await fetchBootstrapCached(upstreamOrigin, db, ctx, bucket));
  const counts = bootstrap.counts || {};
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(180, Math.floor(limit)));
  let slice: GlyphMeta[];
  let total: number;
  if (group === 'historical') {
    const hist = sliceHistoricalCatalog(normalizeHistoricalScript(script), q, counts, safeOffset, safeLimit);
    slice = hist.items.map(compactMeta);
    total = hist.total;
  } else {
    const ranked = buildRankedCatalog(group, q, counts);
    slice = ranked.slice(safeOffset, safeOffset + safeLimit).map(compactMeta);
    total = ranked.length;
  }

  const pageAtlas: Record<string, AtlasEntry> = {};
  const needStrokes: string[] = [];

  for (const item of slice) {
    const existing = bootstrap.atlas?.[item.id];
    const count = counts[item.id] ?? existing?.n ?? 0;
    if (existing?.s?.length) {
      pageAtlas[item.id] = { ...existing, n: Math.max(existing.n || 0, count) };
    } else if (count > 0) {
      pageAtlas[item.id] = { n: count };
      needStrokes.push(item.id);
    }
  }

  if (needStrokes.length > 0) {
    const fetched = await fetchAtlasBatch(upstreamOrigin, needStrokes, db, ctx);
    for (const [id, entry] of Object.entries(fetched)) {
      if (entry?.s?.length) {
        const merged = mergeAtlasEntry(pageAtlas[id], entry);
        if (merged) pageAtlas[id] = merged;
      }
    }
  }

  let incomplete = false;
  for (const id of needStrokes) {
    if (!pageAtlas[id]?.s?.length) {
      incomplete = true;
      break;
    }
  }

  return {
    items: slice,
    atlas: pageAtlas,
    total,
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + slice.length < total,
    incomplete,
  };
}

export function getRelatedGlyphs(meta: GlyphMeta, counts: Record<string, number>, maxCount = 12): GlyphMeta[] {
  const seen = new Set<string>([meta.id]);
  const results: GlyphMeta[] = [];

  // Historical scripts: return crisp neighboring glyphs from the same script
  const cp = meta.char.codePointAt(0) ?? -1;
  const extBlock = lookupExtendedRange(cp);
  if (extBlock?.historicalScript && extBlock.tier === 4) {
    for (let delta = 1; delta <= 64 && results.length < maxCount; delta++) {
      for (const candCp of [cp + delta, cp - delta]) {
        if (results.length >= maxCount) break;
        if (isKnownMissingV2Glyph(candCp) || !matchesHistoricalScript(candCp, extBlock.historicalScript)) continue;
        const m = lookupGlyphById('U+' + candCp.toString(16).toUpperCase().padStart(4, '0'));
        if (m && !seen.has(m.id)) {
          seen.add(m.id);
          results.push(compactMeta(m));
        }
      }
    }
    return results;
  }

  // 1. Cognates first (e.g., 愛 ↔ 爱, 學 ↔ 学, 樂 ↔ 楽 ↔ 乐)
  for (const cog of meta.cognates || []) {
    const m = CATALOG_BY_CHAR[cog];
    if (m && !seen.has(m.id)) {
      seen.add(m.id);
      results.push(compactMeta(m));
    }
  }

  // 2. Popular characters in the primary group / same script
  const primaryGroup = meta.groups?.[0] || 'all';
  const pool = getCatalogByGroup(primaryGroup);
  const scored = pool
    .filter((g) => !seen.has(g.id) && (g.tier ?? 1) === 1)
    .sort((a, b) => {
      const sameScriptA = a.scriptType === meta.scriptType ? 1 : 0;
      const sameScriptB = b.scriptType === meta.scriptType ? 1 : 0;
      if (sameScriptA !== sameScriptB) return sameScriptB - sameScriptA;
      return (counts[b.id] || 0) - (counts[a.id] || 0);
    });

  for (const item of scored) {
    if (results.length >= maxCount) break;
    seen.add(item.id);
    results.push(compactMeta(item));
  }

  // Fallback from CATALOG if needed
  for (const item of CATALOG) {
    if (results.length >= maxCount) break;
    if (!seen.has(item.id)) {
      seen.add(item.id);
      results.push(compactMeta(item));
    }
  }
  return results;
}

export function lookupMetaMap(ids: string[], chars: string[]): {
  byId: Record<string, GlyphMeta>;
  byChar: Record<string, GlyphMeta>;
  fullById: Record<string, GlyphMeta>;
} {
  const byId: Record<string, GlyphMeta> = {};
  const byChar: Record<string, GlyphMeta> = {};
  const fullById: Record<string, GlyphMeta> = {};
  for (const rawId of ids.slice(0, 200)) {
    const m = CATALOG_BY_ID[rawId.toUpperCase()] || lookupGlyphById(rawId.toUpperCase());
    if (m) {
      const c = compactMeta(m);
      byId[c.id] = c;
      byChar[c.char] = c;
      fullById[c.id] = m;
    }
  }
  for (const ch of chars.slice(0, 200)) {
    const m = CATALOG_BY_CHAR[ch] || lookupGlyphByChar(ch);
    if (m) {
      const c = compactMeta(m);
      byId[c.id] = c;
      byChar[c.char] = c;
      fullById[c.id] = m;
    }
  }
  return { byId, byChar, fullById };
}
