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

export async function queryCatalogPage(
  upstreamOrigin: string,
  {
    group = 'all',
    q = '',
    offset = 0,
    limit = 72,
    bootstrapInput = null,
    db = null,
    ctx = null,
    bucket = null,
  }: {
    group?: GroupId;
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
  const ranked = buildRankedCatalog(group, q, counts);
  const safeOffset = Math.max(0, Math.floor(offset));
  const safeLimit = Math.max(1, Math.min(180, Math.floor(limit)));
  const slice = ranked.slice(safeOffset, safeOffset + safeLimit).map(compactMeta);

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
      if (entry?.s?.length) pageAtlas[id] = entry;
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
    total: ranked.length,
    offset: safeOffset,
    limit: safeLimit,
    hasMore: safeOffset + slice.length < ranked.length,
    incomplete,
  };
}

export function getRelatedGlyphs(meta: GlyphMeta, counts: Record<string, number>, maxCount = 12): GlyphMeta[] {
  const seen = new Set<string>([meta.id]);
  const results: GlyphMeta[] = [];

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
