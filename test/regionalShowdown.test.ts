import { describe, expect, it } from 'vitest';
import { shapeSimilarity } from '$lib/domain/averaging';
import {
  REGION_ORDER,
  computeRegionalShowdown,
  getRegionalEntry,
  normalizeShowdownRegion,
  pickComparisonPair,
} from '$lib/domain/regionalShowdown';
import type { Point, Stroke } from '$lib/types';

const YOU_BASE: Stroke[] = [
  [[200, 300], [820, 300]],
  [[500, 160], [340, 500], [180, 760]],
  [[420, 560], [780, 560], [780, 840], [420, 840], [420, 560]],
];
const YOU_JP_STYLE: Stroke[] = [
  [[190, 260], [830, 270]],
  [[520, 150], [360, 490], [200, 780]],
  [[440, 580], [790, 580], [790, 860], [440, 860], [440, 580]],
];
const BI_BASE: Stroke[] = [
  [[480, 220], [540, 340]],
  [[300, 400], [330, 720], [660, 760], [730, 620]],
  [[700, 220], [500, 540], [260, 820]],
  [[200, 480], [170, 630]],
  [[800, 440], [860, 600]],
];

const jitter = (strokes: Stroke[], dx: number, dy: number): Stroke[] =>
  strokes.map((s) => s.map(([x, y]): Point => [x + dx, y + dy]));
const reorder = (strokes: Stroke[], order: number[]): Stroke[] => order.map((idx) => strokes[idx]);

function expectCompactIntegerStrokes(strokes: Stroke[]) {
  expect(Array.isArray(strokes) && strokes.length > 0).toBe(true);
  for (const s of strokes) {
    expect(s.length).toBeGreaterThanOrEqual(2);
    for (const [x, y] of s) {
      expect(Number.isInteger(x)).toBe(true);
      expect(Number.isInteger(y)).toBe(true);
    }
  }
}

describe('regionalShowdown', () => {
  it('detects 右-style regional divergence (CN 0-1-2 vs JP 1-0-2) and rejects JP outlier scribble', () => {
    const cnDrawings = Array.from({ length: 4 }, (_, i) => ({
      strokes: jitter(reorder(YOU_BASE, [0, 1, 2]), (i - 1.5) * 6, (i % 2) * 5),
      region: 'cn', createdAt: `2026-12-20T0${i}:00:00Z`,
    }));
    const jpCleanDrawings = Array.from({ length: 4 }, (_, i) => ({
      strokes: jitter(reorder(YOU_JP_STYLE, [1, 0, 2]), (i - 1.5) * 5, -(i % 2) * 4),
      region: 'jp', createdAt: `2026-12-21T0${i}:00:00Z`,
    }));
    const jpOutlierScribble = {
      strokes: [[[140, 860], [860, 860]], [[140, 140], [860, 860]], [[860, 140], [860, 860]]] as Stroke[],
      region: 'jp', createdAt: '2026-12-21T09:00:00Z',
    };

    const showdown = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [...jpCleanDrawings, jpOutlierScribble, ...cnDrawings]);
    expect(showdown.regionCount).toBe(2);
    expect(showdown.totalDrawings).toBe(9);
    expect(showdown.regions.map((r) => r.region)).toEqual(['cn', 'jp']);
    expect(showdown.hasRegionalSplit).toBe(true);
    expect(showdown.splitType).toBe('order');
    expect(showdown.splitRegions).toEqual(['cn', 'jp']);

    const cn = getRegionalEntry(showdown, 'cn')!;
    const jp = getRegionalEntry(showdown, 'jp')!;
    expect(cn.consensusOrder).toEqual([0, 1, 2]);
    expectCompactIntegerStrokes(cn.meanStrokes);
    expect(jp.inlierCount).toBe(4);
    expect(jp.outliersRemoved).toBe(1);
    expect(jp.consensusOrder).toEqual([1, 0, 2]);
    expect(jp.dominantShare).toBe(100);
    expectCompactIntegerStrokes(jp.meanStrokes);
    expect(shapeSimilarity(jp.meanStrokes, YOU_JP_STYLE)).toBeGreaterThan(0.9);
  });

  it('orders 6 regions by population, handles strokes_json/tw_hk, sorts count DESC, and caps topOrders at 5', () => {
    const make = (region: string, order: number[], count: number, startHr: number, asJson = false) =>
      Array.from({ length: count }, (_, i) => {
        const strokes = jitter(reorder(BI_BASE, order), (i % 3) * 3, -(i % 2) * 3);
        const totalHr = startHr + i;
        const day = 20 + Math.floor(totalHr / 24);
        const hr = totalHr % 24;
        const ts = `2026-12-${String(day).padStart(2, '0')}T${String(hr).padStart(2, '0')}:00:00Z`;
        return asJson
          ? { strokes_json: JSON.stringify(strokes), region, created_at: ts }
          : { strokes, region, createdAt: ts };
      });

    const showdown = computeRegionalShowdown({ id: 'U+5FC5', char: '必' }, [
      ...make('hk', [2, 0, 1, 3, 4], 2, 0, true),
      ...make('tw_hk', [3, 1, 0, 2, 4], 1, 2),
      ...make('tw', [3, 1, 0, 2, 4], 2, 3),
      ...make('kr', [0, 1, 2, 3, 4], 2, 5),
      ...make('jp', [0, 2, 1, 3, 4], 6, 7),
      ...make('jp', [1, 0, 2, 3, 4], 4, 13),
      ...make('jp', [2, 0, 1, 3, 4], 3, 17),
      ...make('jp', [3, 1, 0, 2, 4], 2, 20),
      ...make('jp', [4, 0, 1, 2, 3], 1, 22),
      ...make('jp', [0, 1, 3, 2, 4], 1, 23),
      ...make('cn', [0, 1, 2, 3, 4], 3, 24),
      ...make('unknown_loc', [0, 1, 2, 3, 4], 1, 27),
    ]);

    expect(showdown.regions.map((r) => r.region)).toEqual(REGION_ORDER);
    expect(showdown.hasRegionalSplit).toBe(true);
    expect(showdown.splitRegions).toEqual(['cn', 'jp']);
    const jp = getRegionalEntry(showdown, 'jp')!;
    expect(jp.consensusOrder).toEqual([0, 2, 1, 3, 4]);
    expect(jp.dominantShare).toBe(Math.round((6 / 17) * 100));
    expect(jp.topOrders.length).toBe(5);
    expect(jp.topOrders.map((o) => o.count)).toEqual([6, 4, 3, 2, 1]);
    expect(getRegionalEntry(showdown, 'tw')!.drawingCount).toBe(3);
    expect(pickComparisonPair(showdown, null)?.map((r) => r.region)).toEqual(['cn', 'jp']);
    expect(pickComparisonPair(showdown, 'tw')?.map((r) => r.region)).toEqual(['cn', 'tw']);
    expect(pickComparisonPair(showdown, 'kr')?.map((r) => r.region)).toEqual(['jp', 'kr']);
  });

  it('detects stroke splits, avoids false splits, aligns to meanStrokes, and guards against regional hijacks', () => {
    const strokeSplit = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [
      ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(YOU_BASE, i * 4, 0), region: 'cn' })),
      ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(YOU_BASE.slice(0, 2), i * 4, 0), region: 'jp' })),
    ]);
    expect(strokeSplit.splitType).toBe('strokes');

    const aligned = computeRegionalShowdown(
      { id: 'U+53F3', char: '右', meanStrokes: reorder(YOU_BASE, [2, 0, 1]) },
      [
        ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(reorder(YOU_BASE, [0, 1, 2]), i * 3, 0), region: 'cn' })),
        ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(reorder(YOU_BASE, [1, 0, 2]), i * 3, 0), region: 'jp' })),
      ]
    );
    expect(getRegionalEntry(aligned, 'cn')!.consensusOrder).toEqual([1, 2, 0]);
    expect(getRegionalEntry(aligned, 'jp')!.consensusOrder).toEqual([2, 1, 0]);

    expect(normalizeShowdownRegion('tw_hk')).toBe('tw');
    expect(normalizeShowdownRegion('JP')).toBe('jp');
    expect(normalizeShowdownRegion('mars')).toBe('other');

    const makeGrid = (k: number): Stroke[] => {
      const h = Math.ceil(k / 2), v = k - h;
      return [
        ...Array.from({ length: h }, (_, i): Stroke => [[180, 180 + (640 * i) / Math.max(1, h - 1)], [820, 180 + (640 * i) / Math.max(1, h - 1)]]),
        ...Array.from({ length: v }, (_, j): Stroke => [[220 + (560 * j) / Math.max(1, v - 1), 160], [220 + (560 * j) / Math.max(1, v - 1), 840]]),
      ];
    };
    const global13 = makeGrid(13), global14 = makeGrid(14);
    const cursive6: Stroke[] = [
      [[200, 180], [500, 195], [220, 320], [510, 340], [230, 470]],
      [[560, 180], [820, 195], [580, 320], [820, 340], [590, 470]],
      [[200, 620], [800, 620]], [[200, 740], [800, 740]], [[380, 560], [380, 840]], [[640, 560], [640, 840]],
    ];
    const sd = computeRegionalShowdown({ id: 'U+6F22', char: '漢', drawingCount: 74, meanStrokes: global13 }, [
      { owner_id: 'cn_dup', session_id: 's_dup', region: 'cn', strokes: cursive6, created_at: '2026-12-24T16:11:56Z' },
      { owner_id: 'cn_dup', session_id: 's_dup', region: 'cn', strokes: cursive6, created_at: '2026-12-24T16:11:58Z' },
      { owner_id: 'cn_a', session_id: 's_a', region: 'cn', strokes: jitter(global13, 3, -2), created_at: '2026-12-24T07:18:00Z' },
      { owner_id: 'cn_b', session_id: 's_b', region: 'cn', strokes: jitter(global14, -4, 3), created_at: '2026-12-24T07:19:00Z' },
      { owner_id: 'tw_bad', region: 'tw', strokes: [[[160, 160], [840, 840]]], created_at: '2026-12-24T08:00:00Z' },
      { owner_id: 'tw_ok', region: 'tw', strokes: jitter(global13, 2, 2), created_at: '2026-12-24T08:01:00Z' },
      ...Array.from({ length: 4 }, (_, i) => ({ owner_id: `jp_${i}`, region: 'jp', strokes: jitter(global13, i * 3, -i * 2), created_at: `2026-12-24T09:0${i}:00Z` })),
    ]);
    expect(getRegionalEntry(sd, 'cn')!.drawingCount).toBe(3);
    expect(getRegionalEntry(sd, 'cn')!.strokeCount).toBe(13);
    expect(getRegionalEntry(sd, 'tw')!.strokeCount).toBe(13);
    expect(getRegionalEntry(sd, 'jp')!.orderTimeline.length).toBeGreaterThanOrEqual(2);
  });

  it('preserves all-time regionalTotals past LIMIT 200 (never erasing HK or truncating CN) and hydrates lifetime topOrders', () => {
    const recentSample = [
      ...Array.from({ length: 4 }, (_, i) => ({
        strokes: jitter(reorder(YOU_BASE, [0, 1, 2]), i * 3, 0),
        region: 'jp',
        createdAt: `2026-12-24T10:0${i}:00Z`,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        strokes: jitter(reorder(YOU_BASE, [1, 0, 2]), i * 3, 0),
        region: 'cn',
        createdAt: `2026-12-24T11:0${i}:00Z`,
      })),
    ];

    const showdown = computeRegionalShowdown(
      {
        id: 'U+53F3',
        char: '右',
        meanStrokes: YOU_BASE,
        strokeCount: 3,
        drawingCount: 1578,
        consensusOrder: [0, 1, 2],
        dominantShare: 80,
        orderVariants: {
          '0-1-2': { count: 945, weight: 10, regions: { jp: 550, kr: 300, cn: 42, tw: 30, hk: 17 } },
          '1-0-2': { count: 140, weight: 4, regions: { jp: 90, kr: 35, cn: 10, tw: 3, hk: 2 } },
          __other: { count: 30, weight: 0, strokeCount: 3, regions: { jp: 15, kr: 10, cn: 3, tw: 1, hk: 1 } },
        },
      },
      recentSample,
      { regionTotals: { jp: 702, kr: 534, cn: 60, tw: 36, hk: 21 } }
    );

    expect(showdown.totalDrawings).toBe(702 + 534 + 60 + 36 + 21);
    expect(showdown.regions.map((r) => [r.region, r.drawingCount])).toEqual([
      ['cn', 60],
      ['jp', 702],
      ['kr', 534],
      ['tw', 36],
      ['hk', 21],
    ]);
    // HK & KR & TW were completely absent from recentSample yet are preserved with hydrated lifetime topOrders
    const hk = getRegionalEntry(showdown, 'hk')!;
    expect(hk.drawingCount).toBe(21);
    expect(hk.inlierCount).toBe(20); // 17 + 2 + 1 (__other)
    expect(hk.outliersRemoved).toBe(1);
    expect(hk.topOrders.map((o) => o.count)).toEqual([17, 2]);
    expect(hk.topOrders[0].share).toBe(Math.round((17 / 20) * 100));

    // CN only had 2 rows in recentSample, yet shows true all-time 60 drawings & 55 matched (42 + 10 + 3 __other)
    const cn = getRegionalEntry(showdown, 'cn')!;
    expect(cn.drawingCount).toBe(60);
    expect(cn.inlierCount).toBe(55);
    expect(cn.topOrders.map((o) => o.count)).toEqual([42, 10]);
  });
});
