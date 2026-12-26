import {
  CATALOG,
  CATALOG_BY_CHAR,
  CATALOG_BY_ID,
  getCatalogByGroup,
  lookupGlyphByChar,
  lookupGlyphById,
  rankCatalogForView,
} from '$lib/server/catalog';
import {
  getBopomofoRelatedChars,
  getEmbeddedHanziNeighbors,
  getHangulJamoRelatedChars,
  getHangulSyllableRelatedChars,
  getKanaRelatedChars,
  getPunctuationRelatedChars,
} from '$lib/server/relatedIndex';
import {
  foldReadingToken,
  searchRegionalReadingCodepoints,
  segmentPinyinCompound,
} from '$lib/server/regionalReadings';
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
import { CATALOG_PAGE_MAX_LIMIT } from '$lib/utils/matrixScroll';
import type { D1Database, ExecutionCtx, R2Bucket } from '$lib/server/api/d1Types';
import { fetchAtlasBatch, fetchBootstrapCached } from './upstream';

/** Surrogate-pair-safe query clamp (never splits astral glyphs like `𰻞` U+30EDE). */
export function clampSearchQuery(raw: string | null | undefined, maxCodepoints = 64): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  return trimmed.length <= maxCodepoints ? trimmed : Array.from(trimmed).slice(0, maxCodepoints).join('');
}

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

const U_CODEPOINT_RE = /^U\+([0-9A-Fa-f]{4,6})$/i;
const HEX_CODEPOINT_RE = /^0x([0-9A-Fa-f]{4,6})$/i;
const ASTRAL_HEX_RE = /^([1-3][0-9A-Fa-f]{4})$/i;

function parseCodepointToken(token: string): GlyphMeta | undefined {
  if (U_CODEPOINT_RE.test(token)) return lookupGlyphById(token.toUpperCase());
  const hexMatch = HEX_CODEPOINT_RE.exec(token);
  if (hexMatch) {
    const cp = Number.parseInt(hexMatch[1], 16);
    const canonHex = cp.toString(16).toUpperCase().padStart(4, '0');
    if (hexMatch[1].toUpperCase() !== canonHex) return undefined;
    return lookupGlyphById('U+' + canonHex);
  }
  if (ASTRAL_HEX_RE.test(token)) return lookupGlyphById('U+' + token.toUpperCase());
  return undefined;
}

function extractDirectGlyphs(rawQ: string): { glyphs: GlyphMeta[]; residualText: string } {
  const glyphs: GlyphMeta[] = [];
  const seen = new Set<string>();
  const residualParts: string[] = [];
  const push = (meta: GlyphMeta | undefined): void => {
    if (!meta || seen.has(meta.id)) return;
    seen.add(meta.id);
    glyphs.push(meta);
  };

  for (const rawTok of rawQ.split(/[\s,;()[\]{}?!]+/)) {
    if (!rawTok) continue;
    const byCp = parseCodepointToken(rawTok);
    if (byCp) { push(byCp); continue; }
    let left = '';
    for (const ch of Array.from(rawTok)) {
      const meta = lookupGlyphByChar(ch);
      if (meta) push(meta);
      else left += ch;
    }
    if (left) residualParts.push(left);
  }
  return { glyphs, residualText: residualParts.join(' ').trim() };
}

interface CoreMeaningEntry { meta: GlyphMeta; lower: string; words: string[]; }
let coreSearchIndex: {
  readingByKey: Map<string, GlyphMeta[]>;
  meaningEntries: CoreMeaningEntry[];
} | null = null;

function getCoreSearchIndex(): NonNullable<typeof coreSearchIndex> {
  if (coreSearchIndex) return coreSearchIndex;
  const readingByKey = new Map<string, GlyphMeta[]>();
  const meaningEntries: CoreMeaningEntry[] = [];
  const addReading = (key: string, meta: GlyphMeta): void => {
    const arr = readingByKey.get(key);
    if (!arr) readingByKey.set(key, [meta]);
    else if (arr[arr.length - 1] !== meta) arr.push(meta);
  };

  for (let i = 0; i < CATALOG.length; i++) {
    const g = CATALOG[i];
    if (g.reading) {
      for (const rawTok of g.reading.split(/[/,\s]+/)) {
        if (!rawTok) continue;
        const info = foldReadingToken(rawTok);
        if (!info.plain) continue;
        addReading(info.plain, g);
        if (info.tone) addReading(info.plain + info.tone, g);
        if (info.vForm) {
          addReading(info.vForm, g);
          if (info.tone) addReading(info.vForm + info.tone, g);
        }
        if (/^[a-z]+[1-6]$/.test(info.plain)) addReading(info.plain.slice(0, -1), g);
      }
    }
    if (g.meaning) {
      const lower = g.meaning.toLowerCase();
      meaningEntries.push({ meta: g, lower, words: lower.split(/[^a-z0-9]+/).filter(Boolean) });
    }
  }
  coreSearchIndex = { readingByKey, meaningEntries };
  return coreSearchIndex;
}

const cpToGlyphId = (cp: number): string => 'U+' + cp.toString(16).toUpperCase().padStart(4, '0');
const matchesGroup = (meta: GlyphMeta, groupId: GroupId): boolean =>
  groupId === 'all' || meta.groups.includes(groupId);

function interleaveRankedLists(lists: GlyphMeta[][], perRound = 4): GlyphMeta[] {
  const out: GlyphMeta[] = [];
  const seen = new Set<string>();
  const cursors = lists.map(() => 0);
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let li = 0; li < lists.length; li++) {
      const list = lists[li];
      let added = 0;
      while (cursors[li] < list.length && added < perRound) {
        const item = list[cursors[li]++];
        if (!seen.has(item.id)) {
          seen.add(item.id);
          out.push(item);
          added++;
          progressed = true;
        }
      }
    }
  }
  return out;
}

function matchSingleTextToken(
  token: string,
  groupId: GroupId,
  counts: Record<string, number>,
  allowCompound: boolean
): GlyphMeta[] {
  const info = foldReadingToken(token);
  if (!info.plain) return [];
  const { readingByKey, meaningEntries } = getCoreSearchIndex();
  const seen = new Set<string>();
  const exactHits: GlyphMeta[] = [];
  const partialHits: GlyphMeta[] = [];

  const pushUnique = (target: GlyphMeta[], meta: GlyphMeta | undefined): void => {
    if (!meta || seen.has(meta.id) || !matchesGroup(meta, groupId)) return;
    seen.add(meta.id);
    target.push(meta);
  };

  // 1. Core reading exact (tone-exact → toneless)
  let coreExact: GlyphMeta[] | undefined;
  if (info.vForm) coreExact = (info.tone ? readingByKey.get(info.vForm + info.tone) : undefined) ?? readingByKey.get(info.vForm);
  if (!coreExact && info.tone) coreExact = readingByKey.get(info.plain + info.tone);
  if (!coreExact) coreExact = readingByKey.get(info.plain);
  if (!coreExact && /^[a-z]+[1-6]$/.test(info.plain)) coreExact = readingByKey.get(info.plain.slice(0, -1));
  if (coreExact) for (const m of coreExact) pushUnique(exactHits, m);

  // 2. All 61,604 Unihan regional readings (BMP URO/Ext A + Ext B–H like 𰻞/𰻝/𱿗)
  const regExact = searchRegionalReadingCodepoints(token, { allowPrefix: false }).exact;
  for (let i = 0; i < regExact.length; i++) pushUnique(exactHits, lookupGlyphById(cpToGlyphId(regExact[i])));

  // 3. Core meaning exact word + prefix/substring fallback
  const meaningKey = info.plain;
  for (let i = 0; i < meaningEntries.length; i++) {
    const entry = meaningEntries[i];
    if (entry.words.includes(meaningKey)) {
      pushUnique(exactHits, entry.meta);
    } else if (meaningKey.length >= 2 && entry.words.some((w) => w.startsWith(meaningKey))) {
      pushUnique(partialHits, entry.meta);
    } else if (meaningKey.length >= 3 && entry.lower.includes(meaningKey)) {
      pushUnique(partialHits, entry.meta);
    }
  }

  // 4. Incomplete-syllable reading prefix fallback when exact reading has 0 hits
  if (exactHits.length === 0) {
    const prefixKey = info.vForm || info.plain;
    if (prefixKey.length >= 3 && !/[0-9]/.test(prefixKey)) {
      const regPrefix = searchRegionalReadingCodepoints(token, { allowPrefix: true }).prefix;
      for (let i = 0; i < regPrefix.length; i++) pushUnique(partialHits, lookupGlyphById(cpToGlyphId(regPrefix[i])));
      for (const [key, metas] of readingByKey) {
        if (!key.startsWith(prefixKey) || key === prefixKey || /[1-6]$/.test(key)) continue;
        for (const m of metas) pushUnique(partialHits, m);
      }
    }
  }

  if (exactHits.length === 0 && partialHits.length === 0 && allowCompound) {
    const segs = segmentPinyinCompound(token);
    if (segs) return matchTokenSequence(segs, groupId, counts);
  }

  const rankedExact = exactHits.length > 1 ? rankCatalogForView(exactHits, groupId, counts) : exactHits;
  const rankedPartial = partialHits.length > 1 ? rankCatalogForView(partialHits, groupId, counts) : partialHits;
  return rankedPartial.length > 0 ? [...rankedExact, ...rankedPartial] : rankedExact;
}

function matchTokenSequence(rawTokens: string[], groupId: GroupId, counts: Record<string, number>): GlyphMeta[] {
  const uniqueTokens: string[] = [];
  const seenTok = new Set<string>();
  for (const t of rawTokens) {
    const norm = t.toLowerCase();
    if (!norm || seenTok.has(norm)) continue;
    seenTok.add(norm);
    uniqueTokens.push(t);
    if (uniqueTokens.length >= 8) break;
  }
  if (uniqueTokens.length === 0) return [];
  if (uniqueTokens.length === 1) return matchSingleTextToken(uniqueTokens[0], groupId, counts, true);

  const perTokenLists: GlyphMeta[][] = [];
  for (const tok of uniqueTokens) {
    const hits = matchSingleTextToken(tok, groupId, counts, true);
    if (hits.length > 0) perTokenLists.push(hits);
  }
  if (perTokenLists.length === 0) return [];
  if (perTokenLists.length === 1) return perTokenLists[0];
  return interleaveRankedLists(perTokenLists, 4);
}

function matchTextQuery(residualText: string, groupId: GroupId, counts: Record<string, number>): GlyphMeta[] {
  const tokens = residualText.split(/[\s'"`()[\]{}?!.:;/\\-]+/).filter(Boolean);
  if (tokens.length === 0) return [];
  if (tokens.length === 1) return matchSingleTextToken(tokens[0], groupId, counts, true);

  const phraseLower = residualText.toLowerCase();
  const phraseHits: GlyphMeta[] = [];
  for (const entry of getCoreSearchIndex().meaningEntries) {
    if (entry.lower.includes(phraseLower) && matchesGroup(entry.meta, groupId)) phraseHits.push(entry.meta);
  }
  const rankedPhrase = phraseHits.length > 1 ? rankCatalogForView(phraseHits, groupId, counts) : phraseHits;
  const tokenHits = matchTokenSequence(tokens, groupId, counts);
  if (rankedPhrase.length === 0) return tokenHits;
  const seen = new Set(rankedPhrase.map((g) => g.id));
  return [...rankedPhrase, ...tokenHits.filter((g) => !seen.has(g.id))];
}

const rankedCatalogCache = new WeakMap<Record<string, number>, Map<GroupId, GlyphMeta[]>>();

export function buildRankedCatalog(
  groupId: GroupId,
  searchQuery: string,
  counts: Record<string, number>
): GlyphMeta[] {
  const rawQ = clampSearchQuery(searchQuery);
  if (!rawQ) {
    const canCache = counts && typeof counts === 'object';
    if (canCache) {
      const hit = rankedCatalogCache.get(counts)?.get(groupId);
      if (hit) return hit;
    }
    const base = getCatalogByGroup(groupId);
    let list = base;
    if (groupId === 'all' && canCache) {
      const drawnExt: GlyphMeta[] = [];
      for (const [id, n] of Object.entries(counts)) {
        if ((n || 0) <= 0) continue;
        const meta = lookupGlyphById(id);
        if (meta && meta.tier === 3) drawnExt.push(meta);
      }
      if (drawnExt.length > 0) list = [...base, ...drawnExt];
    }
    const ranked = rankCatalogForView(list, groupId, counts);
    if (canCache) {
      let byGroup = rankedCatalogCache.get(counts);
      if (!byGroup) {
        byGroup = new Map<GroupId, GlyphMeta[]>();
        rankedCatalogCache.set(counts, byGroup);
      }
      byGroup.set(groupId, ranked);
    }
    return ranked;
  }

  const base = getCatalogByGroup(groupId);
  void base;

  const { glyphs: directGlyphs, residualText } = extractDirectGlyphs(rawQ);
  const directInTab: GlyphMeta[] = [];
  const directCrossTab: GlyphMeta[] = [];
  for (const g of directGlyphs) {
    if (matchesGroup(g, groupId)) directInTab.push(g);
    else directCrossTab.push(g);
  }

  let textMatches = residualText ? matchTextQuery(residualText, groupId, counts) : [];
  if (groupId !== 'all' && directInTab.length === 0 && textMatches.length === 0 && residualText) {
    textMatches = matchTextQuery(residualText, 'all', counts);
  }

  const out: GlyphMeta[] = [];
  const seenIds = new Set<string>();
  for (const list of [directInTab, directCrossTab, textMatches]) {
    for (let i = 0; i < list.length; i++) {
      const g = list[i];
      if (!seenIds.has(g.id)) {
        seenIds.add(g.id);
        out.push(g);
      }
    }
  }
  return out;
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
  const rawQ = clampSearchQuery(searchQuery);
  let targetScript: HistoricalScriptId = normalizeHistoricalScript(scriptId);

  if (rawQ) {
    const { glyphs: directGlyphs } = extractDirectGlyphs(rawQ);
    const directInScript: GlyphMeta[] = [];
    const directCross: GlyphMeta[] = [];
    for (const meta of directGlyphs) {
      const cp = meta.char.codePointAt(0) ?? -1;
      if (matchesHistoricalScript(cp, targetScript)) directInScript.push(meta);
      else directCross.push(meta);
    }
    if (directInScript.length > 0) {
      const merged = [...directInScript, ...directCross];
      return { items: merged.slice(offset, offset + limit), total: merged.length };
    }
    const aliasHit = HISTORICAL_SEARCH_ALIASES.find(([, re]) => re.test(rawQ));
    if (aliasHit) {
      targetScript = aliasHit[0];
    } else {
      const fallback = buildRankedCatalog('all', rawQ, counts);
      return { items: fallback.slice(offset, offset + limit), total: fallback.length };
    }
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
  const safeLimit = Math.max(1, Math.min(CATALOG_PAGE_MAX_LIMIT, Math.floor(limit)));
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

  const hasMore =
    slice.length > 0 &&
    (group === 'historical'
      ? slice.length === safeLimit && safeOffset + slice.length < total
      : safeOffset + slice.length < total);

  return {
    items: slice,
    atlas: pageAtlas,
    total,
    offset: safeOffset,
    limit: safeLimit,
    hasMore,
    incomplete,
  };
}

export function getRelatedGlyphs(meta: GlyphMeta, counts: Record<string, number>, maxCount = 12): GlyphMeta[] {
  const seen = new Set<string>([meta.id]);
  const results: GlyphMeta[] = [];
  const pushGlyph = (m: GlyphMeta | undefined): void => {
    if (!m || seen.has(m.id) || results.length >= maxCount) return;
    seen.add(m.id);
    results.push(compactMeta(m));
  };

  // Historical scripts (tier 4): return crisp neighboring glyphs from the same script
  const cp = meta.char.codePointAt(0) ?? -1;
  const extBlock = lookupExtendedRange(cp);
  if (extBlock?.historicalScript && extBlock.tier === 4) {
    for (let delta = 1; delta <= 64 && results.length < maxCount; delta++) {
      for (const candCp of [cp + delta, cp - delta]) {
        if (results.length >= maxCount) break;
        if (isKnownMissingV2Glyph(candCp) || !matchesHistoricalScript(candCp, extBlock.historicalScript)) continue;
        pushGlyph(lookupGlyphById('U+' + candCp.toString(16).toUpperCase().padStart(4, '0')));
      }
    }
    return results;
  }

  // 1. Curated cognates first (e.g., 愛 ↔ 爱, 學 ↔ 学, 樂 ↔ 楽 ↔ 乐)
  for (const cog of meta.cognates || []) {
    pushGlyph(CATALOG_BY_CHAR[cog]);
  }

  // 2. Precomputed multilingual embedding neighbors (Qwen3-Embedding-0.6B, all 9,530 Tier-1 Hanzi)
  // Prefer drawn candidates (counts[id] > 0) first within the top-16 semantic list, preserving semantic order.
  let embeddedChars = getEmbeddedHanziNeighbors(meta.char);
  if (!embeddedChars && ((cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0x2f800 && cp <= 0x2fa1f))) {
    const norm = meta.char.normalize('NFKC');
    if (norm && norm !== meta.char && Array.from(norm).length === 1) {
      pushGlyph(CATALOG_BY_CHAR[norm]);
      embeddedChars = getEmbeddedHanziNeighbors(norm);
    }
  }
  if (embeddedChars && embeddedChars.length > 0) {
    const drawnCands: GlyphMeta[] = [];
    const undrawnCands: GlyphMeta[] = [];
    for (const ch of embeddedChars) {
      const m = CATALOG_BY_CHAR[ch];
      if (!m || seen.has(m.id)) continue;
      if ((counts[m.id] || 0) > 0) drawnCands.push(m);
      else undrawnCands.push(m);
    }
    for (const m of drawnCands) pushGlyph(m);
    for (const m of undrawnCands) pushGlyph(m);
    if (results.length >= maxCount) return results;
  }

  // 3. Structural / phonetic neighbors for Kana, Hangul, Bopomofo, and Punctuation
  let structuredChars: string[] | null = null;
  if (meta.scriptType === 'hiragana' || meta.scriptType === 'katakana') {
    structuredChars = getKanaRelatedChars(meta, maxCount);
  } else if (meta.scriptType === 'hangul_syllable') {
    structuredChars = getHangulSyllableRelatedChars(meta, counts, maxCount);
  } else if (meta.scriptType === 'hangul_jamo') {
    structuredChars = getHangulJamoRelatedChars(meta, counts, maxCount);
  } else if (meta.scriptType === 'bopomofo') {
    structuredChars = getBopomofoRelatedChars(meta, maxCount);
  } else if (meta.scriptType === 'punctuation') {
    structuredChars = getPunctuationRelatedChars(meta, maxCount);
  }
  if (structuredChars) {
    for (const ch of structuredChars) pushGlyph(CATALOG_BY_CHAR[ch]);
    if (results.length >= maxCount) return results;
  }

  // 4. Fallback for rare Ext B–J (tier 3) & unembedded BMP Tier-2 CJK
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
    pushGlyph(item);
  }

  // Final safety fallback from CATALOG if needed
  for (const item of CATALOG) {
    if (results.length >= maxCount) break;
    pushGlyph(item);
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
