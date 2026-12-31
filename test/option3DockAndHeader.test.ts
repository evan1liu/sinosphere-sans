import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { getDictionary, LANGUAGES } from '$lib/server/i18n';
import { readIndexCss } from './helpers/readCss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Option 3 Gallery-First Floating Dock & Header Drawings Stats Popover', () => {
  it('wires header drawings trigger + Stats & Regions popover and preserves 4-item drawer', () => {
    const headerSrc = read('src/lib/components/Header.svelte');
    const layoutSrc = read('src/routes/+layout.svelte');

    for (const tok of [
      'id="homepage-stats-trigger"', '{formatCount(totalDrawings)}', "t(dict, 'drawings')",
      'aria-haspopup="dialog"', 'aria-expanded={statsOpen}', 'id="homepage-stats-scrim"',
      'id="homepage-stats-popover"', '{formatCount(totalContributors)}', '{formatCount(uniqueDrawn)}',
      'href="/contributors?tab=recent"', 'class="region-legend-item stats-region-chip"', "e.key === 'Escape'",
    ]) expect(headerSrc, tok).toContain(tok);
    expect(headerSrc).not.toContain('id="homepage-char-progress"');
    expect(headerSrc).not.toContain('TOTAL_CATALOG_COUNT');

    const navMatch = /const NAV_ITEMS = \[([\s\S]*?)\];/.exec(headerSrc);
    expect(Array.from(navMatch![1].matchAll(/href:\s*'([^']+)'/g), (m) => m[1])).toEqual(['/', '/contributors', '/about', '/donations']);
    for (const tok of ['stats={appState.stats}', 'hasActiveModal={Boolean(appState.charModal)}', 'has-floating-dock']) {
      expect(layoutSrc, tok).toContain(tok);
    }
  });

  it('keeps strictly 2 top rows, preserves Option B /browse, and wires floating bottom dock + live popover', () => {
    const heroSrc = read('src/lib/components/SpecimenHero.svelte');
    const pageSrc = read('src/routes/+page.svelte');
    const indexCss = readIndexCss(ROOT);
    const themeCss = read('src/lib/styles/theme.css');

    for (const banned of ['atelier-wrap', 'studio-card', 'homepage-engagement-strip']) expect(heroSrc).not.toContain(banned);
    expect(heroSrc.slice(0, heroSrc.indexOf('<div class="ex-tabs-bar">'))).not.toContain('<section');
    for (const tok of [
      'class="ex-slot-divider"', 'id="ex-browse-trigger"', 'href="/browse"',
      'id="homepage-floating-dock"', 'id="start-drawing-cta"', 'id="hero-letter-cta"', 'href="/letter"',
      'id="homepage-online-now"', 'id="live-atelier-strip"', 'id="dock-live-scrim"',
      'dockHidden = false', "e.key === 'Escape'",
    ]) expect(heroSrc, tok).toContain(tok);
    expect(pageSrc).toContain('dockHidden={Boolean(appState.charModal)}');

    for (const tok of ['--dock-bg:', '--popover-bg:', '.site-footer.has-floating-dock', 'calc(92px + env(safe-area-inset-bottom))']) {
      expect(indexCss, tok).toContain(tok);
    }
    expect(themeCss).toContain('--dock-bg:');
    expect(themeCss).toContain('--popover-bg:');
    expect(indexCss).not.toContain('.atelier-wrap');
    expect(indexCss).not.toContain('.studio-card');
    for (const sel of ['.counter-pill-trigger', '.dock-live-btn', '.dock-link-secondary']) {
      expect(indexCss).toMatch(new RegExp(`${sel.replace('.', '\\.')}\\s*\\{[^}]*cursor:\\s*pointer;`, 's'));
    }
  });

  it('ships localized popover & dock labels without middle dots and compiles with zero warnings', () => {
    const keys = ['statsDrawingsLabel', 'statsPeopleLabel', 'statsCharsLabel', 'statsOverviewLabel', 'dockLiveCompact', 'dockLiveFallback'];
    for (const { code } of LANGUAGES) {
      const dict = getDictionary(code);
      for (const k of keys) {
        expect(dict[k], `${code}.${k}`).toBeTruthy();
        expect(dict[k], `${code}.${k}`).not.toContain('·');
      }
    }
    for (const file of ['src/lib/components/Header.svelte', 'src/lib/components/SpecimenHero.svelte', 'src/routes/+layout.svelte', 'src/routes/+page.svelte']) {
      for (const generate of ['client', 'server'] as const) {
        expect(compile(read(file), { filename: path.basename(file), generate }).warnings, `${file} (${generate})`).toEqual([]);
      }
    }
  });
});
