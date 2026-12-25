import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeStrokeGeometry,
  applyDrawingToGlyph,
  dominantGroupKey,
  recomputeGlyphFromDrawings,
  validateStrokes,
} from '../shared/averaging.js';

const SCRIBBLE_REASON =
  'Please lift your finger between strokes instead of connecting multiple strokes into one scribble.';

const sampleArc = (cx, cy, rx, ry, startDeg, endDeg, steps = 24) =>
  Array.from({ length: steps + 1 }, (_, i) => {
    const rad = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
    return [cx + rx * Math.cos(rad), cy + ry * Math.sin(rad)];
  });

const sampleSpiral = (cx, cy, r0, r1, turns, stepsPerTurn = 24) => {
  const n = Math.round(turns * stepsPerTurn);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n;
    const a = t * turns * 2 * Math.PI;
    const r = r0 + (r1 - r0) * t;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
};

const makeCleanStrokes = (count) => {
  const half = Math.ceil(count / 2);
  const h = Array.from({ length: half }, (_, i) => {
    const y = 180 + (640 * i) / Math.max(1, half - 1);
    return [[180, y], [820, y]];
  });
  const v = Array.from({ length: count - half }, (_, j) => {
    const x = 220 + (560 * j) / Math.max(1, count - half - 1);
    return [[x, 160], [x, 840]];
  });
  return [...h, ...v];
};

const makeCursiveSquiggle = (count = 6) =>
  Array.from({ length: count }, (_, i) => {
    const y = 180 + i * 110;
    return [
      [180, y],
      [780, y + 15],
      [260, y + 40],
      [760, y + 55],
      ...sampleArc(420, y + 25, 130, 55, 0, 340, 22),
    ];
  });

// Sub-threshold mildly loopy strokes (valid individually, but high scribbleScore vs clean strokes)
const makeMildCursive = (count = 6) =>
  Array.from({ length: count }, (_, i) => {
    const y = 180 + i * 110;
    return [[200, y], ...sampleArc(490, y + 20, 200, 42, 180, 490, 18)];
  });

const emptyState = (glyphId = 'U+9C57', char = '鱗') => ({
  glyphId, char, drawingCount: 0, strokeCount: 0, groups: {}, meanStrokes: [],
  consensusOrder: [], dominantShare: 100, orderVariants: {}, orderTimeline: [],
});

test('analyzeStrokeGeometry matches formula and ignores sub-24-unit micro-jitter', () => {
  assert.deepEqual(analyzeStrokeGeometry([]), { maxLen: 0, maxDeg: 0, maxSharp: 0, avgDeg: 0, scribbleScore: 0 });
  const jitteryLine = Array.from({ length: 41 }, (_, i) => [150 + i * 17, 500 + (i % 2 ? -4 : 4)]);
  const g = analyzeStrokeGeometry([jitteryLine]);
  assert.equal(g.maxSharp, 0);
  assert.ok(g.maxDeg < 30, `Expected <30 deg on jittery straight line, got ${g.maxDeg}`);
  assert.ok(g.maxLen > 700);
  assert.ok(Math.abs(g.scribbleScore - (g.avgDeg + g.maxDeg * 0.5 + g.maxSharp * 90)) < 1e-9);
});

test('legitimate curvy Kana, Hangul, and Hanzi strokes ALL pass validateStrokes', () => {
  const cases = [
    ['の', [[[500, 220], [430, 420], [340, 620], ...sampleArc(310, 640, 95, 110, 90, 270, 14), ...sampleArc(520, 500, 260, 270, -110, 100, 24)]]],
    ['ぬ', [[[260, 240], [340, 480], [500, 740]], [[560, 200], [460, 460], ...sampleArc(340, 640, 140, 110, 20, 320, 22), ...sampleArc(560, 520, 220, 220, -130, 120, 24), ...sampleArc(700, 680, 95, 75, -40, 280, 18)]]],
    ['る', [[[280, 200], [680, 200], [260, 520], ...sampleArc(500, 590, 240, 190, -155, 140, 24), ...sampleArc(410, 720, 95, 70, 185, 500, 20)]]],
    ['ㅇ', [sampleArc(500, 500, 260, 260, -90, 285, 32)]],
    ['乙', [[[240, 220], [700, 220], [300, 680], ...sampleArc(500, 740, 200, 90, 160, 20, 14), [760, 620]]]],
    ['凸', [[[200, 780], [200, 480], [380, 480], [380, 220], [620, 220], [620, 480], [800, 480], [800, 780]], [[200, 780], [800, 780]]]],
  ];
  for (const [label, strokes] of cases) {
    const geom = analyzeStrokeGeometry(strokes);
    const res = validateStrokes(strokes);
    assert.equal(res.ok, true, `${label} must pass (got ${res.reason}; deg=${Math.round(geom.maxDeg)}, sharp=${geom.maxSharp})`);
  }
});

test('blatant multi-radical zigzag, spiral, and combo scribbles are rejected by validateStrokes', () => {
  const zigzag = [[[180, 180], [820, 220], [180, 310], [820, 370], [180, 470], [820, 540], [180, 660], [820, 740]]];
  assert.ok(analyzeStrokeGeometry(zigzag).maxSharp >= 5);
  assert.deepEqual(validateStrokes(zigzag), { ok: false, reason: SCRIBBLE_REASON });

  const spiral = [sampleSpiral(500, 500, 80, 360, 4.5, 28)];
  const sg = analyzeStrokeGeometry(spiral);
  assert.ok(sg.maxDeg > 1450 && sg.maxSharp === 0);
  assert.deepEqual(validateStrokes(spiral), { ok: false, reason: SCRIBBLE_REASON });

  const combo = [[[180, 200], [780, 220], [200, 340], [780, 400], [260, 520], ...sampleArc(500, 620, 240, 140, -145, 575, 48)]];
  const cg = analyzeStrokeGeometry(combo);
  assert.ok(
    cg.maxSharp >= 3 && cg.maxSharp < 5 && cg.maxDeg > 1150 && cg.maxDeg <= 1450,
    `Expected combo band, got deg=${Math.round(cg.maxDeg)}, sharp=${cg.maxSharp}`
  );
  assert.deepEqual(validateStrokes(combo), { ok: false, reason: SCRIBBLE_REASON });

  // Per-stroke isolation: separate high-turn smooth stroke + 3-sharp-turn stroke must pass
  const separated = [
    sampleSpiral(320, 500, 60, 190, 3.4, 24),
    [[580, 200], [820, 240], [580, 380], [820, 460], [580, 640]],
  ];
  assert.equal(validateStrokes(separated).ok, true, 'Combo gate must evaluate each stroke individually');

  // Multi-stroke cursive zigzag (like 6-stroke cursive 漢 with avgDeg>360 & totalSharp>=6) is rejected outright
  const multiCursive = makeCursiveSquiggle(6);
  assert.deepEqual(validateStrokes(multiCursive), { ok: false, reason: SCRIBBLE_REASON });

  // Multi-stroke drawing (k>=3) with a 4-sharp-turn >820° fused-radical stroke is rejected outright
  const fusedRadical = [
    [[180, 180], [520, 200], [190, 300], [520, 330], [200, 440], [520, 470], ...sampleArc(350, 600, 140, 80, -30, 260, 18)],
    [[640, 200], [640, 800]],
    [[560, 500], [840, 500]],
  ];
  assert.deepEqual(validateStrokes(fusedRadical), { ok: false, reason: SCRIBBLE_REASON });
});

test('dominantGroupKey & applyDrawingToGlyph pick clean 11-stroke drawing over 6-stroke cursive on 1-vs-1 tie regardless of order', () => {
  const squiggle6 = makeMildCursive(6);
  const clean11 = makeCleanStrokes(11);
  const clean6 = makeCleanStrokes(6);
  const squiggle11 = makeMildCursive(11);

  assert.equal(validateStrokes(squiggle6).ok, true);
  assert.ok(analyzeStrokeGeometry(squiggle6).scribbleScore - analyzeStrokeGeometry(clean11).scribbleScore > 200);

  // Squiggle first, then clean 11
  let sA = applyDrawingToGlyph(emptyState(), squiggle6, { region: 'other', nowIso: '2026-12-24T01:00:00Z' }).state;
  sA = applyDrawingToGlyph(sA, clean11, { region: 'tw', nowIso: '2026-12-24T02:00:00Z' }).state;
  assert.equal(dominantGroupKey(sA.groups), '11');
  assert.equal(sA.strokeCount, 11);

  // Clean 11 first, then squiggle 6
  let sB = applyDrawingToGlyph(emptyState(), clean11, { region: 'tw', nowIso: '2026-12-24T01:00:00Z' }).state;
  sB = applyDrawingToGlyph(sB, squiggle6, { region: 'other', nowIso: '2026-12-24T02:00:00Z' }).state;
  assert.equal(dominantGroupKey(sB.groups), '11');
  assert.equal(sB.strokeCount, 11);

  // Clean-vs-clean tie prefers MORE strokes (11 over 6) in both orders
  for (const pair of [[clean6, clean11], [clean11, clean6]]) {
    let st = emptyState();
    for (const d of pair) st = applyDrawingToGlyph(st, d, { region: 'cn' }).state;
    assert.equal(st.dominantGroupKey, '11');
    assert.equal(st.strokeCount, 11);
  }

  // Clean fewer-stroke still beats sloppy higher-stroke squiggle (lower scribbleScore wins)
  let sC = applyDrawingToGlyph(emptyState(), squiggle11, { region: 'other' }).state;
  sC = applyDrawingToGlyph(sC, clean6, { region: 'tw' }).state;
  assert.equal(sC.dominantGroupKey, '6');
  assert.equal(sC.strokeCount, 6);
});

test('recomputeGlyphFromDrawings picks clean higher-stroke drawing over sloppy fewer-stroke scribble on 1-vs-1 and 1-vs-1-vs-1 ties', () => {
  const squiggle6 = makeMildCursive(6);
  const squiggle8 = makeMildCursive(8);
  const clean9 = makeCleanStrokes(9);
  const clean11 = makeCleanStrokes(11);
  const clean14 = makeCleanStrokes(14);
  const meta = { id: 'U+9C57', char: '鱗' };

  for (const seq of [[squiggle6, clean11], [clean11, squiggle6]]) {
    const out = recomputeGlyphFromDrawings(meta, seq.map((strokes, i) => ({
      strokes, region: i ? 'tw' : 'other', createdAt: `2026-12-24T0${i + 1}:00:00Z`,
    })));
    assert.equal(out.strokeCount, 11);
    assert.equal(out.dominantGroupKey, '11');
  }

  // 1-vs-1-vs-1: two sloppy squiggles + one clean 14-stroke drawing
  const r3 = recomputeGlyphFromDrawings(meta, [
    { strokes: squiggle6, region: 'other', createdAt: '2026-12-24T01:00:00Z' },
    { strokes: squiggle8, region: 'other', createdAt: '2026-12-24T02:00:00Z' },
    { strokes: clean14, region: 'jp', createdAt: '2026-12-24T03:00:00Z' },
  ]);
  assert.equal(r3.strokeCount, 14);

  // 1-vs-1-vs-1 clean tie: prefers highest stroke count (14 over 9 and 11)
  const r4 = recomputeGlyphFromDrawings(meta, [
    { strokes: clean9, region: 'cn', createdAt: '2026-12-24T01:00:00Z' },
    { strokes: clean14, region: 'tw', createdAt: '2026-12-24T02:00:00Z' },
    { strokes: clean11, region: 'jp', createdAt: '2026-12-24T03:00:00Z' },
  ]);
  assert.equal(r4.strokeCount, 14);

  // Blatant scribble rejected outright before bucketing
  const blatant = [sampleSpiral(500, 500, 70, 360, 4.5, 28)];
  const r5 = recomputeGlyphFromDrawings(meta, [
    { strokes: blatant, region: 'other', createdAt: '2026-12-24T01:00:00Z' },
    { strokes: clean11, region: 'tw', createdAt: '2026-12-24T02:00:00Z' },
  ]);
  assert.equal(r5.strokeCount, 11);
  assert.equal(r5.recomputeStats.validCount, 1);

  // Same-owner duplicate retries cannot fabricate a fake 2-hand cluster over clean higher-stroke drawings
  const dupMild = makeMildCursive(6);
  const r6 = recomputeGlyphFromDrawings(meta, [
    { ownerId: 'anon_dup', sessionId: 's1', strokes: dupMild, region: 'cn', createdAt: '2026-12-24T01:00:00Z' },
    { ownerId: 'anon_dup', sessionId: 's1', strokes: dupMild, region: 'cn', createdAt: '2026-12-24T01:00:02Z' },
    { ownerId: 'anon_u2', sessionId: 's2', strokes: clean14, region: 'cn', createdAt: '2026-12-24T02:00:00Z' },
  ]);
  assert.equal(r6.strokeCount, 14);
  assert.equal(r6.recomputeStats.duplicatesRemoved, 1);
  assert.equal(r6.recomputeStats.validCount, 2);

  // Split clean higher-stroke drawings (e.g. 13 + 14) beat a small high-scribble cluster even without dedup
  const highCursive6 = [
    [[200, 180], [500, 195], [220, 300], [510, 320], [230, 440], [510, 460]],
    [[560, 180], [820, 195], [580, 300], [820, 320], [590, 440], [820, 460]],
    [[220, 620], [780, 620]],
    [[220, 720], [780, 720]],
    [[400, 560], [400, 820]],
    [[620, 560], [620, 820]],
  ];
  assert.equal(validateStrokes(highCursive6).ok, true);
  assert.ok(analyzeStrokeGeometry(highCursive6).scribbleScore > 650);
  const r7 = recomputeGlyphFromDrawings(meta, [
    { ownerId: 'anon_c1', strokes: highCursive6, region: 'cn', createdAt: '2026-12-24T01:00:00Z' },
    { ownerId: 'anon_c2', strokes: highCursive6.map((s) => s.map(([x, y]) => [x + 4, y - 3])), region: 'cn', createdAt: '2026-12-24T01:01:00Z' },
    { ownerId: 'anon_g1', strokes: makeCleanStrokes(13), region: 'cn', createdAt: '2026-12-24T02:00:00Z' },
    { ownerId: 'anon_g2', strokes: makeCleanStrokes(14), region: 'cn', createdAt: '2026-12-24T02:01:00Z' },
  ]);
  assert.ok(r7.strokeCount >= 13, `Expected clean 13/14-stroke drawing to beat 2-hand cursive 6-stroke, got ${r7.strokeCount}`);
});
