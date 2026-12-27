import fs from 'node:fs';
import path from 'node:path';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { resolveGlyphParam } from '$lib/server/catalogQuery';
import { getRegionalReadings } from '$lib/server/regionalReadings';
import { charToModalGlyphId, isInspectableChar, pickOwnRegionReading } from '$lib/state/appState.svelte';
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

  it('modal header is non-navigating identity + exclusive "View page" button; related chars swap in place', () => {
    const modalSrc = read('src/lib/components/DrawStudioModal.svelte');
    expect(modalSrc).toContain('id="modal-view-page-btn"');
    expect(modalSrc).toContain('href={viewPageHref}');
    expect(modalSrc).toContain("'View page'");
    expect(modalSrc).toContain('metaRes?.byId?.[id]');
    expect(modalSrc).toContain('z-index:80');
    expect(modalSrc).not.toMatch(/<a href=\{`\/char\//);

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

describe('Dedicated /play game page, clickable chars & in-game pronunciation', () => {
  it('shows the pronounce button only when the character is used in the player\u2019s country', () => {
    // Simplified-only 爱 → China only
    expect(ownFor('爱', 'cn')?.flags).toBe('🇨🇳');
    for (const r of ['jp', 'kr', 'tw', 'hk'] as const) expect(ownFor('爱', r)).toBeNull();
    // Traditional 愛 → narrowed to the player's own flag so speech picks the right regional voice
    expect(ownFor('愛', 'tw')?.flags).toBe('🇹🇼');
    expect(ownFor('愛', 'jp')?.flags).toBe('🇯🇵');
    // Kana → Japan only, Hangul → Korea only, Bopomofo → Taiwan only
    expect(ownFor('あ', 'jp')?.flags).toBe('🇯🇵');
    for (const r of ['cn', 'kr', 'tw', 'hk'] as const) expect(ownFor('あ', r)).toBeNull();
    expect(ownFor('ㄅ', 'tw')?.flags).toBe('🇹🇼');
    expect(ownFor('ㄅ', 'cn')).toBeNull();
    // Global / unknown origin never shows the button
    expect(ownFor('愛', 'other')).toBeNull();
    expect(pickOwnRegionReading({ char: '愛' } as GlyphMeta, [], 'tw')).toBeNull();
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

  it('wires /play page, hero links, clickable game/result chars and keeps approved pad rules', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/routes/play/+page.server.ts'))).toBe(true);
    const playSrc = read('src/routes/play/+page.svelte');
    expect(playSrc).toContain('mode="page"');
    expect(playSrc).toContain('<BackButton fallbackHref="/" />');
    expect(playSrc).toContain('#replay=');

    const heroSrc = read('src/lib/components/SpecimenHero.svelte');
    expect(heroSrc).toMatch(/href=\{playHref\}[\s\S]*id="start-drawing-cta"/);
    expect(heroSrc).toMatch(/href=\{historicalPlayHref\}[\s\S]*id="draw-historical-cta"/);
    expect(heroSrc).toContain('href="/my-font"');
    expect(heroSrc.match(/class="cta-pill/g)?.length).toBe(1);

    const sessionSrc = read('src/lib/components/DrawingSessionModal.svelte');
    expect(sessionSrc).toContain("mode?: 'page' | 'modal'");
    expect(sessionSrc).toContain('regionalReadings={readingsById[currentStep.glyph.id] ?? []}');
    expect(sessionSrc).toContain("mode === 'modal' && !appState.charModal");

    const padSrc = read('src/lib/components/SessionDrawPad.svelte');
    expect(padSrc).toContain('id="game-pronounce-btn"');
    expect(padSrc).toContain('id="game-inspect-char-btn"');
    expect(padSrc).toContain('appState.openCharModal(glyph.char, glyph.id, { meta: glyph })');
    expect(padSrc).toContain('speakRegionalReading(item, glyph.char, lang');
    expect(padSrc).toContain('{#if ownReading}');
    expect(padSrc).toContain('id="session-guide-btn"');
    expect(padSrc).not.toMatch(/skip/i);

    expect(read('src/lib/components/PhraseDrawPad.svelte')).toContain('appState.openCharModal(ch)');
    const resSrc = read('src/lib/components/SessionResultsView.svelte');
    expect(resSrc).toContain('appState.openCharModal(ch, item.glyphId, { meta: item.meta ?? null })');
    expect(resSrc).toContain('appState.openCharModal(ch)');
    expect(resSrc).toContain('href="/my-font"');
    expect(resSrc).not.toContain('class="phrase-flags"');

    for (const rel of [
      'src/routes/play/+page.svelte',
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
