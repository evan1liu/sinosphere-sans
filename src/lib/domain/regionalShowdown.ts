/**
 * Sinosphere Sans — Regional Stroke-Order Showdown Engine (strict TypeScript)
 */
import type { OrderVariantEntry, Point, RegionId, RegionalOrderSummary, RegionalShowdown, RegionalShowdownEntry, Stroke } from '$lib/types';
import {
  POINTS, fitBox, lineUpWithOrder, orderKeyFromArray, parseOrderKey,
  recomputeGlyphFromDrawings, resample, type RawDrawingRecord,
} from './averaging';
import { OVERFLOW_ORDER_KEY } from './averagingTypes';

export const REGION_ORDER: ReadonlyArray<RegionId> = ['cn', 'jp', 'kr', 'tw', 'hk', 'other'];
const REGION_SET = new Set<string>(REGION_ORDER);
const NAMED_REGIONS = new Set<string>(['cn', 'jp', 'kr', 'tw', 'hk']);
const MAX_TOP_ORDERS = 5;

export function normalizeShowdownRegion(region: string | null | undefined): RegionId {
  const key = String(region || '').trim().toLowerCase();
  if (key === 'tw_hk') return 'tw';
  return REGION_SET.has(key) ? (key as RegionId) : 'other';
}

const isValidRef = (strokes: unknown): strokes is Stroke[] =>
  Array.isArray(strokes) &&
  strokes.length > 0 &&
  strokes.every((s) => Array.isArray(s) && s.length >= 1 && Array.isArray(s[0]) && Number.isFinite(s[0][0]) && Number.isFinite(s[0][1]));

function compactIntegerStrokes(strokes: ReadonlyArray<Stroke> | null | undefined): Stroke[] {
  return (Array.isArray(strokes) ? strokes : []).map((stroke) => {
    if (!Array.isArray(stroke) || stroke.length === 0) return [];
    const out: Point[] = [];
    for (const pt of stroke) {
      const x = Math.round(pt[0]), y = Math.round(pt[1]);
      const prev = out[out.length - 1];
      if (!prev || prev[0] !== x || prev[1] !== y) out.push([x, y]);
    }
    if (out.length === 1 && stroke.length >= 2) out.push([out[0][0] + 1, out[0][1] + 1]);
    return out;
  });
}

const isSplitEligible = (e: RegionalShowdownEntry | null | undefined): boolean =>
  Boolean(e && e.drawingCount >= 2 && (e.inlierCount ?? e.drawingCount) >= 2);
const regionsDisagree = (a: RegionalShowdownEntry | null | undefined, b: RegionalShowdownEntry | null | undefined): boolean =>
  Boolean(a && b && (a.strokeCount !== b.strokeCount || a.consensusOrderKey !== b.consensusOrderKey));

function findFirstSplitPair(pool: RegionalShowdownEntry[]): [RegionalShowdownEntry, RegionalShowdownEntry] | null {
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      if (regionsDisagree(pool[i], pool[j])) return [pool[i], pool[j]];
    }
  }
  return null;
}

function sumRegionCountFromMap(regions: Record<string, number> | undefined, targetRegion: RegionId): number {
  if (!regions) return 0;
  let sum = 0;
  for (const [rKey, cnt] of Object.entries(regions)) {
    if (normalizeShowdownRegion(rKey) === targetRegion) sum += Number(cnt) || 0;
  }
  return sum;
}

function extractLifetimeRegionalOrders(
  orderVariants: Record<string, OrderVariantEntry & { strokeCount?: number }> | null | undefined,
  region: RegionId,
  strokeCount: number
): { topOrders: RegionalOrderSummary[]; totalCount: number } | null {
  if (!orderVariants || strokeCount <= 0) return null;
  const rows: Array<{ orderKey: string; order: number[]; count: number; weight: number }> = [];
  let overflowCount = 0;

  for (const [key, v] of Object.entries(orderVariants)) {
    if (!v) continue;
    if (key === OVERFLOW_ORDER_KEY) {
      if (!v.strokeCount || v.strokeCount === strokeCount) {
        overflowCount += sumRegionCountFromMap(v.regions, region);
      }
      continue;
    }
    const order = parseOrderKey(key);
    if (order.length !== strokeCount) continue;
    const cnt = sumRegionCountFromMap(v.regions, region);
    if (cnt > 0) rows.push({ orderKey: key, order, count: cnt, weight: Number(v.weight) || 0 });
  }

  const totalCount = rows.reduce((s, r) => s + r.count, 0) + overflowCount;
  if (totalCount <= 0 || rows.length === 0) return null;

  rows.sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
  const topOrders: RegionalOrderSummary[] = rows.slice(0, MAX_TOP_ORDERS).map((r) => ({
    orderKey: r.orderKey,
    order: r.order,
    count: r.count,
    share: Math.round((r.count / totalCount) * 100),
  }));
  return { topOrders, totalCount };
}

export function computeRegionalShowdown(
  glyphMeta: {
    id?: string;
    glyphId?: string;
    char?: string;
    meanStrokes?: Stroke[];
    drawingCount?: number;
    strokeCount?: number;
    consensusOrder?: number[];
    dominantShare?: number;
    orderVariants?: Record<string, OrderVariantEntry & { strokeCount?: number }>;
  } | null | undefined,
  rawDrawings: ReadonlyArray<RawDrawingRecord> | null | undefined,
  opts: {
    maxPerRegion?: number;
    pull?: number;
    referenceStrokes?: Stroke[];
    referenceCount?: number;
    regionTotals?: Record<string, number>;
    recomputeFn?: typeof recomputeGlyphFromDrawings;
  } = {}
): RegionalShowdown {
  const glyphId = glyphMeta?.id || glyphMeta?.glyphId || '', char = glyphMeta?.char || '';
  const rowsByRegion = new Map<RegionId, RawDrawingRecord[]>(REGION_ORDER.map((r) => [r, []]));
  for (const rec of Array.isArray(rawDrawings) ? rawDrawings : []) {
    if (rec && typeof rec === 'object') rowsByRegion.get(normalizeShowdownRegion(rec.region))!.push(rec);
  }

  const normalizedTotals = new Map<RegionId, number>();
  if (opts.regionTotals && typeof opts.regionTotals === 'object') {
    for (const [rawReg, rawCnt] of Object.entries(opts.regionTotals)) {
      const cnt = Number(rawCnt) || 0;
      if (cnt <= 0) continue;
      const bucket = normalizeShowdownRegion(rawReg);
      normalizedTotals.set(bucket, (normalizedTotals.get(bucket) || 0) + cnt);
    }
  }

  const maxPerRegion = typeof opts.maxPerRegion === 'number' && opts.maxPerRegion > 0 ? Math.floor(opts.maxPerRegion) : null;
  const externalRef = opts.referenceStrokes || glyphMeta?.meanStrokes;
  const hasValidRef = isValidRef(externalRef);
  const refStrokeCount = hasValidRef ? externalRef.length : (Number(glyphMeta?.strokeCount) || 0);
  const refCount = Number(opts.referenceCount ?? glyphMeta?.drawingCount) || (Array.isArray(rawDrawings) ? rawDrawings.length : 0);
  const recomputeOpts = {
    ...(typeof opts.pull === 'number' ? { pull: opts.pull } : {}),
    ...(hasValidRef && refCount >= 4 ? { referenceStrokes: externalRef, referenceCount: refCount } : {}),
  };

  const rawResultByRegion = new Map<RegionId, { region: RegionId; computed: ReturnType<typeof recomputeGlyphFromDrawings>; validCount: number }>();
  const rawResults: Array<{ region: RegionId; computed: ReturnType<typeof recomputeGlyphFromDrawings>; validCount: number }> = [];
  for (const region of REGION_ORDER) {
    let regionRows = rowsByRegion.get(region)!;
    if (!regionRows.length) continue;
    if (maxPerRegion && regionRows.length > maxPerRegion) {
      regionRows = [...regionRows]
        .sort((a, b) => String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')))
        .slice(0, maxPerRegion);
    }
    const recompute = opts.recomputeFn ?? recomputeGlyphFromDrawings;
    const computed = recompute(glyphMeta, regionRows, recomputeOpts);
    const validCount = computed?.recomputeStats?.validCount || 0;
    if (validCount >= 1 && computed.strokeCount > 0 && computed.meanStrokes?.length > 0) {
      const item = { region, computed, validCount };
      rawResults.push(item);
      rawResultByRegion.set(region, item);
    }
  }

  const hasAnyRegion = rawResults.length > 0 || (hasValidRef && normalizedTotals.size > 0);
  if (!hasAnyRegion) {
    return { glyphId, char, totalDrawings: 0, regionCount: 0, hasRegionalSplit: false, splitType: 'none', splitRegions: null, regions: [] };
  }

  const refByStrokeCount = new Map<number, { sourceRegion: RegionId | null; resampled: Stroke[] }>();
  if (hasValidRef) {
    const resampled = fitBox(externalRef).map((s) => resample(s, POINTS));
    refByStrokeCount.set(resampled.length, { sourceRegion: null, resampled });
  }
  for (const item of rawResults) {
    const k = item.computed.strokeCount;
    if (refByStrokeCount.has(k)) continue;
    const preferred = rawResults.find((r) => r.computed.strokeCount === k && (r.computed.recomputeStats?.inlierCount || 0) >= 2) || item;
    refByStrokeCount.set(k, { sourceRegion: preferred.region, resampled: fitBox(preferred.computed.meanStrokes).map((s) => resample(s, POINTS)) });
  }

  const regions: RegionalShowdownEntry[] = [];
  for (const region of REGION_ORDER) {
    const rawItem = rawResultByRegion.get(region);
    const allTimeTotal = normalizedTotals.get(region) || 0;

    if (rawItem) {
      const { computed, validCount } = rawItem;
      const k = computed.strokeCount, compactLocal = compactIntegerStrokes(computed.meanStrokes), ref = refByStrokeCount.get(k);
      let sharedToLocal = Array.from({ length: k }, (_, i) => i), localToShared = sharedToLocal;
      if (ref && ref.sourceRegion !== region) {
        const regResampled = fitBox(computed.meanStrokes).map((s) => resample(s, POINTS));
        const match = lineUpWithOrder(regResampled, ref.resampled, true);
        sharedToLocal = match.canonicalToDrawn; localToShared = match.drawnOrderOfCanonical;
      }
      const meanStrokes = sharedToLocal.map((localIdx) => compactLocal[localIdx]);
      const rawLocalConsensus = Array.isArray(computed.consensusOrder) && computed.consensusOrder.length === k ? computed.consensusOrder : Array.from({ length: k }, (_, i) => i);
      let consensusOrder = rawLocalConsensus.map((localIdx) => localToShared[localIdx]);
      let consensusOrderKey = orderKeyFromArray(consensusOrder);

      const ovEntry = computed.orderVariants?.[OVERFLOW_ORDER_KEY];
      const ovCount = ovEntry && (ovEntry.count || 0) > 0 && (!ovEntry.strokeCount || ovEntry.strokeCount === k) ? Number(ovEntry.count) || 0 : 0;
      const variantEntries = Object.entries(computed.orderVariants || {})
        .filter(([localKey, v]) => localKey !== OVERFLOW_ORDER_KEY && parseOrderKey(localKey).length === k && (v?.count || 0) > 0)
        .sort((a, b) => ((b[1].count || 0) - (a[1].count || 0)) || ((b[1].weight || 0) - (a[1].weight || 0)));
      const sampleVariantTotal = variantEntries.reduce((sum, [, v]) => sum + (v.count || 0), 0) + ovCount;
      const totalVariantCount = sampleVariantTotal || 1;
      const computedInliers = computed.recomputeStats?.inlierCount ?? validCount;
      const drawingCount = Math.max(validCount, allTimeTotal);

      let topOrders: RegionalOrderSummary[] = variantEntries.length > 0
        ? variantEntries.slice(0, MAX_TOP_ORDERS).map(([localKey, v]) => {
            const order = parseOrderKey(localKey).map((localIdx) => localToShared[localIdx]);
            const count = Number(v.count) || 0;
            return { orderKey: orderKeyFromArray(order), order, count, share: Math.round((count / totalVariantCount) * 100) };
          })
        : [{ orderKey: consensusOrderKey, order: consensusOrder, count: computedInliers, share: 100 }];
      let inlierCount = Math.max(computedInliers, Math.min(validCount, sampleVariantTotal));
      let dominantShare = typeof computed.dominantShare === 'number' && Number.isFinite(computed.dominantShare)
        ? Math.round(computed.dominantShare)
        : topOrders[0]?.share ?? 100;
      let outliersRemoved = allTimeTotal > validCount
        ? Math.max(0, drawingCount - inlierCount)
        : (computed.recomputeStats?.outliersRemoved ?? Math.max(0, drawingCount - inlierCount));

      // When recent sample was truncated by LIMIT 200 and glyphMeta carries richer all-time orderVariants
      // for the same stroke count, hydrate this region's topOrders & matched total from lifetime tallies.
      if (allTimeTotal > validCount && hasValidRef && k === refStrokeCount && glyphMeta?.orderVariants) {
        const lifetime = extractLifetimeRegionalOrders(glyphMeta.orderVariants, region, k);
        if (lifetime && lifetime.totalCount > sampleVariantTotal) {
          topOrders = lifetime.topOrders;
          consensusOrder = topOrders[0].order;
          consensusOrderKey = topOrders[0].orderKey;
          dominantShare = topOrders[0].share;
          inlierCount = Math.min(drawingCount, lifetime.totalCount);
          outliersRemoved = Math.max(0, drawingCount - inlierCount);
        }
      }

      const orderTimeline = Array.isArray(computed.orderTimeline)
        ? computed.orderTimeline.map((pt) => {
            const mappedOrder = parseOrderKey(pt.dominantOrder).map((localIdx) => localToShared[localIdx]);
            return { drawingCount: Number(pt.drawingCount) || 0, dominantOrder: orderKeyFromArray(mappedOrder), dominantShare: typeof pt.dominantShare === 'number' ? Math.round(pt.dominantShare) : 100 };
          })
        : [];
      regions.push({ region, drawingCount, inlierCount, outliersRemoved, strokeCount: k, meanStrokes, consensusOrder, consensusOrderKey, dominantShare, topOrders, orderTimeline });
    } else if (allTimeTotal > 0 && hasValidRef && refStrokeCount > 0) {
      // Region has historical drawings in D1 even though none fell inside the latest LIMIT 200 window
      const k = refStrokeCount;
      const lifetime = extractLifetimeRegionalOrders(glyphMeta?.orderVariants, region, k);
      const fallbackOrder =
        Array.isArray(glyphMeta?.consensusOrder) && glyphMeta.consensusOrder.length === k
          ? glyphMeta.consensusOrder
          : Array.from({ length: k }, (_, i) => i);
      const topOrders = lifetime ? lifetime.topOrders : [];
      const consensusOrder = topOrders[0]?.order ?? fallbackOrder;
      const consensusOrderKey = orderKeyFromArray(consensusOrder);
      const dominantShare = topOrders[0]?.share ?? (typeof glyphMeta?.dominantShare === 'number' ? Math.round(glyphMeta.dominantShare) : 100);
      const inlierCount = lifetime ? Math.min(allTimeTotal, lifetime.totalCount) : 0;
      const outliersRemoved = lifetime ? Math.max(0, allTimeTotal - inlierCount) : 0;
      regions.push({
        region,
        drawingCount: allTimeTotal,
        inlierCount,
        outliersRemoved,
        strokeCount: k,
        meanStrokes: compactIntegerStrokes(externalRef),
        consensusOrder,
        consensusOrderKey,
        dominantShare,
        topOrders,
        orderTimeline: [],
      });
    }
  }

  const eligible = regions.filter(isSplitEligible);
  let strokeSplit = false, orderSplit = false, splitRegions: [RegionId, RegionId] | null = null;
  if (eligible.length >= 2) {
    strokeSplit = new Set(eligible.map((r) => r.strokeCount)).size >= 2;
    const ordersByCount = new Map<number, Set<string>>();
    for (const r of eligible) {
      const set = ordersByCount.get(r.strokeCount) || new Set<string>();
      set.add(r.consensusOrderKey);
      ordersByCount.set(r.strokeCount, set);
    }
    orderSplit = Array.from(ordersByCount.values()).some((set) => set.size >= 2);
    const pair = findFirstSplitPair(eligible.filter((r) => NAMED_REGIONS.has(r.region))) || findFirstSplitPair(eligible);
    splitRegions = pair ? [pair[0].region, pair[1].region] : null;
  }
  const hasRegionalSplit = strokeSplit || orderSplit;
  const splitType = strokeSplit && orderSplit ? 'both' : strokeSplit ? 'strokes' : orderSplit ? 'order' : 'none';
  return { glyphId, char, totalDrawings: regions.reduce((sum, r) => sum + r.drawingCount, 0), regionCount: regions.length, hasRegionalSplit, splitType, splitRegions, regions };
}

export function getRegionalEntry(showdown: RegionalShowdown | null | undefined, regionId: string | null | undefined): RegionalShowdownEntry | null {
  if (!showdown || !Array.isArray(showdown.regions) || !regionId || regionId === 'all') return null;
  const normalized = normalizeShowdownRegion(regionId);
  return showdown.regions.find((r) => r.region === normalized) || null;
}

export function pickComparisonPair(showdown: RegionalShowdown | null | undefined, selectedRegion: string | null = null): [RegionalShowdownEntry, RegionalShowdownEntry] | null {
  if (!showdown || !showdown.hasRegionalSplit || !Array.isArray(showdown.regions)) return null;
  const eligible = showdown.regions.filter(isSplitEligible);
  if (eligible.length < 2) return null;
  const rankOf = (reg: RegionId): number => { const idx = REGION_ORDER.indexOf(reg); return idx === -1 ? 99 : idx; };
  const orderPair = (a: RegionalShowdownEntry, b: RegionalShowdownEntry): [RegionalShowdownEntry, RegionalShowdownEntry] =>
    rankOf(a.region) <= rankOf(b.region) ? [a, b] : [b, a];

  const active = selectedRegion && selectedRegion !== 'all' ? eligible.find((r) => r.region === normalizeShowdownRegion(selectedRegion)) : null;
  if (active) {
    const others = eligible.filter((r) => r.region !== active.region);
    const counterpart = others.find((r) => NAMED_REGIONS.has(r.region) && regionsDisagree(active, r)) || others.find((r) => regionsDisagree(active, r));
    if (counterpart) return orderPair(active, counterpart);
  }
  if (Array.isArray(showdown.splitRegions) && showdown.splitRegions.length === 2) {
    const a = eligible.find((r) => r.region === showdown.splitRegions![0]);
    const b = eligible.find((r) => r.region === showdown.splitRegions![1]);
    if (a && b && regionsDisagree(a, b)) return orderPair(a, b);
  }
  return findFirstSplitPair(eligible.filter((r) => NAMED_REGIONS.has(r.region))) || findFirstSplitPair(eligible);
}
