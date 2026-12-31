import fs from 'node:fs';
import path from 'node:path';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { charToModalGlyphId, isInspectableChar, pickGameRegionReading, pickOwnRegionReading } from '$lib/state/appState.svelte';
import { formatCount } from '$lib/utils/formatNumber';
import { EMPTY_BOOTSTRAP } from '$lib/server/upstream';
import type { GlyphMeta, RegionalReading, RegionId } from '$lib/types';
import { GET as roundGet } from '../src/routes/api/round/+server';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function ownFor(char: string, origin: RegionId): RegionalReading | null {
  const meta = resolveGlyphParam(char);
  expect(meta, `catalog lookup ${char}`).toBeTruthy();
  return pickOwnRegionReading(meta, getRegionalReadings(meta), origin);
}

describe('Universal floating character window (zero URL change)', () => {
  it('derives U+XXXX glyph ids and recognises inspectable Sinosphere letters', () => {
    expect(charToModalGlyphId('愛')).toBe('U+611B');
    expect(charToModalGlyphId('あ')).toBe('U+3042');
    expect(charToModalGlyphId('𰻞')).toBe('U+30EDE');
    expect(charToModalGlyphId('')).toBe('');
    for (const ch of ['愛', 'あ', 'カ', '한', 'ㄅ']) expect(isInspectableChar(ch)).toBe(true);
    for (const ch of ['A', '1', '。', '，', '!', ' ']) expect(isInspectableChar(ch)).toBe(false);
  });

  it('opens/closes via appState only — no history, pushState or URL writes', () => {
    const src = read('src/lib/state/appState.svelte.ts');
    expect(src).toContain('export interface ActiveCharModal');
    expect(src).toContain('charModal = $state<ActiveCharModal | null>(null)');
    const body = src.slice(src.indexOf('  openCharModal('), src.indexOf('  initTheme()'));
    expect(body).toContain('closeCharModal(): void');
    expect(body).toContain('setCharModalRegion(region: string | null): void');
    expect(body).not.toMatch(/history|pushState|replaceState|location/);
    expect(src).toContain("navigateTo(script ? `/play?script=${encodeURIComponent(script)}` : '/play')");
    expect(src).not.toContain('sessionOpen');

    const homeSrc = read('src/routes/+page.svelte');
    expect(homeSrc).not.toContain('DrawStudioModal');
    expect(homeSrc).not.toMatch(/pushState\(\s*targetUrl|`\/char\//);
    expect(homeSrc).toContain('appState.openCharModal(meta.char, meta.id, { meta, atlasEntry: atlas[meta.id] ?? null })');

    const layoutSrc = read('src/routes/+layout.svelte');
    expect(layoutSrc).toContain("import('$lib/components/DrawStudioModal.svelte')");
    expect(layoutSrc).toContain('appState.closeCharModal()');
    expect(layoutSrc).toMatch(/afterNavigate\([\s\S]*closeCharModal/);
    expect(layoutSrc).toContain("flags: '', groups: [], scriptType: '', meaning: ''");
  });

  it('modal header is non-navigating identity + exclusive "View page" button; related chars live only on /char/[char]', () => {
    const modalSrc = read('src/lib/components/DrawStudioModal.svelte');
    expect(modalSrc).toContain('id="modal-view-page-btn"');
    expect(modalSrc).toContain('href={viewPageHref}');
    expect(modalSrc).toContain("'View page'");
    expect(modalSrc).toContain('metaRes?.byId?.[id]');
    expect(modalSrc).toContain('z-index:80');
    expect(modalSrc).not.toMatch(/<a href=\{`\/char\//);
    expect(modalSrc).not.toContain('RelatedCharactersGrid');

    const charPageSrc = read('src/routes/char/[char]/+page.svelte');
    expect(charPageSrc).toContain('<RelatedCharactersGrid');

    const relSrc = read('src/lib/components/RelatedCharactersGrid.svelte');
    expect(relSrc).toContain('e.preventDefault();');
    expect(relSrc).toContain('appState.openCharModal(rel.char, rel.id, { meta: rel, atlasEntry: relatedAtlas[rel.id] ?? null })');
    expect(relSrc).not.toContain('if (!onSelect) return;');
  });

  it('uses 4-digit myriad grouping for every displayed count', () => {
    expect(formatCount(914093)).toBe('91,4093');
    expect(formatCount(12345678)).toBe('1234,5678');
    expect(formatCount(999)).toBe('999');
    for (const rel of [
      'src/lib/components/SpecimenHero.svelte',
      'src/lib/components/MatrixGrid.svelte',
      'src/lib/components/RelatedCharactersGrid.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/routes/+layout.svelte',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain("import { formatCount } from '$lib/utils/formatNumber'");
      expect(src, rel).not.toContain('toLocaleString');
    }
  });
});

function gameReadingFor(char: string, origin: RegionId, uiLang?: 'en' | 'zh-TW' | 'zh-CN' | 'ja' | 'ko'): RegionalReading | null {
  const meta = resolveGlyphParam(char);
  expect(meta, `catalog lookup ${char}`).toBeTruthy();
  return pickGameRegionReading(meta, getRegionalReadings(meta), origin, uiLang);
}

describe('Dedicated /play game page, in-game pronunciation & post-game clickable chars', () => {
  it('pronounces in the player\u2019s own language when used in their country, and falls back to native regional reading for cross-region/global prompts [R566]', () => {
    // Own-country reading helper remains exact
    expect(ownFor('爱', 'cn')?.flags).toBe('🇨🇳');
    for (const r of ['jp', 'kr', 'tw', 'hk'] as const) expect(ownFor('爱', r)).toBeNull();
    expect(ownFor('愛', 'tw')?.flags).toBe('🇹🇼');
    expect(ownFor('愛', 'jp')?.flags).toBe('🇯🇵');
    expect(ownFor('あ', 'jp')?.flags).toBe('🇯🇵');
    for (const r of ['cn', 'kr', 'tw', 'hk'] as const) expect(ownFor('あ', r)).toBeNull();
    expect(ownFor('ㄅ', 'tw')?.flags).toBe('🇹🇼');
    expect(ownFor('ㄅ', 'cn')).toBeNull();
    expect(ownFor('愛', 'other')).toBeNull();
    expect(pickOwnRegionReading({ char: '愛' } as GlyphMeta, [], 'tw')).toBeNull();

    // In-game reading prefers player's own country when used there
    expect(gameReadingFor('愛', 'tw')?.flags).toBe('🇹🇼');
    expect(gameReadingFor('愛', 'jp')?.flags).toBe('🇯🇵');
    expect(gameReadingFor('爱', 'cn')?.flags).toBe('🇨🇳');
    // Cross-region & Global prompts still get a native regional voice during the game
    expect(gameReadingFor('爱', 'jp')?.flags).toBe('🇨🇳');
    expect(gameReadingFor('あ', 'tw')?.flags).toBe('🇯🇵');
    expect(gameReadingFor('ㄅ', 'cn')?.flags).toBe('🇹🇼');
    expect(gameReadingFor('愛', 'other', 'zh-TW')?.flags).toBe('🇹🇼');
    // Rare BMP own-country char without a local Unihan reading still speaks in player's language
    expect(pickGameRegionReading({ char: '汢', groups: ['jp'], flags: '🇯🇵' } as GlyphMeta, [], 'jp')?.flags).toBe('🇯🇵');
    // Punctuation & dead historical scripts without readings return null (no silent button)
    expect(pickGameRegionReading({ char: '。', groups: ['cn', 'jp'], flags: '🇨🇳🇯🇵' } as GlyphMeta, [], 'jp')).toBeNull();
    expect(
      pickGameRegionReading(
        { char: String.fromCodePoint(0x3d000), scriptType: 'seal', tier: 4, flags: '🏛️' } as GlyphMeta,
        [],
        'tw'
      )
    ).toBeNull();
  });

  it('/api/round returns readingsById for every glyph in the round', async () => {
    const res = await roundGet({
      url: new URL('https://sinosphere-sans.com/api/round?origin=tw'),
      locals: {
        lang: 'en', upstreamOrigin: 'https://sinosphere-sans.com', canonicalOrigin: 'https://sinosphere-sans.com',
        isProductionHost: true, db: null, bucket: null, ctx: null, bootstrapPromise: Promise.resolve(EMPTY_BOOTSTRAP),
      },
    } as never);
    const body = (await res.json()) as { glyphs: GlyphMeta[]; readingsById: Record<string, RegionalReading[]> };
    expect(body.glyphs.length).toBeGreaterThan(0);
    expect(typeof body.readingsById).toBe('object');
    const withReadings = body.glyphs.filter((g) => body.readingsById[g.id]?.length);
    expect(withReadings.length).toBeGreaterThan(0);
  });

  it('wires /play open studio page, hero links, clickable game/result chars, zero modal box chrome [R554, R556], and keeps approved pad rules', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/routes/play/+page.server.ts'))).toBe(true);
    const playSrc = read('src/routes/play/+page.svelte');
    expect(playSrc).toContain('<BackButton fallbackHref="/" />');
    expect(playSrc).toContain('#replay=');

    const replayPageSrc = read('src/routes/r/[id]/+page.svelte');
    expect(replayPageSrc).toContain('<BackButton fallbackHref="/" />');

    const heroSrc = read('src/lib/components/SpecimenHero.svelte');
    expect(heroSrc).toMatch(/href=\{playHref\}[\s\S]*id="start-drawing-cta"/);
    expect(heroSrc).toMatch(/href=\{historicalPlayHref\}[\s\S]*id="draw-historical-cta"/);
    expect(heroSrc).toContain('href="/letter"');
    expect(heroSrc.match(/class="cta-pill/g)?.length).toBe(1);

    const sessionSrc = read('src/lib/components/DrawingSessionModal.svelte');
    expect(sessionSrc).toContain('class="play-studio"');
    expect(sessionSrc).toContain('play-progress-rail');
    expect(sessionSrc).toContain('regionalReadings={readingsById[currentStep.glyph.id] ?? []}');
    expect(sessionSrc).not.toContain("mode?: 'page' | 'modal'");

    // Shift-left regression guard [R554, R556]: /play & /r/[id] open studio NEVER wraps phases in modal box chrome or X close buttons
    for (const rel of [
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/routes/play/+page.svelte',
      'src/routes/r/[id]/+page.svelte',
    ]) {
      const src = read(rel);
      expect(src, `${rel} must not use modal-sheet`).not.toContain('modal-sheet');
      expect(src, `${rel} must not use modal-backdrop`).not.toContain('modal-backdrop');
      expect(src, `${rel} must not use modal-header`).not.toContain('modal-header');
      expect(src, `${rel} must not use modal-body`).not.toContain('modal-body');
      expect(src, `${rel} must not render a modal X close button`).not.toContain("aria-label={t(dict, 'close')}");
      expect(src, `${rel} must not render an X close icon`).not.toContain('name="x"');
    }
    expect(read('src/lib/styles/phrases.css')).not.toContain('modal-sheet-phrase');

    // Genuine floating modals remain intact
    for (const floatingRel of [
      'src/lib/components/DrawStudioModal.svelte',
      'src/lib/components/QuickDrawGlyphModal.svelte',
    ]) {
      const floatingSrc = read(floatingRel);
      expect(floatingSrc, floatingRel).toContain('modal-backdrop');
      expect(floatingSrc, floatingRel).toContain('modal-sheet');
    }

    const indexCss = read('src/lib/styles/playStudio.css');
    // Tight left-prompt / right-canvas copybook layout + unified bottom control bar [R558, R559]
    const playStudioMatches = indexCss.match(/grid-template-areas:\s*"prompt canvas"\s*"controls controls";/g) ?? [];
    expect(playStudioMatches.length).toBeGreaterThanOrEqual(2);
    expect(indexCss).not.toMatch(/"canvas prompt"/);
    expect(indexCss).not.toContain('max-width: 500px;');
    // Shared /play unified bar, generous mobile button separation, and in-game pronounce button [R559, R566, R567]
    for (const cls of ['.play-unified-bar', '.play-draw-tools', '.play-draw-nav', '.play-tool-btn', '.play-nav-back-btn', '.play-nav-next-btn', '.game-pronounce-btn']) {
      expect(indexCss, cls).toContain(cls);
    }
    expect(indexCss).toMatch(/\.play-unified-bar\s*\{[^}]*gap:\s*24px;/);

    const padSrc = read('src/lib/components/SessionDrawPad.svelte');
    expect(padSrc).toContain('class="play-draw-tools"');
    expect(padSrc).toContain('class="play-draw-nav"');
    expect(padSrc).toContain('btn-ghost play-tool-btn');
    expect(padSrc).toContain('btn-ghost play-nav-back-btn');
    expect(padSrc).toContain('btn-start-drawing play-nav-next-btn');
    expect(padSrc).toContain('id="game-pronounce-btn"');
    expect(padSrc).toContain('id="game-prompt-char"');
    expect(padSrc).toContain('speakRegionalReading(item, glyph.char, lang');
    expect(padSrc).toContain('{#if gameReading}');
    // In-game characters are NOT clickable until after the game [R566]
    expect(padSrc).not.toContain('openCharModal');
    expect(padSrc).not.toContain('game-inspect-char-btn');
    expect(padSrc).toContain('id="session-guide-btn"');
    expect(padSrc).not.toMatch(/skip/i);

    const phrasePadSrc = read('src/lib/components/PhraseDrawPad.svelte');
    expect(phrasePadSrc).toContain('id="phrase-pronounce-btn"');
    expect(phrasePadSrc).toContain('speakRegionalText(targetRegion, phrase');
    expect(phrasePadSrc).not.toContain('openCharModal');
    expect(phrasePadSrc).not.toContain('phrase-prompt-char-btn');

    // Post-game results & replay views KEEP characters clickable [R566]
    const resSrc = read('src/lib/components/SessionResultsView.svelte');
    expect(resSrc).toContain('appState.openCharModal(ch, item.glyphId, { meta: item.meta ?? null })');
    expect(resSrc).toContain('appState.openCharModal(ch)');
    expect(resSrc).not.toContain('href="/my-font"');
    expect(resSrc).not.toContain('class="phrase-flags"');

    for (const rel of [
      'src/routes/play/+page.svelte',
      'src/routes/r/[id]/+page.svelte',
      'src/routes/+layout.svelte',
      'src/routes/+page.svelte',
      'src/lib/components/DrawStudioModal.svelte',
      'src/lib/components/DrawingSessionModal.svelte',
      'src/lib/components/SessionDrawPad.svelte',
      'src/lib/components/PhraseDrawPad.svelte',
      'src/lib/components/SessionResultsView.svelte',
      'src/lib/components/RelatedCharactersGrid.svelte',
      'src/lib/components/SpecimenHero.svelte',
      'src/lib/components/MatrixGrid.svelte',
    ]) {
      for (const generate of ['server', 'client'] as const) {
        const out = compile(read(rel), { filename: path.basename(rel), generate });
        expect(out.warnings, `${rel} (${generate})`).toEqual([]);
      }
    }
  });
});
