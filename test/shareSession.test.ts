import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG_BY_CHAR } from '$lib/server/catalog';
import { getDictionary } from '$lib/server/i18n';
import { renderSessionCardBlob } from '$lib/utils/sessionCardPng';
import type { Stroke } from '$lib/types';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeMultiPointStrokes(count: number): Stroke[] {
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

describe('shareSession PNG export & stroke-number/reading scoping', () => {
  it('renders sumi-to-cinnabar strokes with ZERO number dots and ZERO pronunciations', async () => {
    const fillTextCalls: string[] = [];
    const arcCalls: unknown[][] = [];
    const strokeColors: string[] = [];

    const mockCtx = {
      _strokeStyle: '',
      get strokeStyle() { return this._strokeStyle; },
      set strokeStyle(v: string) { this._strokeStyle = v; },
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
      arc(...args: unknown[]) { arcCalls.push(args); },
      fill() {},
      stroke() { strokeColors.push(this._strokeStyle); },
      measureText(text: string) { return { width: String(text).length * 14 }; },
      fillText(text: string) { fillTextCalls.push(String(text)); },
    };

    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      createElement(tag: string) {
        expect(tag).toBe('canvas');
        return {
          width: 0,
          height: 0,
          getContext(kind: string) {
            expect(kind).toBe('2d');
            return mockCtx;
          },
          toBlob(cb: (blob: { type: string; size: number }) => void, mime: string) {
            cb({ type: mime, size: 1024 });
          },
        };
      },
    };

    try {
      const xianMeta = CATALOG_BY_CHAR['線']!;
      const ttyetMeta = CATALOG_BY_CHAR['뗽']!;
      const xiMeta = (CATALOG_BY_CHAR['熈'] || CATALOG_BY_CHAR['龍'])!;
      expect(xianMeta?.reading).toBeTruthy();
      expect(ttyetMeta?.reading).toBeTruthy();

      const blob = await renderSessionCardBlob({
        originId: 'tw',
        nickname: '',
        dict: getDictionary('en'),
        items: [
          { glyphId: xianMeta.id, meta: xianMeta, strokes: makeMultiPointStrokes(13) },
          { glyphId: ttyetMeta.id, meta: ttyetMeta, strokes: makeMultiPointStrokes(10) },
          { glyphId: xiMeta.id, meta: xiMeta, strokes: makeMultiPointStrokes(16) },
        ],
      });
      expect(blob?.type).toBe('image/png');
      expect(arcCalls.length).toBe(0);
      expect(fillTextCalls.filter((txt) => /^\d+$/.test(txt.trim()))).toEqual([]);

      const xianReading = xianMeta.reading!.split('/')[0].trim();
      const ttyetReading = ttyetMeta.reading!.split('/')[0].trim();
      expect(fillTextCalls.some((txt) => txt.includes(xianReading))).toBe(false);
      expect(fillTextCalls.some((txt) => txt.includes(ttyetReading))).toBe(false);

      expect(fillTextCalls).toContain('線  13 strokes');
      expect(fillTextCalls).toContain('뗽  10 strokes');
      expect(fillTextCalls).toContain(`${xiMeta.char}  16 strokes`);
      expect(strokeColors).toContain('rgb(22, 22, 20)');
      expect(strokeColors).toContain('rgb(184, 55, 44)');
    } finally {
      if (prevDocument === undefined) delete (globalThis as { document?: unknown }).document;
      else (globalThis as { document?: unknown }).document = prevDocument;
    }
  });

  it('scopes stroke number dots and per-region readings strictly to CharDetailPanel / DrawStudioModal', () => {
    const restrictedFiles = [
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
      'src/lib/components/RunCard.svelte',
      'src/lib/components/MatrixGrid.svelte',
      'src/lib/components/LetterView.svelte',
      'src/lib/components/LetterPaper.svelte',
      'src/lib/components/SpecimenHero.svelte',
      'src/lib/utils/sessionCardPng.ts',
    ];
    for (const rel of restrictedFiles) {
      const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(src).not.toMatch(/\bshowNumbers\b/);
      expect(src).not.toMatch(/\bshortRomanization\b/);
      expect(src).not.toMatch(/\.reading\b/);
    }
    const detailSrc = fs.readFileSync(path.join(ROOT, 'src/lib/components/CharDetailPanel.svelte'), 'utf8');
    expect(detailSrc).toMatch(/\bshowNumbers\b/);
    expect(detailSrc).toContain('regional-readings-bar');
  });
});
