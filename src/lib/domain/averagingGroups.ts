import type { Point, Stroke } from '$lib/types';
import {
  DOT_LEN, analyzeStrokeGeometry, inkShareDiff, isClosed, minStrokeTangentCos,
  simplify, smoothCloseLoop, strokeLength,
} from './strokeGeometry';
import { lineUpWithOrder } from './averagingAlign';
import {
  CONSISTENT_CURSIVE_MAX_SHARP, CONSISTENT_CURSIVE_MIN_TIGHT,
  MAX_GROUP_WEIGHT, MAX_ORDER_VARIANTS, MAX_TIMELINE_POINTS, MIN_STROKE_TANGENT_COS,
  PULL, SCRIBBLE_TIE_GAP, SPLIT_SHARE, VALID_ORDER_REGIONS, linesOf, mergeDistFor,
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

  let maxSup = -Infinity;
  for (const e of entries) if (e.effSup > maxSup) maxSup = e.effSup;
  const topSup = entries.filter((e) => Math.abs(e.effSup - maxSup) < 1e-6);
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
    let mean: Stroke = line.map(([x, y]): Point => [tenth(x / n), tenth(y / n)]);
    if (strokeLength(mean) < DOT_LEN) {
      const [cx, cy] = mean.reduce<[number, number]>(([ax, ay], p) => [ax + p[0] / mean.length, ay + p[1] / mean.length], [0, 0]);
      return [[tenth(cx), tenth(cy)], [tenth(cx + 1.5), tenth(cy + 1.5)]];
    }
    if (isClosed(mean)) {
      mean = smoothCloseLoop(mean).map(([x, y]): Point => [tenth(x), tenth(y)]);
      const simp: Stroke = simplify(mean, 1.8).map(([x, y]): Point => [tenth(x), tenth(y)]);
      if (simp.length >= 3) simp[simp.length - 1] = [simp[0][0], simp[0][1]];
      return simp;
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
  return String(key).split('-').map((v) => Number.parseInt(v, 10)).filter((v) => Number.isFinite(v));
}

export function advanceOrderState(
  orderVariants: Record<string, OrderVariantRecord>,
  orderTimeline: OrderTimelineRecord[],
  opts: {
    domStrokeCount: number; recordedStrokeCount?: number; orderKey: string; contributed: boolean;
    recordOrder?: boolean; region: string; nowIso: string; pull: number; drawingCount: number;
    strokes: Stroke[] | (() => Stroke[]); forceSnapshot?: boolean;
  }
) {
  const { domStrokeCount, recordedStrokeCount = domStrokeCount, orderKey, contributed, recordOrder = contributed, region, nowIso, pull, drawingCount, strokes, forceSnapshot = false } = opts;
  const allVariants: Record<string, OrderVariantRecord> = {};
  for (const [k, v] of Object.entries(orderVariants)) {
    const kLen = parseOrderKey(k).length;
    if (kLen <= 0) continue;
    allVariants[k] = recordOrder && kLen === recordedStrokeCount
      ? { ...v, weight: Math.round((v.weight || v.count || 1) * (1 - pull * 0.5) * 1000) / 1000 }
      : { ...v };
  }
  if (recordOrder && orderKey) {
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

  const domEntries = Object.entries(allVariants).filter(([k]) => parseOrderKey(k).length === domStrokeCount).sort((a, b) => b[1].weight - a[1].weight || b[1].count - a[1].count).slice(0, MAX_ORDER_VARIANTS);
  const sideEntries = Object.entries(allVariants).filter(([k]) => parseOrderKey(k).length !== domStrokeCount).sort((a, b) => b[1].count - a[1].count || b[1].weight - a[1].weight).slice(0, 6);
  const prunedVariants: Record<string, OrderVariantRecord> = Object.fromEntries([...domEntries, ...sideEntries]);
  const totalCount = domEntries.reduce((s, [, v]) => s + v.count, 0) || 1;
  const top = domEntries[0];
  const consensusOrder = top ? parseOrderKey(top[0]) : Array.from({ length: domStrokeCount }, (_, idx) => idx);
  const dominantShare = top ? Math.round((top[1].count / totalCount) * 100) : 100;
  const topOrders = domEntries.slice(0, 4).map(([k, v]) => ({ key: k, count: v.count, share: Math.round((v.count / totalCount) * 100) }));

  const lastSnap = orderTimeline[orderTimeline.length - 1];
  const dominantKey = orderKeyFromArray(consensusOrder);
  const orderSwitched = Boolean(lastSnap && lastSnap.dominantOrder !== dominantKey);
  const shouldSnap = forceSnapshot || !lastSnap || drawingCount <= 8 || orderSwitched ||
    Math.abs((lastSnap.dominantShare || 0) - dominantShare) >= 4 ||
    drawingCount - (lastSnap.drawingCount || 0) >= 3 ||
    String(lastSnap.at || '').slice(0, 10) !== nowIso.slice(0, 10);

  if (shouldSnap) {
    const snapStrokes = typeof strokes === 'function' ? strokes() : strokes;
    orderTimeline.push({ at: nowIso, drawingCount, dominantOrder: dominantKey, dominantShare, topOrders, strokes: snapStrokes });
    if (orderTimeline.length > MAX_TIMELINE_POINTS) {
      const head = orderTimeline[0], tail = orderTimeline.slice(-(MAX_TIMELINE_POINTS - 1));
      orderTimeline.length = 0;
      orderTimeline.push(head, ...tail);
    }
  }
  return { prunedVariants, consensusOrder, dominantKey, dominantShare, orderSwitched };
}
