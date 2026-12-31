import { ORDER_PALETTE, ORDER_PALETTE_DARK, parseOrderKey } from '$lib/constants';
import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
import type { VariantRow } from '$lib/components/StrokeOrderVariants.svelte';
import type {
  AtlasEntry,
  GlyphDetail,
  OrderVariantEntry,
  RegionalShowdownEntry,
  Stroke,
  StrokeCountStyleSummary,
  TimelinePoint,
} from '$lib/types';

export interface StrokeCountOrderPayload {
  ok: true;
  glyphId: string;
  char: string;
  strokeCount: number;
  totalDrawings: number;
  inlierCount: number;
  meanStrokes: Stroke[];
  consensusOrder: number[];
  dominantShare: number;
  orderVariants: Record<string, OrderVariantEntry>;
  orderTimeline: TimelinePoint[];
}

export function computeOverflowOrderCount(params: {
  activeRegionEntry: RegionalShowdownEntry | null;
  isViewingAltStyle: boolean;
  activeStyleDetail: StrokeCountOrderPayload | null;
  selectedStrokeCount: number | null;
  glyphDetail: GlyphDetail | null;
  strokeCount: number;
}): number {
  const { activeRegionEntry, isViewingAltStyle, activeStyleDetail, selectedStrokeCount, glyphDetail, strokeCount } = params;
  if (activeRegionEntry) return 0;
  if (isViewingAltStyle) {
    const ov = activeStyleDetail?.orderVariants?.[OVERFLOW_ORDER_KEY] as { count?: number; strokeCount?: number } | undefined;
    if (!ov || !ov.count) return 0;
    const targetSc = activeStyleDetail?.strokeCount || selectedStrokeCount || 0;
    if (targetSc && ov.strokeCount && ov.strokeCount !== targetSc) return 0;
    return Number(ov.count) || 0;
  }
  const ov = glyphDetail?.orderVariants?.[OVERFLOW_ORDER_KEY] as { count?: number; strokeCount?: number } | undefined;
  if (!ov || !ov.count) return 0;
  if (strokeCount && ov.strokeCount && ov.strokeCount !== strokeCount) return 0;
  return Number(ov.count) || 0;
}

export function buildSortedVariants(params: {
  activeRegionEntry: RegionalShowdownEntry | null;
  isViewingAltStyle: boolean;
  activeStyleDetail: StrokeCountOrderPayload | null;
  selectedStrokeCount: number | null;
  glyphDetail: GlyphDetail | null;
  strokeCount: number;
  overflowOrderCount: number;
  isDark: boolean;
}): VariantRow[] {
  const {
    activeRegionEntry,
    isViewingAltStyle,
    activeStyleDetail,
    selectedStrokeCount,
    glyphDetail,
    strokeCount,
    overflowOrderCount,
    isDark,
  } = params;
  const palette = isDark ? ORDER_PALETTE_DARK : ORDER_PALETTE;

  if (activeRegionEntry?.topOrders?.length) {
    const ordered = [...activeRegionEntry.topOrders].sort((a, b) => b.count - a.count);
    const denom =
      Math.max(
        activeRegionEntry.inlierCount ?? 0,
        ordered.reduce((s, o) => s + o.count, 0)
      ) || 1;
    return ordered.map((o, idx) => ({
      key: o.orderKey,
      count: o.count,
      share: Math.round((o.count / denom) * 100),
      regions: { [activeRegionEntry.region]: o.count },
      color: palette[idx % palette.length],
    }));
  }

  if (isViewingAltStyle) {
    if (!activeStyleDetail) return [];
    const targetSc = activeStyleDetail.strokeCount || selectedStrokeCount || 0;
    const entries = Object.entries(activeStyleDetail.orderVariants || {})
      .filter(([key]) => key !== OVERFLOW_ORDER_KEY && (!targetSc || parseOrderKey(key).length === targetSc))
      .map(([key, v]) => ({ key, count: v.count || 0, weight: v.weight || 0, regions: v.regions || {} }))
      .filter((e) => e.count > 0)
      .sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
    const total =
      Math.max(
        activeStyleDetail.inlierCount || 0,
        entries.reduce((s, e) => s + e.count, 0) + overflowOrderCount
      ) || 1;
    return entries.map((e, idx) => ({
      key: e.key,
      count: e.count,
      share: Math.round((e.count / total) * 100),
      regions: e.regions,
      color: palette[idx % palette.length],
    }));
  }

  const entries = Object.entries(glyphDetail?.orderVariants || {})
    .filter(([key]) => key !== OVERFLOW_ORDER_KEY && (!strokeCount || parseOrderKey(key).length === strokeCount))
    .map(([key, v]) => ({ key, count: v.count || 0, weight: v.weight || 0, regions: v.regions || {} }))
    .filter((e) => e.count > 0)
    .sort((a, b) => (b.count - a.count) || (b.weight - a.weight));
  const total = entries.reduce((s, e) => s + e.count, 0) + overflowOrderCount || 1;
  return entries.map((e, idx) => ({
    key: e.key,
    count: e.count,
    share: Math.round((e.count / total) * 100),
    regions: e.regions,
    color: palette[idx % palette.length],
  }));
}

export function resolveActiveOrderArray(params: {
  selectedOrderKey: string | null;
  activeRegionEntry: RegionalShowdownEntry | null;
  glyphDetail: GlyphDetail | null;
  atlasEntry: AtlasEntry | null;
  crowdStrokes: Stroke[];
  strokeCount: number;
}): number[] {
  const { selectedOrderKey, activeRegionEntry, glyphDetail, atlasEntry, crowdStrokes, strokeCount } = params;
  if (selectedOrderKey) {
    const parsed = parseOrderKey(selectedOrderKey);
    if (parsed.length === strokeCount) return parsed;
  }
  if (activeRegionEntry?.consensusOrder?.length === strokeCount) return activeRegionEntry.consensusOrder;
  if (glyphDetail?.consensusOrder?.length === strokeCount) return glyphDetail.consensusOrder;
  if (atlasEntry?.o?.length === strokeCount) return atlasEntry.o;
  return crowdStrokes.map((_, i) => i);
}

export function resolveStyleOrderArray(
  activeStyleDetail: StrokeCountOrderPayload | null,
  activeStyleEntry: StrokeCountStyleSummary | null
): number[] | null {
  if (activeStyleDetail?.meanStrokes?.length) {
    const len = activeStyleDetail.meanStrokes.length;
    if (activeStyleDetail.consensusOrder?.length === len) return activeStyleDetail.consensusOrder;
    return activeStyleDetail.meanStrokes.map((_, i) => i);
  }
  if (!activeStyleEntry?.meanStrokes?.length) return null;
  const len = activeStyleEntry.meanStrokes.length;
  if (activeStyleEntry.consensusOrder?.length === len) return activeStyleEntry.consensusOrder;
  return activeStyleEntry.meanStrokes.map((_, i) => i);
}

export function resolveHeroOrderArray(params: {
  isViewingSingle: boolean;
  heroStrokes: Stroke[];
  heroStrokeCount: number;
  selectedOrderKey: string | null;
  activeStyleStrokes: Stroke[] | null;
  activeStyleOrder: number[] | null;
  activeOrderArray: number[];
}): number[] {
  const { isViewingSingle, heroStrokes, heroStrokeCount, selectedOrderKey, activeStyleStrokes, activeStyleOrder, activeOrderArray } = params;
  if (isViewingSingle) return heroStrokes.map((_, i) => i);
  if (selectedOrderKey) {
    const parsed = parseOrderKey(selectedOrderKey);
    if (parsed.length === heroStrokeCount) return parsed;
  }
  if (activeStyleStrokes) {
    return activeStyleOrder ?? activeStyleStrokes.map((_, i) => i);
  }
  return activeOrderArray;
}

export async function fetchStrokeCountOrder(
  glyphId: string,
  fallbackChar: string,
  targetStrokes: number,
  signal?: AbortSignal
): Promise<StrokeCountOrderPayload> {
  const res = await fetch(
    `/api/glyphs/${encodeURIComponent(glyphId)}/stroke-order?strokes=${targetStrokes}`,
    { signal, cache: 'no-cache' }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = (await res.json()) as Partial<StrokeCountOrderPayload>;
  if (!data?.ok || !Array.isArray(data.meanStrokes)) {
    throw new Error('Invalid stroke-order payload');
  }
  return {
    ok: true,
    glyphId: data.glyphId ?? glyphId,
    char: data.char ?? fallbackChar,
    strokeCount: Number(data.strokeCount) || targetStrokes,
    totalDrawings: Number(data.totalDrawings) || 0,
    inlierCount: Number(data.inlierCount) || 0,
    meanStrokes: data.meanStrokes,
    consensusOrder: Array.isArray(data.consensusOrder) ? data.consensusOrder : [],
    dominantShare: Number(data.dominantShare) || 0,
    orderVariants: data.orderVariants && typeof data.orderVariants === 'object' ? data.orderVariants : {},
    orderTimeline: Array.isArray(data.orderTimeline) ? data.orderTimeline : [],
  };
}
