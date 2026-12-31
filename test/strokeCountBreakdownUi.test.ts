import fs from 'node:fs';
import path from 'node:path';
import type { Component } from 'svelte';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import { describe, expect, it } from 'vitest';
import { readCssWithImports } from './helpers/readCss';
import { ORDER_PALETTE, REGION_FLAG_MAP } from '$lib/constants';
import { OVERFLOW_ORDER_KEY } from '$lib/domain/averagingTypes';
import { t } from '$lib/i18n';
import { formatCount } from '$lib/utils/formatNumber';
import { getDictionary, STRINGS } from '$lib/server/i18n';
import type { LangCode, Stroke, StrokeCountStyleSummary } from '$lib/types';

const ROOT = path.resolve(import.meta.dirname, '..');
const VARIANTS_PATH = path.join(ROOT, 'src/lib/components/StrokeOrderVariants.svelte');
const DETAIL_PATH = path.join(ROOT, 'src/lib/components/CharDetailPanel.svelte');
const READINGS_PATH = path.join(ROOT, 'src/lib/components/CharDetailReadingsBar.svelte');
const ORDER_UTIL_PATH = path.join(ROOT, 'src/lib/utils/charDetailOrder.ts');
const INDEX_CSS_PATH = path.join(ROOT, 'src/lib/styles/index.css');

type SsrComponent = Component<Record<string, unknown>>;

async function loadStrokeOrderVariantsSsr(): Promise<SsrComponent> {
  const internalServerModule = 'svelte/internal/server';
  const svelteServerInternal = await import(internalServerModule);
  const source = fs.readFileSync(VARIANTS_PATH, 'utf8');
  const compiled = compile(source, { filename: 'StrokeOrderVariants.svelte', generate: 'server' });
  expect(compiled.warnings).toEqual([]);
  const body = compiled.js.code
    .replace(/^import \* as \$ from ['"]svelte\/internal\/server['"];?$/m, '')
    .replace(/^import \{[^}]*\} from ['"]\$lib\/constants['"];?$/m, '')
    .replace(/^import \{[^}]*\} from ['"]\$lib\/domain\/averagingTypes['"];?$/m, '')
    .replace(/^import \{[^}]*\} from ['"]\$lib\/i18n['"];?$/m, '')
    .replace(/^import \{[^}]*\} from ['"]\$lib\/utils\/formatNumber['"];?$/m, '')
    .replace(/export default function StrokeOrderVariants\b/, 'return function StrokeOrderVariants');
  return new Function('$', 'ORDER_PALETTE', 'REGION_FLAG_MAP', 'OVERFLOW_ORDER_KEY', 't', 'formatCount', body)(
    svelteServerInternal, ORDER_PALETTE, REGION_FLAG_MAP, OVERFLOW_ORDER_KEY, t, formatCount
  ) as SsrComponent;
}

const makeStrokes = (count: number): Stroke[] =>
  Array.from({ length: count }, (_, i) => {
    const y = 140 + ((i * 700) / Math.max(1, count));
    return [[160, y], [500, y], [840, y]];
  });

const makeStyle = (strokeCount: number, count: number, withMean = true): StrokeCountStyleSummary => ({
  strokeCount,
  count,
  ...(withMean ? { meanStrokes: makeStrokes(strokeCount), consensusOrder: Array.from({ length: strokeCount }, (_, i) => i) } : {}),
});

const stripHtml = (html: string): string => html.replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ');

describe('Stroke-count breakdown pills & CharDetailPanel UI (#2795)', () => {
  const variantsPromise = loadStrokeOrderVariantsSsr();
  const renderVariants = async (overrides: Record<string, unknown> = {}) => {
    const StrokeOrderVariants = await variantsPromise;
    const lang = (overrides.lang as LangCode) ?? 'en';
    return stripHtml(
      render(StrokeOrderVariants, {
        props: {
          lang,
          dict: getDictionary(lang),
          char: '빠',
          loading: false,
          strokeCount: 6,
          totalDrawings: 94,
          sortedVariants: [{ key: '0-1-2-3-4-5', count: 23, share: 100, regions: { kr: 23 }, color: '#b8372c' }],
          selectedOrderKey: null,
          timeline: [],
          selectedStrokeCount: null,
          embedded: true,
          onSelectOrder: () => {},
          onSelectStrokeCount: () => {},
          ...overrides,
        },
      }).body
    );
  };

  it('defines all new stroke-count breakdown i18n keys across all 5 languages with zero middle dots ([R316])', () => {
    const keys = [
      'strokeCountPill', 'strokeCountPillOne', 'strokeCountOther', 'strokeCountUnalignedOnly',
      'viewingAltStrokeCount', 'backToMainStrokeCount', 'orderScopeAligned', 'orderScopeAlignedOneStroke',
    ] as const;

    for (const lang of ['en', 'zh-TW', 'zh-CN', 'ja', 'ko'] as const) {
      for (const key of keys) {
        const val = STRINGS[lang][key];
        expect(val, `${lang}.${key}`).toBeTruthy();
        expect(val, `${lang}.${key} must not contain middle dot`).not.toContain('·');
      }
      expect(STRINGS[lang].strokeCountPill).toContain('{n}');
      expect(STRINGS[lang].viewingAltStrokeCount).toContain('{n}');
      expect(STRINGS[lang].viewingAltStrokeCount).toContain('{count}');
      expect(STRINGS[lang].backToMainStrokeCount).toContain('{n}');
      expect(STRINGS[lang].orderScopeAligned).toContain('{matched}');
      expect(STRINGS[lang].orderScopeAligned).toContain('{same}');
    }
  });

  it('compiles CharDetailPanel and StrokeOrderVariants for SSR and client with 0 warnings, valid CSS tokens, and clean tab/priority wiring', () => {
    const indexCss = readCssWithImports(INDEX_CSS_PATH);
    for (const [label, filePath] of [['CharDetailPanel.svelte', DETAIL_PATH], ['CharDetailReadingsBar.svelte', READINGS_PATH], ['StrokeOrderVariants.svelte', VARIANTS_PATH]] as const) {
      const src = fs.readFileSync(filePath, 'utf8');
      expect(src, `${label} must not contain middle dot`).not.toContain('·');
      for (const target of ['server', 'client'] as const) {
        const out = compile(src, { filename: label, generate: target });
        expect(out.warnings, `${label} (${target}) warnings`).toEqual([]);
        if (target === 'client' && out.css?.code) {
          for (const [, token] of out.css.code.matchAll(/var\((--[\w-]+)\)/g)) {
            expect(indexCss, `${label} token ${token}`).toContain(`${token}:`);
          }
        }
      }
    }

    const detailSrc = fs.readFileSync(DETAIL_PATH, 'utf8') + '\n' + fs.readFileSync(ORDER_UTIL_PATH, 'utf8');
    expect(detailSrc).toContain('char-tab-order');
    expect(detailSrc).toContain('char-tab-writings');
    expect(detailSrc).toContain('GlyphWritingsGallery');
    expect(detailSrc).toContain('selectedStrokeCount');
    expect(detailSrc).toContain('activeStyleEntry');
    expect(detailSrc).toContain('activeStyleDetail');
    expect(detailSrc).toContain('styleOrderCache');
    expect(detailSrc).toContain('styleOrderLoading');
    expect(detailSrc).toContain('styleOrderError');
    expect(detailSrc).toContain('AbortController');
    expect(detailSrc).toContain('/stroke-order?strokes=');
    expect(detailSrc).toContain('strokeCountBreakdown={activeRegionEntry ? undefined : glyphDetail?.strokeCountBreakdown}');
    expect(detailSrc).toContain('activeStrokeCount={isViewingAltStyle ? selectedStrokeCount : null}');
    expect(detailSrc).toContain('activeStrokeCountTotal={isViewingAltStyle ? activeStrokeCountTotal : null}');

    // Clicking Order 1..5 inside a non-dominant stroke count MUST preserve selectedStrokeCount
    const onSelectOrderMatch = detailSrc.match(/onSelectOrder=\{\(key\)\s*=>\s*\{([^}]*)\}\}/);
    expect(onSelectOrderMatch).toBeTruthy();
    expect(onSelectOrderMatch![1]).toContain('selectedDrawing = null');
    expect(onSelectOrderMatch![1]).toContain('selectedOrderKey = key');
    expect(onSelectOrderMatch![1]).not.toContain('selectedStrokeCount = null');
  });

  it('omits redundant header/subtitle in embedded mode and caps top strip to 2 clickable pills + clickable Other toggle (#2805, #2806, [R432], [R433])', async () => {
    // 愛: 9 distinct stroke counts, 2,538 total -> ONLY 13 strokes (1,883), 12 strokes (204), Other (451) on 1 clean row
    const aiBreakdown = [
      makeStyle(13, 1883),
      makeStyle(12, 204, false),
      makeStyle(14, 138),
      makeStyle(11, 102),
      makeStyle(15, 67),
      makeStyle(10, 54),
      makeStyle(9, 38),
      makeStyle(16, 29),
      makeStyle(8, 23, false),
    ];
    const aiHtml = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2538,
      sortedVariants: [{ key: '0-1-2', count: 1824, share: 100, regions: { tw: 1824 }, color: '#b8372c' }],
      strokeCountBreakdown: aiBreakdown,
      timeline: [
        { drawingCount: 100, dominantOrder: '0-1-2', dominantShare: 80 },
        { drawingCount: 2538, dominantOrder: '0-1-2', dominantShare: 92 },
      ],
      embedded: true,
    });
    expect(aiHtml).not.toContain('·');
    expect(aiHtml).not.toContain('Stroke Order Over Time');
    expect(aiHtml).not.toContain('of 1,883 13-stroke drawings aligned');
    expect(aiHtml).not.toContain('used 13 strokes');
    expect(aiHtml).toContain('id="stroke-count-breakdown"');
    expect(aiHtml).not.toContain('id="stroke-count-other-tray"');

    const aiStripMatch = aiHtml.match(/<div class="sc-pill-strip[^"]*" id="stroke-count-breakdown"[^>]*>([\s\S]*?)<\/div>/);
    expect(aiStripMatch).toBeTruthy();
    const aiStrip = aiStripMatch![1];
    const aiButtons = aiStrip.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
    const aiStaticChips = aiStrip.match(/<span class="sc-pill sc-pill-static[^"]*">[\s\S]*?<\/span><\/span>/g) || [];
    expect(aiButtons.length).toBe(3);
    expect(aiStaticChips.length).toBe(0);

    expect(aiButtons[0]).toContain('is-active is-dominant');
    expect(aiButtons[0]).toContain('aria-pressed="true"');
    expect(aiButtons[0]).toContain('13 strokes');
    expect(aiButtons[0]).toContain('1883');
    expect(aiButtons[1]).toContain('12 strokes');
    expect(aiButtons[1]).toContain('204');
    expect(aiButtons[2]).toContain('id="stroke-count-other-toggle"');
    expect(aiButtons[2]).toContain('sc-pill-other');
    expect(aiButtons[2]).toContain('aria-expanded="false"');
    expect(aiButtons[2]).toContain('Other');
    expect(aiButtons[2]).toContain('451');
    expect(aiStrip).not.toContain('14 strokes');
    expect(aiStrip).not.toContain('11 strokes');
    expect(aiStrip).not.toContain('8 strokes');

    // 빠: 97 total, 6 strokes (47), 5 strokes (20), rest (30) -> 3 clickable pills: 6 strokes 47, 5 strokes 20, Other 30
    const bbaBreakdown = [makeStyle(6, 47), makeStyle(5, 20), makeStyle(10, 10), makeStyle(8, 9), makeStyle(4, 2, false)];
    const html = await renderVariants({ totalDrawings: 97, strokeCountBreakdown: bbaBreakdown, embedded: true });
    expect(html).not.toContain('·');
    expect(html).not.toContain('Stroke Order Over Time');
    expect(html).not.toContain('of 47 6-stroke drawings aligned');
    expect(html).not.toContain('used 6 strokes');
    expect(html).toContain('id="stroke-count-breakdown"');
    expect(html).not.toContain('id="stroke-count-other-tray"');

    const buttons = html.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
    expect(buttons.length).toBe(3);
    expect(buttons[0]).toContain('is-active is-dominant');
    expect(buttons[0]).toContain('aria-pressed="true"');
    expect(buttons[0]).toContain('6 strokes');
    expect(buttons[0]).toContain('47');
    expect(buttons[1]).toContain('5 strokes');
    expect(buttons[1]).toContain('20');
    expect(buttons[2]).toContain('id="stroke-count-other-toggle"');
    expect(buttons[2]).toContain('sc-pill-other');
    expect(buttons[2]).toContain('Other');
    expect(buttons[2]).toContain('30');
    expect(html).not.toContain('10 strokes');
    expect(html).not.toContain('4 strokes');

    expect(html).not.toContain('Different stroke counts or unaligned');
    expect(html).toContain('Unaligned or skipped within 6-stroke drawings');

    // Dominant stroke count is always kept in the top 2 even if #3 by raw count
    const domProtectedHtml = await renderVariants({
      strokeCount: 7,
      totalDrawings: 100,
      strokeCountBreakdown: [makeStyle(6, 40), makeStyle(5, 30), makeStyle(7, 20), makeStyle(8, 10)],
      embedded: true,
    });
    const domButtons = domProtectedHtml.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
    expect(domButtons.length).toBe(3);
    expect(domButtons[0]).toContain('is-active is-dominant');
    expect(domButtons[0]).toContain('7 strokes');
    expect(domButtons[1]).toContain('6 strokes');
    expect(domButtons[2]).toContain('id="stroke-count-other-toggle"');
    expect(domButtons[2]).toContain('Other');
    expect(domButtons[2]).toContain('40');

    // Exactly 2 stroke counts covering all drawings (otherCount === 0) -> omit Other chip
    const exactTwoHtml = await renderVariants({
      totalDrawings: 56,
      strokeCountBreakdown: [makeStyle(6, 46), makeStyle(5, 10)],
      embedded: true,
    });
    expect((exactTwoHtml.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || []).length).toBe(2);
    expect(exactTwoHtml).not.toContain('sc-pill-other');

    // All 47 of 47 aligned -> no reconciliation row
    const allAligned = await renderVariants({
      totalDrawings: 97,
      strokeCountBreakdown: bbaBreakdown,
      sortedVariants: [{ key: '0-1-2-3-4-5', count: 47, share: 100, regions: { kr: 47 }, color: '#b8372c' }],
      embedded: true,
    });
    expect(allAligned).not.toContain('Stroke Order Over Time');
    expect(allAligned).not.toContain('used 6 strokes');
    expect(allAligned).not.toContain('variant-reconciliation-row');

    // Standalone (embedded={false}) keeps header & truthful scope subtitle intact
    const standaloneHtml = await renderVariants({ totalDrawings: 97, strokeCountBreakdown: bbaBreakdown, embedded: false });
    expect(standaloneHtml).toContain('Stroke Order Over Time');
    expect(standaloneHtml).toContain('23 of 47 6-stroke drawings aligned');
    const standaloneAllAligned = await renderVariants({
      totalDrawings: 97,
      strokeCountBreakdown: bbaBreakdown,
      sortedVariants: [{ key: '0-1-2-3-4-5', count: 47, share: 100, regions: { kr: 47 }, color: '#b8372c' }],
      embedded: false,
    });
    expect(standaloneAllAligned).toContain('47 of 97 drawings used 6 strokes');

    // Empty state (totalDrawings === 0) keeps simple empty-state message in embedded mode without header
    const emptyHtml = await renderVariants({
      char: '愛',
      strokeCount: 0,
      totalDrawings: 0,
      sortedVariants: [],
      strokeCountBreakdown: [],
      embedded: true,
    });
    expect(emptyHtml).not.toContain('Stroke Order Over Time');
    expect(emptyHtml).not.toContain('id="stroke-count-breakdown"');
    expect(emptyHtml).toContain('愛');
  });

  it('renders full Order 1..N breakdown for non-dominant stroke counts (12 strokes) and expands Other tray for 14 strokes (#2806, [R433])', async () => {
    const aiBreakdown = [
      makeStyle(13, 1883),
      makeStyle(12, 204),
      makeStyle(14, 118),
      makeStyle(11, 53),
      makeStyle(10, 23),
      makeStyle(15, 15),
      makeStyle(9, 11),
    ];

    // 12-stroke selection: full Order 1, Order 2, Other orders + 12-stroke unaligned reconciliation, NO alt-style-banner
    const html12 = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2307,
      strokeCountBreakdown: aiBreakdown,
      selectedStrokeCount: 12,
      activeStrokeCount: 12,
      activeStrokeCountTotal: 204,
      inlierCount: 175,
      overflowCount: 15,
      sortedVariants: [
        { key: '0-1-2-3-4-5-6-7-8-9-10-11', count: 110, share: 63, regions: { tw: 70, jp: 40 }, color: '#b8372c' },
        { key: '0-2-1-3-4-5-6-7-8-9-10-11', count: 50, share: 29, regions: { cn: 32, tw: 18 }, color: '#1b6e8c' },
      ],
      timeline: [
        { drawingCount: 10, dominantOrder: '0-1-2-3-4-5-6-7-8-9-10-11', dominantShare: 70 },
        { drawingCount: 175, dominantOrder: '0-1-2-3-4-5-6-7-8-9-10-11', dominantShare: 63 },
      ],
      embedded: true,
    });
    expect(html12).not.toContain('·');
    expect(html12).not.toContain('id="alt-stroke-count-banner"');
    expect(html12).not.toContain('id="stroke-count-other-tray"');
    expect(html12).toContain('Order 1');
    expect(html12).toContain('Order 2');
    expect(html12).toContain('Other orders');
    expect(html12).toContain('Unaligned or skipped within 12-stroke drawings');
    expect(html12).toContain('29');
    expect(html12).toContain('Consensus over time');

    const strip12 = html12.match(/<div class="sc-pill-strip[^"]*" id="stroke-count-breakdown"[^>]*>([\s\S]*?)<\/div>/)![1];
    const buttons12 = strip12.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
    expect(buttons12.length).toBe(3);
    expect(buttons12[0]).toContain('aria-pressed="false"');
    expect(buttons12[1]).toContain('aria-pressed="true"');
    expect(buttons12[1]).toContain('is-active');
    expect(buttons12[2]).toContain('aria-expanded="false"');

    // 14-stroke selection (an Other stroke count): #stroke-count-other-tray opens with remaining counts, 14 strokes active, full Order 1..2 breakdown
    const html14 = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2307,
      strokeCountBreakdown: aiBreakdown,
      selectedStrokeCount: 14,
      activeStrokeCount: 14,
      activeStrokeCountTotal: 118,
      inlierCount: 92,
      sortedVariants: [
        { key: '0-1-2-3-4-5-6-7-8-9-10-11-12-13', count: 64, share: 70, regions: { tw: 44, kr: 20 }, color: '#b8372c' },
        { key: '1-0-2-3-4-5-6-7-8-9-10-11-12-13', count: 28, share: 30, regions: { jp: 28 }, color: '#1b6e8c' },
      ],
      embedded: true,
    });
    expect(html14).not.toContain('·');
    expect(html14).not.toContain('id="alt-stroke-count-banner"');
    expect(html14).toContain('id="stroke-count-other-tray"');
    expect(html14).toContain('Order 1');
    expect(html14).toContain('Order 2');
    expect(html14).toContain('Unaligned or skipped within 14-stroke drawings');
    expect(html14).toContain('26');

    const strip14 = html14.match(/<div class="sc-pill-strip[^"]*" id="stroke-count-breakdown"[^>]*>([\s\S]*?)<\/div>/)![1];
    expect(strip14).toContain('id="stroke-count-other-toggle"');
    expect(strip14).toContain('aria-expanded="true"');
    expect(strip14).toContain('sc-pill-other is-active is-open');

    const tray14Match = html14.match(/<div class="sc-other-tray[^"]*" id="stroke-count-other-tray"[^>]*>([\s\S]*?)<\/div>/);
    expect(tray14Match).toBeTruthy();
    const tray14 = tray14Match![1];
    const trayButtons = tray14.match(/<button type="button"[^>]*class="sc-pill[^"]*"[^>]*>[\s\S]*?<\/button>/g) || [];
    expect(trayButtons.length).toBe(5);
    expect(trayButtons[0]).toContain('14 strokes');
    expect(trayButtons[0]).toContain('118');
    expect(trayButtons[0]).toContain('is-active');
    expect(trayButtons[0]).toContain('aria-pressed="true"');
    expect(trayButtons[1]).toContain('11 strokes');
    expect(trayButtons[1]).toContain('53');
    expect(trayButtons[1]).toContain('aria-pressed="false"');
    expect(trayButtons[2]).toContain('10 strokes');
    expect(trayButtons[2]).toContain('23');
    expect(trayButtons[3]).toContain('15 strokes');
    expect(trayButtons[3]).toContain('15');
    expect(trayButtons[4]).toContain('9 strokes');
    expect(trayButtons[4]).toContain('11');

    // Loading state while fetching non-dominant stroke count
    const loadingHtml = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2307,
      strokeCountBreakdown: aiBreakdown,
      selectedStrokeCount: 12,
      activeStrokeCount: 12,
      activeStrokeCountTotal: 204,
      loading: true,
      sortedVariants: [],
      embedded: true,
    });
    expect(loadingHtml).toContain('Loading…');
    expect(loadingHtml).not.toContain('orders-empty-unaligned');

    // Error state with Retry button
    const errorHtml = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2307,
      strokeCountBreakdown: aiBreakdown,
      selectedStrokeCount: 12,
      activeStrokeCount: 12,
      activeStrokeCountTotal: 204,
      loading: false,
      error: true,
      sortedVariants: [],
      onRetry: () => {},
      embedded: true,
    });
    expect(errorHtml).toContain('Try again');

    // Empty aligned variants fallback shows clean unaligned count for that stroke count
    const emptyStyleHtml = await renderVariants({
      char: '愛',
      strokeCount: 13,
      totalDrawings: 2307,
      strokeCountBreakdown: aiBreakdown,
      selectedStrokeCount: 9,
      activeStrokeCount: 9,
      activeStrokeCountTotal: 11,
      loading: false,
      error: false,
      sortedVariants: [],
      embedded: true,
    });
    expect(emptyStyleHtml).toContain('id="stroke-count-other-tray"');
    expect(emptyStyleHtml).toContain('Unaligned or skipped within 9-stroke drawings');
    expect(emptyStyleHtml).toContain('11');
  });

  it('keeps single-count characters (あ) uncluttered ([R277]), falls back cleanly without breakdown, and localizes across 5 languages', async () => {
    const singleHtml = await renderVariants({
      char: 'あ',
      strokeCount: 3,
      totalDrawings: 42,
      sortedVariants: [{ key: '0-1-2', count: 39, share: 100, regions: { jp: 39 }, color: '#b8372c' }],
      strokeCountBreakdown: [makeStyle(3, 42)],
      embedded: true,
    });
    expect(singleHtml).not.toContain('Stroke Order Over Time');
    expect(singleHtml).not.toContain('of 42 3-stroke drawings aligned');
    expect(singleHtml).not.toContain('id="stroke-count-breakdown"');
    expect(singleHtml).toContain('Unaligned or skipped within 3-stroke drawings');
    expect(singleHtml).not.toContain('Different stroke counts or unaligned');

    const fallbackHtml = await renderVariants({ totalDrawings: 30, strokeCountBreakdown: undefined, embedded: true });
    expect(fallbackHtml).not.toContain('Stroke Order Over Time');
    expect(fallbackHtml).not.toContain('used 6 strokes');
    expect(fallbackHtml).not.toContain('id="stroke-count-breakdown"');
    expect(fallbackHtml).toContain('Different stroke counts or unaligned');

    const fallbackStandaloneHtml = await renderVariants({ totalDrawings: 30, strokeCountBreakdown: undefined, embedded: false });
    expect(fallbackStandaloneHtml).toContain('23 of 30 drawings used 6 strokes');

    const expectedPill: Record<LangCode, string> = { en: '6 strokes', 'zh-TW': '6 畫', 'zh-HK': '6 畫', 'zh-CN': '6 画', ja: '6画', ko: '6획' };
    const expectedOrder: Record<LangCode, string> = { en: 'Order 1', 'zh-TW': '筆順 1', 'zh-HK': '筆順 1', 'zh-CN': '笔顺 1', ja: '書き順 1', ko: '획순 1' };
    for (const lang of ['en', 'zh-TW', 'zh-HK', 'zh-CN', 'ja', 'ko'] as const) {
      const locHtml = await renderVariants({
        lang,
        totalDrawings: 64,
        strokeCountBreakdown: [makeStyle(6, 46), makeStyle(10, 10), makeStyle(8, 8)],
        selectedStrokeCount: 8,
        activeStrokeCount: 8,
        activeStrokeCountTotal: 8,
        sortedVariants: [{ key: '0-1-2-3-4-5-6-7', count: 6, share: 100, regions: { kr: 6 }, color: '#b8372c' }],
      });
      expect(locHtml, `${lang} pill`).toContain(expectedPill[lang]);
      expect(locHtml, `${lang} other tray`).toContain('id="stroke-count-other-tray"');
      expect(locHtml, `${lang} order 1`).toContain(expectedOrder[lang]);
      expect(locHtml, `${lang} no alt banner`).not.toContain('id="alt-stroke-count-banner"');
      expect(locHtml, `${lang} no middle dot`).not.toContain('·');
    }
  });
});
