import type { Point, Stroke } from '$lib/types';
import {
  DOT_LEN, analyzeStrokeGeometry, inkShareDiff, minStrokeTangentCos,
  simplify, strokeLength,
} from './strokeGeometry';
import { lineUpWithOrder } from './averagingAlign';
import {
  CONSISTENT_CURSIVE_MAX_SHARP, CONSISTENT_CURSIVE_MIN_TIGHT,
  MAX_GROUP_WEIGHT, MAX_ORDER_VARIANTS, MAX_SUB_CLUSTERS, MAX_TIMELINE_POINTS, MIN_STROKE_TANGENT_COS,
  OVERFLOW_ORDER_KEY, PULL, SCRIBBLE_TIE_GAP, SPLIT_SHARE, VALID_ORDER_REGIONS, linesOf, mergeDistFor,
  mergeMaxStrokeFor, tenth, type OrderTimelineRecord, type OrderVariantRecord, type StrokeGroup,
} from './averagingTypes';

export function groupSupport(group: StrokeGroup | null | undefined): number {
  if (!group) return 0;
  return typeof group.count === 'number' && Number.isFinite(group.count) ? group.count : Number(group.n) || 0;
}

export function meanOfGroup(group: StrokeGroup): Stroke[] {
  return group.sum.map((line) => line.map(([x, y]): Point => [x / group.n, y / group.n]));
}

export function addToGroup(group: StrokeGroup, lines: ReadonlyArray<Stroke>, weight: number, countDelta = 1): void {
  const prevCount = groupSupport(group);
  group.sum = group.sum.map((line, i) =>
    line.map(([x, y], j): Point => [tenth(x + lines[i][j][0] * weight), tenth(y + lines[i][j][1] * weight)])
  );
  group.n = Math.round((group.n + weight) * 10000) / 10000;
  group.count = Math.round((prevCount + countDelta) * 10000) / 10000;
  if (group.n > MAX_GROUP_WEIGHT) {
    const scale = MAX_GROUP_WEIGHT / group.n;
    group.sum = group.sum.map((line) => line.map(([x, y]): Point => [tenth(x * scale), tenth(y * scale)]));
    group.n = MAX_GROUP_WEIGHT;
  }
}

export function addPartialToGroup(
  group: StrokeGroup,
  matches: ReadonlyArray<{ aligned: Stroke; weight: number } | null>
): void {
  const oldN = group.n;
  if (!(oldN > 0) || matches.length !== group.sum.length) return;
  let weightSum = 0;
  for (let i = 0; i < matches.length; i++) if (matches[i]) weightSum += matches[i]!.weight;
  if (weightSum <= 0) return;
  const avgW = weightSum / matches.length;
  const newN = Math.min(MAX_GROUP_WEIGHT, Math.round((oldN + avgW) * 10000) / 10000);
  const scaleUnmatched = newN / oldN;
  group.sum = group.sum.map((line, i) => {
    const m = matches[i];
    if (!m) {
      return scaleUnmatched === 1
        ? line
        : line.map(([x, y]): Point => [tenth(x * scaleUnmatched), tenth(y * scaleUnmatched)]);
    }
    const w = m.weight;
    const inv = newN / (oldN + w);
    return line.map(([x, y], j): Point => [
      tenth((x + m.aligned[j][0] * w) * inv),
      tenth((y + m.aligned[j][1] * w) * inv),
    ]);
  });
  group.n = newN;
}

export function fadeGroups(groups: Record<string, StrokeGroup>, pull = PULL): void {
  const keep = 1 - pull;
  for (const key of Object.keys(groups)) {
    const g = groups[key];
    g.n = Math.round(g.n * keep * 10000) / 10000;
    if (g.n < 0.02) { delete groups[key]; continue; }
    g.sum = g.sum.map((line) => line.map(([x, y]): Point => [tenth(x * keep), tenth(y * keep)]));
  }
}

export function mergeNearGroups(groups: Record<string, StrokeGroup>, key: string): string {
  if (!groups[key]) return key;
  const strokeCount = linesOf(key), mergeDist = mergeDistFor(strokeCount), mergeMaxStroke = mergeMaxStrokeFor(strokeCount);
  for (const other of Object.keys(groups)) {
    if (other === key || linesOf(other) !== strokeCount) continue;
    const sk = groupSupport(groups[key]), so = groupSupport(groups[other]);
    const [big, small] = sk > so || (sk === so && groups[key].n >= groups[other].n) ? [key, other] : [other, key];
    const to = meanOfGroup(groups[big]);
    const match = lineUpWithOrder(meanOfGroup(groups[small]), to);
    if (
      match.costDist > mergeDist || match.maxStrokeCost > mergeMaxStroke ||
      minStrokeTangentCos(match.unwarped, to) < MIN_STROKE_TANGENT_COS ||
      inkShareDiff(match.unwarped, to) > SPLIT_SHARE / 2
    ) continue;
    addToGroup(groups[big], match.aligned, groups[small].n, groupSupport(groups[small]));
    delete groups[small];
    return mergeNearGroups(groups, big);
  }
  return key;
}

export function dominantGroupKey(groups: Record<string, StrokeGroup> | null | undefined): string | null {
  if (!groups || typeof groups !== 'object') return null;
  const keys = Object.keys(groups).filter((k) => groups[k] && groups[k].n > 0);
  if (keys.length === 0) return null;
  if (keys.length === 1) return keys[0];

  const entries = keys.map((key) => {
    const g = groups[key], sup = groupSupport(g);
    const geom = Array.isArray(g.sum) && g.sum.length > 0 ? analyzeStrokeGeometry(meanOfGroup(g)) : { scribbleScore: 0, maxSharp: 0 };
    return { key, sup, effSup: sup, n: g.n, lines: linesOf(key), num: Number(key), scribble: geom.scribbleScore, maxSharp: geom.maxSharp };
  });

  for (const e of entries) {
    const uncorroboratedOrChaotic = e.sup < CONSISTENT_CURSIVE_MIN_TIGHT || e.maxSharp > CONSISTENT_CURSIVE_MAX_SHARP;
    if (uncorroboratedOrChaotic && (e.maxSharp >= 3 || e.scribble > 1000 || (e.scribble > 650 && e.maxSharp >= 2))) {
      const hasCleanHigher = entries.some(
        (r) => r !== e && r.lines >= e.lines + 1 && r.scribble <= 420 && r.maxSharp <= 1 && r.scribble + 250 <= e.scribble
      );
      if (hasCleanHigher) e.effSup = e.sup * (e.maxSharp >= 3 || e.scribble > 1000 ? 0.25 : 0.45);
    }
  }

  type GroupEntry = (typeof entries)[number];
  const pickBestEntry = (pool: GroupEntry[]): GroupEntry => {
    let bestEff = -Infinity;
    for (const e of pool) if (e.effSup > bestEff) bestEff = e.effSup;
    const topEff = pool.filter((e) => Math.abs(e.effSup - bestEff) < 1e-6);
    if (topEff.length === 1) return topEff[0];
    let bestN = -Infinity;
    for (const e of topEff) if (e.n > bestN) bestN = e.n;
    const tied = topEff.filter((e) => Math.abs(e.n - bestN) < 1e-6);
    if (tied.length === 1) return tied[0];
    const minCurl = Math.min(...tied.map((s) => s.scribble));
    return tied.filter((s) => s.scribble <= minCurl + SCRIBBLE_TIE_GAP).sort((a, b) => b.lines - a.lines || a.num - b.num)[0];
  };

  // Aggregate multi-cluster coherent support per stroke count (top MAX_SUB_CLUSTERS clusters with
  // support >= 2), while keeping the single largest cluster within the winning stroke count as primary.
  const byStrokeCount = new Map<number, GroupEntry[]>();
  for (const e of entries) {
    const list = byStrokeCount.get(e.lines) || [];
    list.push(e);
    byStrokeCount.set(e.lines, list);
  }
  const bucketWinners = Array.from(byStrokeCount.values()).map((bucketEntries) => {
    const primary = pickBestEntry(bucketEntries);
    const coherentSum = bucketEntries
      .filter((e) => e.sup >= 2 && e.effSup >= 1.5)
      .sort((a, b) => b.effSup - a.effSup || b.n - a.n)
      .slice(0, MAX_SUB_CLUSTERS)
      .reduce((sum, e) => sum + e.effSup, 0);
    return { primary, bucketSupport: Math.max(primary.effSup, coherentSum) };
  });

  let maxSup = -Infinity;
  for (const b of bucketWinners) if (b.bucketSupport > maxSup) maxSup = b.bucketSupport;
  const topSup = bucketWinners.filter((b) => Math.abs(b.bucketSupport - maxSup) < 1e-6).map((b) => b.primary);
  if (topSup.length === 1) return topSup[0].key;

  let maxN = -Infinity;
  for (const e of topSup) if (e.n > maxN) maxN = e.n;
  const tied = topSup.filter((e) => Math.abs(e.n - maxN) < 1e-6);
  if (tied.length === 1) return tied[0].key;

  const minCurl = Math.min(...tied.map((s) => s.scribble));
  return tied.filter((s) => s.scribble <= minCurl + SCRIBBLE_TIE_GAP).sort((a, b) => b.lines - a.lines || a.num - b.num)[0].key;
}

export function simplifySumToStrokes(sum: ReadonlyArray<Stroke>, n: number): Stroke[] {
  return sum.map((line) => {
    const mean: Stroke = line.map(([x, y]): Point => [tenth(x / n), tenth(y / n)]);
    if (strokeLength(mean) < DOT_LEN) {
      const [cx, cy] = mean.reduce<[number, number]>(([ax, ay], p) => [ax + p[0] / mean.length, ay + p[1] / mean.length], [0, 0]);
      return [[tenth(cx), tenth(cy)], [tenth(cx + 1.5), tenth(cy + 1.5)]];
    }
    return simplify(mean, 1.8).map(([x, y]): Point => [tenth(x), tenth(y)]);
  });
}

export function extractMeanStrokes(groups: Record<string, StrokeGroup> | null | undefined): { key: string | null; strokes: Stroke[] } {
  const pick = dominantGroupKey(groups);
  if (!pick || !groups?.[pick]) return { key: null, strokes: [] };
  const { n, sum } = groups[pick];
  return { key: pick, strokes: simplifySumToStrokes(sum, n) };
}

export function orderKeyFromArray(order: ReadonlyArray<number>): string { return order.join('-'); }

export function parseOrderKey(key: string): number[] {
  if (!key || key === OVERFLOW_ORDER_KEY) return [];
  return String(key).split('-').map((v) => Number.parseInt(v, 10)).filter((v) => Number.isFinite(v));
}

function mergeRegionCounts(target: Record<string, number>, source: Record<string, number> | undefined): void {
  if (!source) return;
  for (const [rKey, rCnt] of Object.entries(source)) {
    const n = Number(rCnt) || 0;
    if (n > 0) target[rKey] = (target[rKey] || 0) + n;
  }
}

export function summarizeDominantOrderVariants(
  orderVariants: Record<string, OrderVariantRecord> | null | undefined,
  domStrokeCount: number
): { consensusOrder: number[]; dominantShare: number; totalCount: number } | null {
  if (!orderVariants || domStrokeCount <= 0) return null;
  const domEntries = Object.entries(orderVariants)
    .filter(([k, v]) => k !== OVERFLOW_ORDER_KEY && parseOrderKey(k).length === domStrokeCount && (v?.count || 0) > 0)
    .sort((a, b) => (b[1].count - a[1].count) || ((b[1].weight || 0) - (a[1].weight || 0)));
  if (domEntries.length === 0) return null;
  const ov = orderVariants[OVERFLOW_ORDER_KEY];
  const overflowCount =
    ov && (ov.count || 0) > 0 && (!ov.strokeCount || ov.strokeCount === domStrokeCount)
      ? Number(ov.count) || 0
      : 0;
  const totalCount = domEntries.reduce((s, [, v]) => s + (Number(v.count) || 0), 0) + overflowCount;
  if (totalCount <= 0) return null;
  const top = domEntries[0];
  return {
    consensusOrder: parseOrderKey(top[0]),
    dominantShare: Math.round(((Number(top[1].count) || 0) / totalCount) * 100),
    totalCount,
  };
}

export function remapOrderVariantsAndTimeline(
  orderVariants: Record<string, OrderVariantRecord> | null | undefined,
  orderTimeline: ReadonlyArray<OrderTimelineRecord> | null | undefined,
  oldToNew: ReadonlyArray<number>,
  strokeCount: number
): {
  orderVariants: Record<string, OrderVariantRecord>;
  orderTimeline: OrderTimelineRecord[];
  summary: { consensusOrder: number[]; dominantShare: number; totalCount: number } | null;
} {
  const remapKey = (key: string): string => {
    const arr = parseOrderKey(key);
    if (arr.length !== strokeCount) return key;
    if (arr.some((idx) => idx < 0 || idx >= oldToNew.length)) return key;
    return orderKeyFromArray(arr.map((oldIdx) => oldToNew[oldIdx]));
  };

  const remappedVariants: Record<string, OrderVariantRecord> = {};
  for (const [k, v] of Object.entries(orderVariants || {})) {
    if (!v) continue;
    if (k === OVERFLOW_ORDER_KEY) {
      remappedVariants[OVERFLOW_ORDER_KEY] = {
        ...v,
        key: OVERFLOW_ORDER_KEY,
        regions: { ...(v.regions || {}) },
      };
      continue;
    }
    const nextKey = remapKey(k);
    const existing = remappedVariants[nextKey];
    if (!existing) {
      remappedVariants[nextKey] = { ...v, regions: { ...(v.regions || {}) } };
    } else {
      existing.count = (Number(existing.count) || 0) + (Number(v.count) || 0);
      existing.weight = Math.round(((Number(existing.weight) || 0) + (Number(v.weight) || 0)) * 1000) / 1000;
      mergeRegionCounts(existing.regions, v.regions);
      if (v.firstSeenAt && (!existing.firstSeenAt || v.firstSeenAt < existing.firstSeenAt)) {
        existing.firstSeenAt = v.firstSeenAt;
      }
      if (v.lastSeenAt && (!existing.lastSeenAt || v.lastSeenAt > existing.lastSeenAt)) {
        existing.lastSeenAt = v.lastSeenAt;
      }
    }
  }

  const remappedTimeline: OrderTimelineRecord[] = (Array.isArray(orderTimeline) ? orderTimeline : []).map((pt) => {
    const at = typeof pt.at === 'string' && pt.at.length >= 10 ? pt.at.slice(0, 10) : undefined;
    return {
      ...(at ? { at } : {}),
      drawingCount: Number(pt.drawingCount) || 0,
      dominantOrder: remapKey(pt.dominantOrder),
      dominantShare: Number(pt.dominantShare) || 0,
      ...(Array.isArray(pt.topOrders)
        ? { topOrders: pt.topOrders.map((o: { key: string; count: number; share: number }) => ({ ...o, key: remapKey(o.key) })) }
        : {}),
    };
  });

  return {
    orderVariants: remappedVariants,
    orderTimeline: remappedTimeline,
    summary: summarizeDominantOrderVariants(remappedVariants, strokeCount),
  };
}

export function advanceOrderState(
  orderVariants: Record<string, OrderVariantRecord>,
  orderTimeline: OrderTimelineRecord[],
  opts: {
    domStrokeCount: number; recordedStrokeCount?: number; orderKey: string; contributed: boolean;
    recordOrder?: boolean; region: string; nowIso: string; pull: number; drawingCount: number;
    strokes?: Stroke[] | (() => Stroke[]); forceSnapshot?: boolean;
  }
) {
  const { domStrokeCount, recordedStrokeCount = domStrokeCount, orderKey, contributed, recordOrder = contributed, region, nowIso, pull, drawingCount, forceSnapshot = false } = opts;
  const allVariants: Record<string, OrderVariantRecord> = {};
  let overflowRecord: OrderVariantRecord | null = null;

  for (const [k, v] of Object.entries(orderVariants)) {
    if (!v) continue;
    if (k === OVERFLOW_ORDER_KEY) {
      if ((v.count || 0) > 0 && (!v.strokeCount || v.strokeCount === domStrokeCount)) {
        overflowRecord = {
          key: OVERFLOW_ORDER_KEY,
          strokeCount: domStrokeCount,
          count: Number(v.count) || 0,
          weight: 0,
          regions: { ...(v.regions || {}) },
          ...(v.firstSeenAt ? { firstSeenAt: v.firstSeenAt } : {}),
          ...(v.lastSeenAt ? { lastSeenAt: v.lastSeenAt } : {}),
        };
      }
      continue;
    }
    const kLen = parseOrderKey(k).length;
    if (kLen <= 0) continue;
    allVariants[k] = recordOrder && kLen === recordedStrokeCount
      ? { ...v, weight: Math.round((v.weight || v.count || 1) * (1 - pull * 0.5) * 1000) / 1000 }
      : { ...v };
  }
  if (recordOrder && orderKey && orderKey !== OVERFLOW_ORDER_KEY) {
    const existing: OrderVariantRecord = allVariants[orderKey] || {
      count: 0, weight: 0, regions: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 }, firstSeenAt: nowIso, lastSeenAt: nowIso,
    };
    existing.count += 1;
    existing.weight = Math.round((existing.weight + 1) * 1000) / 1000;
    existing.lastSeenAt = nowIso;
    const regKey = VALID_ORDER_REGIONS.has(region) ? region : 'other';
    existing.regions = { ...(existing.regions || {}), [regKey]: (existing.regions?.[regKey] || 0) + 1 };
    allVariants[orderKey] = existing;
  }

  const allDomEntries = Object.entries(allVariants)
    .filter(([k]) => parseOrderKey(k).length === domStrokeCount)
    .sort((a, b) => (b[1].count - a[1].count) || (b[1].weight - a[1].weight));
  const domEntries = allDomEntries.slice(0, MAX_ORDER_VARIANTS);
  const droppedDomEntries = allDomEntries.slice(MAX_ORDER_VARIANTS);

  if (droppedDomEntries.length > 0) {
    if (!overflowRecord) {
      overflowRecord = {
        key: OVERFLOW_ORDER_KEY,
        strokeCount: domStrokeCount,
        count: 0,
        weight: 0,
        regions: { cn: 0, jp: 0, kr: 0, tw: 0, hk: 0, other: 0 },
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
      };
    }
    for (const [, dropped] of droppedDomEntries) {
      overflowRecord.count += Number(dropped.count) || 0;
      mergeRegionCounts(overflowRecord.regions, dropped.regions);
      if (dropped.firstSeenAt && (!overflowRecord.firstSeenAt || dropped.firstSeenAt < overflowRecord.firstSeenAt)) {
        overflowRecord.firstSeenAt = dropped.firstSeenAt;
      }
      if (dropped.lastSeenAt && (!overflowRecord.lastSeenAt || dropped.lastSeenAt > overflowRecord.lastSeenAt)) {
        overflowRecord.lastSeenAt = dropped.lastSeenAt;
      }
    }
  }

  const sideEntries = Object.entries(allVariants)
    .filter(([k]) => parseOrderKey(k).length !== domStrokeCount)
    .sort((a, b) => (b[1].count - a[1].count) || (b[1].weight - a[1].weight))
    .slice(0, 24);
  const prunedVariants: Record<string, OrderVariantRecord> = Object.fromEntries([...domEntries, ...sideEntries]);
  if (overflowRecord && overflowRecord.count > 0) {
    prunedVariants[OVERFLOW_ORDER_KEY] = overflowRecord;
  }

  const overflowCount = overflowRecord?.count || 0;
  const totalCount = domEntries.reduce((s, [, v]) => s + v.count, 0) + overflowCount || 1;
  const top = domEntries[0];
  const consensusOrder = top ? parseOrderKey(top[0]) : Array.from({ length: domStrokeCount }, (_, idx) => idx);
  const dominantShare = top ? Math.round((top[1].count / totalCount) * 100) : 100;

  const lastSnap = orderTimeline[orderTimeline.length - 1];
  const dominantKey = orderKeyFromArray(consensusOrder);
  const orderSwitched = Boolean(lastSnap && lastSnap.dominantOrder !== dominantKey);
  const dayKey = nowIso.slice(0, 10);
  const shouldSnap = forceSnapshot || !lastSnap || drawingCount <= 8 || orderSwitched ||
    Math.abs((lastSnap.dominantShare || 0) - dominantShare) >= 4 ||
    drawingCount - (lastSnap.drawingCount || 0) >= 3 ||
    String(lastSnap.at || '').slice(0, 10) !== dayKey;

  if (shouldSnap) {
    orderTimeline.push({ at: dayKey, drawingCount, dominantOrder: dominantKey, dominantShare });
    if (orderTimeline.length > MAX_TIMELINE_POINTS) {
      const head = orderTimeline[0], tail = orderTimeline.slice(-(MAX_TIMELINE_POINTS - 1));
      orderTimeline.length = 0;
      orderTimeline.push(head, ...tail);
    }
  }
  return { prunedVariants, consensusOrder, dominantKey, dominantShare, orderSwitched };
}
