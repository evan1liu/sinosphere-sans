import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeSimilarity } from '../shared/averaging.js';
import {
  REGION_ORDER,
  computeRegionalShowdown,
  getRegionalEntry,
  normalizeShowdownRegion,
  pickComparisonPair,
} from '../shared/regionalShowdown.js';

// 右-style 3-stroke geometry: 0=horizontal 一, 1=diagonal 丿, 2=lower box 口
const YOU_BASE = [
  [[200, 300], [820, 300]],
  [[500, 160], [340, 500], [180, 760]],
  [[420, 560], [780, 560], [780, 840], [420, 840], [420, 560]],
];
const YOU_JP_STYLE = [
  [[190, 260], [830, 270]],
  [[520, 150], [360, 490], [200, 780]],
  [[440, 580], [790, 580], [790, 860], [440, 860], [440, 580]],
];
// 必-style 5-stroke geometry
const BI_BASE = [
  [[480, 220], [540, 340]],
  [[300, 400], [330, 720], [660, 760], [730, 620]],
  [[700, 220], [500, 540], [260, 820]],
  [[200, 480], [170, 630]],
  [[800, 440], [860, 600]],
];

const jitter = (strokes, dx, dy) => strokes.map((s) => s.map(([x, y]) => [x + dx, y + dy]));
const reorder = (strokes, order) => order.map((idx) => strokes[idx]);

function assertCompactIntegerStrokes(strokes, label) {
  assert.ok(Array.isArray(strokes) && strokes.length > 0, `${label}: expected non-empty meanStrokes`);
  for (const s of strokes) {
    assert.ok(Array.isArray(s) && s.length >= 2, `${label}: each stroke must have >= 2 points`);
    for (const [x, y] of s) {
      assert.equal(Number.isInteger(x), true, `${label}: expected integer x, got ${x}`);
      assert.equal(Number.isInteger(y), true, `${label}: expected integer y, got ${y}`);
    }
  }
}

test('右-style regional divergence: CN 0-1-2 vs JP 1-0-2 with JP outlier scribble cleanly rejected', () => {
  const cnDrawings = Array.from({ length: 4 }, (_, i) => ({
    strokes: jitter(reorder(YOU_BASE, [0, 1, 2]), (i - 1.5) * 6, (i % 2) * 5),
    region: 'cn',
    createdAt: `2026-12-20T0${i}:00:00Z`,
  }));
  const jpCleanDrawings = Array.from({ length: 4 }, (_, i) => ({
    strokes: jitter(reorder(YOU_JP_STYLE, [1, 0, 2]), (i - 1.5) * 5, -(i % 2) * 4),
    region: 'jp',
    createdAt: `2026-12-21T0${i}:00:00Z`,
  }));
  const jpOutlierScribble = {
    strokes: [[[140, 860], [860, 860]], [[140, 140], [860, 860]], [[860, 140], [860, 860]]],
    region: 'jp',
    createdAt: '2026-12-21T09:00:00Z',
  };

  // Feed JP before CN to confirm output ordering is strictly population-ordered
  const showdown = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [...jpCleanDrawings, jpOutlierScribble, ...cnDrawings]);

  assert.equal(showdown.regionCount, 2);
  assert.equal(showdown.totalDrawings, 9);
  assert.deepEqual(showdown.regions.map((r) => r.region), ['cn', 'jp']);
  assert.equal(showdown.hasRegionalSplit, true);
  assert.equal(showdown.splitType, 'order');
  assert.deepEqual(showdown.splitRegions, ['cn', 'jp']);

  const cn = getRegionalEntry(showdown, 'cn');
  const jp = getRegionalEntry(showdown, 'jp');
  assert.equal(cn.drawingCount, 4);
  assert.equal(cn.strokeCount, 3);
  assert.deepEqual(cn.consensusOrder, [0, 1, 2]);
  assert.equal(cn.dominantShare, 100);
  assert.deepEqual(cn.topOrders, [{ orderKey: '0-1-2', order: [0, 1, 2], count: 4, share: 100 }]);
  assertCompactIntegerStrokes(cn.meanStrokes, 'cn');

  assert.equal(jp.drawingCount, 5);
  assert.equal(jp.inlierCount, 4, 'Outlier scribble inside JP must be rejected');
  assert.equal(jp.outliersRemoved, 1);
  assert.equal(jp.strokeCount, 3);
  assert.deepEqual(jp.consensusOrder, [1, 0, 2]);
  assert.equal(jp.dominantShare, 100, 'Rejected outlier must not dilute JP dominantShare');
  assert.deepEqual(jp.topOrders, [{ orderKey: '1-0-2', order: [1, 0, 2], count: 4, share: 100 }]);
  assertCompactIntegerStrokes(jp.meanStrokes, 'jp');

  assert.ok(shapeSimilarity(jp.meanStrokes, YOU_JP_STYLE) > 0.9, 'JP meanStrokes must stay clean after rejecting outlier');
  assert.notDeepEqual(cn.meanStrokes, jp.meanStrokes);
  assert.notDeepEqual(cn.consensusOrder, jp.consensusOrder);
});

test('必-style 6-region population ordering, asymmetric permutations, strokes_json, tw_hk, and top-3 orders cap', () => {
  const make = (region, order, count, startHr, asJson = false) =>
    Array.from({ length: count }, (_, i) => {
      const strokes = jitter(reorder(BI_BASE, order), (i % 3) * 3, -(i % 2) * 3);
      return asJson
        ? { strokes_json: JSON.stringify(strokes), region, created_at: `2026-12-20T${String(startHr + i).padStart(2, '0')}:00:00Z` }
        : { strokes, region, createdAt: `2026-12-20T${String(startHr + i).padStart(2, '0')}:00:00Z` };
    });

  const rawDrawings = [
    ...make('hk', [2, 0, 1, 3, 4], 2, 0, true),
    ...make('tw_hk', [3, 1, 0, 2, 4], 1, 2), // legacy tw_hk -> tw
    ...make('tw', [3, 1, 0, 2, 4], 2, 3),    // asymmetric 5-cycle permutation!
    ...make('kr', [0, 1, 2, 3, 4], 2, 5),
    ...make('jp', [0, 2, 1, 3, 4], 4, 7),
    ...make('jp', [1, 0, 2, 3, 4], 2, 11),
    ...make('jp', [2, 0, 1, 3, 4], 1, 13),
    ...make('jp', [3, 1, 0, 2, 4], 1, 14),
    ...make('cn', [0, 1, 2, 3, 4], 3, 15),
    ...make('unknown_loc', [0, 1, 2, 3, 4], 1, 18),
  ];

  const showdown = computeRegionalShowdown({ id: 'U+5FC5', char: '必' }, rawDrawings);

  assert.deepEqual(showdown.regions.map((r) => r.region), REGION_ORDER);
  assert.equal(showdown.hasRegionalSplit, true);
  assert.deepEqual(showdown.splitRegions, ['cn', 'jp']);

  const jp = getRegionalEntry(showdown, 'jp');
  assert.deepEqual(jp.consensusOrder, [0, 2, 1, 3, 4]);
  assert.equal(jp.dominantShare, 50);
  assert.equal(jp.topOrders.length, 3, 'topOrders must cap at top 3 per region');
  assert.deepEqual(jp.topOrders[0], { orderKey: '0-2-1-3-4', order: [0, 2, 1, 3, 4], count: 4, share: 50 });
  assert.deepEqual(jp.topOrders[1], { orderKey: '1-0-2-3-4', order: [1, 0, 2, 3, 4], count: 2, share: 25 });

  assert.equal(getRegionalEntry(showdown, 'tw').drawingCount, 3);
  assert.deepEqual(getRegionalEntry(showdown, 'tw').consensusOrder, [3, 1, 0, 2, 4]);
  assert.deepEqual(getRegionalEntry(showdown, 'hk').consensusOrder, [2, 0, 1, 3, 4]);

  assert.deepEqual(pickComparisonPair(showdown, null).map((r) => r.region), ['cn', 'jp']);
  assert.deepEqual(pickComparisonPair(showdown, 'tw').map((r) => r.region), ['cn', 'tw']);
  assert.deepEqual(pickComparisonPair(showdown, 'kr').map((r) => r.region), ['jp', 'kr']);
});

test('detects stroke-count splits and avoids false splits on agreement or <2 drawings', () => {
  const strokeSplit = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [
    ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(YOU_BASE, i * 4, 0), region: 'cn' })),
    ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(YOU_BASE.slice(0, 2), i * 4, 0), region: 'jp' })),
  ]);
  assert.equal(strokeSplit.hasRegionalSplit, true);
  assert.equal(strokeSplit.splitType, 'strokes');
  assert.equal(getRegionalEntry(strokeSplit, 'cn').strokeCount, 3);
  assert.equal(getRegionalEntry(strokeSplit, 'jp').strokeCount, 2);

  const agreed = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [
    ...Array.from({ length: 3 }, (_, i) => ({ strokes: jitter(YOU_BASE, i * 4, 0), region: 'cn' })),
    ...Array.from({ length: 3 }, (_, i) => ({ strokes: jitter(YOU_JP_STYLE, i * 4, 0), region: 'jp' })),
  ]);
  assert.equal(agreed.hasRegionalSplit, false);
  assert.equal(agreed.splitType, 'none');
  assert.equal(pickComparisonPair(agreed, 'jp'), null);

  const singleJp = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [
    ...Array.from({ length: 3 }, (_, i) => ({ strokes: jitter(YOU_BASE, i * 4, 0), region: 'cn' })),
    { strokes: reorder(YOU_JP_STYLE, [1, 0, 2]), region: 'jp' },
  ]);
  assert.equal(singleJp.regionCount, 2);
  assert.deepEqual(getRegionalEntry(singleJp, 'jp').consensusOrder, [1, 0, 2]);
  assert.equal(singleJp.hasRegionalSplit, false, 'Single drawing in a region must not trigger hasRegionalSplit');
});

test('aligns to glyphMeta.meanStrokes when provided and safely ignores invalid drawings', () => {
  const showdown = computeRegionalShowdown(
    { id: 'U+53F3', char: '右', meanStrokes: reorder(YOU_BASE, [2, 0, 1]) },
    [
      ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(reorder(YOU_BASE, [0, 1, 2]), i * 3, 0), region: 'cn' })),
      ...Array.from({ length: 2 }, (_, i) => ({ strokes: jitter(reorder(YOU_BASE, [1, 0, 2]), i * 3, 0), region: 'jp' })),
    ]
  );
  assert.deepEqual(getRegionalEntry(showdown, 'cn').consensusOrder, [1, 2, 0]);
  assert.deepEqual(getRegionalEntry(showdown, 'jp').consensusOrder, [2, 1, 0]);
  assert.equal(showdown.hasRegionalSplit, true);

  const empty = computeRegionalShowdown({ id: 'U+53F3', char: '右' }, [
    null,
    { strokes: [], region: 'cn' },
    { strokes_json: 'not-json', region: 'jp' },
    { strokes: [[[100, 100], [101, 101]]], region: 'tw' },
  ]);
  assert.equal(empty.regionCount, 0);
  assert.equal(empty.hasRegionalSplit, false);
  assert.equal(normalizeShowdownRegion('tw_hk'), 'tw');
  assert.equal(normalizeShowdownRegion('JP'), 'jp');
  assert.equal(normalizeShowdownRegion('mars'), 'other');
});

test('漢-style regional protection: global shape/stroke prior blocks cursive/off-char hijacks and emits regional orderTimeline', () => {
  // Clean 13-stroke grid-like character representing global consensus (n=50)
  const makeGrid = (k) => {
    const h = Math.ceil(k / 2);
    const v = k - h;
    return [
      ...Array.from({ length: h }, (_, i) => [[180, 180 + (640 * i) / Math.max(1, h - 1)], [820, 180 + (640 * i) / Math.max(1, h - 1)]]),
      ...Array.from({ length: v }, (_, j) => [[220 + (560 * j) / Math.max(1, v - 1), 160], [220 + (560 * j) / Math.max(1, v - 1), 840]]),
    ];
  };
  const global13 = makeGrid(13);
  const global14 = makeGrid(14);
  const offCharSlash = [[[160, 160], [840, 840]]];
  // 2-stroke cursive + 4 normal strokes = 6-stroke mild cursive that passes validateStrokes
  const cursive6 = [
    [[200, 180], [500, 195], [220, 320], [510, 340], [230, 470]],
    [[560, 180], [820, 195], [580, 320], [820, 340], [590, 470]],
    [[200, 620], [800, 620]],
    [[200, 740], [800, 740]],
    [[380, 560], [380, 840]],
    [[640, 560], [640, 840]],
  ];

  const rawDrawings = [
    // CN: 2 duplicate cursive 6-stroke retries + 1 clean 13-stroke + 1 clean 14-stroke
    { owner_id: 'cn_dup', session_id: 's_dup', region: 'cn', strokes: cursive6, created_at: '2026-12-24T16:11:56Z' },
    { owner_id: 'cn_dup', session_id: 's_dup', region: 'cn', strokes: cursive6, created_at: '2026-12-24T16:11:58Z' },
    { owner_id: 'cn_a', session_id: 's_a', region: 'cn', strokes: jitter(global13, 3, -2), created_at: '2026-12-24T07:18:00Z' },
    { owner_id: 'cn_b', session_id: 's_b', region: 'cn', strokes: jitter(global14, -4, 3), created_at: '2026-12-24T07:19:00Z' },
    // TW: 1 off-character 1-stroke slash + 1 clean 13-stroke drawing (랑 [tw] regression!)
    { owner_id: 'tw_bad', region: 'tw', strokes: offCharSlash, created_at: '2026-12-24T08:00:00Z' },
    { owner_id: 'tw_ok', region: 'tw', strokes: jitter(global13, 2, 2), created_at: '2026-12-24T08:01:00Z' },
    // JP: 4 clean 13-stroke drawings to verify regional orderTimeline
    ...Array.from({ length: 4 }, (_, i) => ({
      owner_id: `jp_${i}`,
      region: 'jp',
      strokes: jitter(global13, i * 3, -i * 2),
      created_at: `2026-12-24T09:0${i}:00Z`,
    })),
  ];

  const sd = computeRegionalShowdown(
    { id: 'U+6F22', char: '漢', drawingCount: 74, meanStrokes: global13 },
    rawDrawings
  );

  const cn = getRegionalEntry(sd, 'cn');
  assert.equal(cn.drawingCount, 3, 'Duplicate same-owner retry must be deduplicated from regional count');
  assert.equal(cn.strokeCount, 13, 'CN must prefer clean 13-stroke (matching global prior) over 6-stroke cursive');

  const tw = getRegionalEntry(sd, 'tw');
  assert.equal(tw.strokeCount, 13, 'TW off-character 1-stroke slash must never beat clean on-character 13-stroke drawing');

  const jp = getRegionalEntry(sd, 'jp');
  assert.equal(jp.drawingCount, 4);
  assert.ok(Array.isArray(jp.orderTimeline) && jp.orderTimeline.length >= 2, 'Regional showdown must include compact orderTimeline');
  assert.equal(jp.orderTimeline[jp.orderTimeline.length - 1].drawingCount, 4, 'Regional orderTimeline end must match regional drawingCount');
  assert.equal(jp.orderTimeline[0].strokes, undefined, 'Regional orderTimeline must stay compact without embedded stroke geometry');
});
