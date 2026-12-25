import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_BY_CHAR } from '../shared/catalog.js';
import { formatSessionCardFooter, renderSessionCardBlob } from '../src/utils/shareSession.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMultiPointStrokes(count) {
  return Array.from({ length: count }, (_, i) => {
    const y = 120 + (i % 10) * 75;
    const x0 = 140 + Math.floor(i / 10) * 180;
    return [
      [x0, y],
      [x0 + 320, y + 20],
      [x0 + 520, y],
    ];
  });
}

test('formatSessionCardFooter omits single/ambiguous pronunciations across all languages', () => {
  assert.equal(formatSessionCardFooter('線', 13, 'en'), '線  13 strokes');
  assert.equal(formatSessionCardFooter('뗽', 10, 'en'), '뗽  10 strokes');
  assert.equal(formatSessionCardFooter('熈', 20, 'en'), '熈  20 strokes');
  assert.equal(formatSessionCardFooter('線', 13, 'zh-TW'), '線  13 筆');
  assert.equal(formatSessionCardFooter('線', 13, 'ja'), '線  13画');
  assert.equal(formatSessionCardFooter('線', 13, 'ko'), '線  13획');
});

test('renderSessionCardBlob preserves sumi-to-cinnabar strokes with ZERO number dots and ZERO pronunciations', async () => {
  const fillTextCalls = [];
  const arcCalls = [];
  const strokeColors = [];

  const mockCtx = {
    _strokeStyle: '',
    get strokeStyle() {
      return this._strokeStyle;
    },
    set strokeStyle(v) {
      this._strokeStyle = v;
    },
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    save() {},
    restore() {},
    setLineDash() {},
    fillRect() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    arcTo() {},
    arc(...args) {
      arcCalls.push(args);
    },
    fill() {},
    stroke() {
      strokeColors.push(this._strokeStyle);
    },
    measureText(text) {
      return { width: String(text).length * 14 };
    },
    fillText(text) {
      fillTextCalls.push(String(text));
    },
  };

  const prevDocument = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        width: 0,
        height: 0,
        getContext(kind) {
          assert.equal(kind, '2d');
          return mockCtx;
        },
        toBlob(cb, mime) {
          cb({ type: mime, size: 1024 });
        },
      };
    },
  };

  try {
    const xianMeta = CATALOG_BY_CHAR['線'];
    const ttyetMeta = CATALOG_BY_CHAR['뗽'];
    const xiMeta = CATALOG_BY_CHAR['熈'] || CATALOG_BY_CHAR['龍'];
    assert.ok(xianMeta && xianMeta.reading, '線 fixture should have a catalog reading to verify omission');
    assert.ok(ttyetMeta && ttyetMeta.reading, '뗽 fixture should have a catalog reading to verify omission');

    const blob = await renderSessionCardBlob({
      originId: 'tw',
      nickname: '',
      lang: 'en',
      items: [
        { glyphId: xianMeta.id, meta: xianMeta, strokes: makeMultiPointStrokes(13) },
        { glyphId: ttyetMeta.id, meta: ttyetMeta, strokes: makeMultiPointStrokes(10) },
        { glyphId: xiMeta.id, meta: xiMeta, strokes: makeMultiPointStrokes(16) },
      ],
    });
    assert.equal(blob?.type, 'image/png');

    // ZERO stroke-start number dot circles on multi-point strokes
    assert.equal(arcCalls.length, 0, `Expected 0 circle arcs on multi-point strokes, got ${arcCalls.length}`);

    // ZERO standalone stroke number labels ("1".."20")
    const strayStrokeNumbers = fillTextCalls.filter((txt) => /^\d+$/.test(txt.trim()));
    assert.deepEqual(strayStrokeNumbers, [], `Unexpected stroke number dots drawn: ${strayStrokeNumbers.join(', ')}`);

    // ZERO pronunciations ("xiàn", "ttyet", etc.)
    const xianReading = xianMeta.reading.split('/')[0].trim();
    const ttyetReading = ttyetMeta.reading.split('/')[0].trim();
    assert.ok(
      !fillTextCalls.some((txt) => txt.includes(xianReading)),
      `Share card must not render reading "${xianReading}"`
    );
    assert.ok(
      !fillTextCalls.some((txt) => txt.includes(ttyetReading)),
      `Share card must not render reading "${ttyetReading}"`
    );

    // Footers render character + stroke count cleanly
    assert.ok(fillTextCalls.includes('線  13 strokes'));
    assert.ok(fillTextCalls.includes('뗽  10 strokes'));
    assert.ok(fillTextCalls.includes(`${xiMeta.char}  16 strokes`));

    // Clean sumi-ink -> cinnabar stroke-order color progression is preserved
    assert.ok(strokeColors.includes('rgb(22, 22, 20)'), 'First stroke should be sumi ink');
    assert.ok(strokeColors.includes('rgb(184, 55, 44)'), 'Last stroke should be cinnabar');
  } finally {
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test('stroke number dots and pronunciations are strictly scoped to DrawStudioModal across src/', () => {
  const srcFiles = [
    'src/App.jsx',
    'src/components/DrawingSessionModal.jsx',
    'src/components/QuickDrawGlyphModal.jsx',
    'src/components/RunCard.jsx',
    'src/components/MatrixGrid.jsx',
    'src/components/LetterView.jsx',
    'src/components/SpecimenHero.jsx',
    'src/components/HistoryViews.jsx',
    'src/utils/shareSession.js',
  ];

  for (const rel of srcFiles) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(!/\bshowNumbers\b/.test(src), `${rel} must not pass showNumbers`);
    assert.ok(!/\bshortRomanization\b/.test(src), `${rel} must not use shortRomanization`);
    if (rel !== 'src/App.jsx') {
      assert.ok(!/\.reading\b/.test(src), `${rel} must not render single glyph .reading`);
    }
  }

  // DrawStudioModal MUST keep both stroke number dots and per-region pronunciations
  const modalSrc = fs.readFileSync(path.join(ROOT, 'src/components/DrawStudioModal.jsx'), 'utf8');
  assert.ok(/\bshowNumbers\b/.test(modalSrc), 'DrawStudioModal must keep showNumbers');
  assert.ok(/getRegionalReadings/.test(modalSrc), 'DrawStudioModal must keep per-region getRegionalReadings');
  assert.ok(/regional-readings-bar/.test(modalSrc), 'DrawStudioModal must keep regional-readings-bar');
});
