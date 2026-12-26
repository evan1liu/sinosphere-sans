import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { sanitizeTelemetryEvent } from '$lib/domain/telemetry';
import { LANGUAGES, t } from '$lib/server/i18n';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ABOUT_PATH = path.join(ROOT, 'src/routes/about/+page.svelte');

type AstAttr = {
  type?: string;
  name?: string;
  value?: Array<{ type?: string; data?: string }> | boolean;
};

type AstNode = {
  type?: string;
  start?: number;
  end?: number;
  name?: string;
  attributes?: AstAttr[];
  fragment?: AstNode;
  [key: string]: unknown;
};

function hasClassToken(node: AstNode, token: string): boolean {
  if (node.type !== 'RegularElement' || !Array.isArray(node.attributes)) return false;
  for (const attr of node.attributes) {
    if (attr.type === 'Attribute' && attr.name === 'class' && Array.isArray(attr.value)) {
      const classes = attr.value
        .filter((v) => v.type === 'Text' && typeof v.data === 'string')
        .map((v) => v.data!)
        .join(' ')
        .split(/\s+/);
      if (classes.includes(token)) return true;
    }
  }
  return false;
}

function findElementByClass(node: AstNode | null | undefined, className: string): AstNode | null {
  if (!node || typeof node !== 'object') return null;
  if (hasClassToken(node, className)) return node;
  for (const val of Object.values(node)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        const hit = findElementByClass(item as AstNode, className);
        if (hit) return hit;
      }
    } else if (val && typeof val === 'object') {
      const hit = findElementByClass(val as AstNode, className);
      if (hit) return hit;
    }
  }
  return null;
}

describe('/about CTA swap layout (#2831)', () => {
  it('compiles cleanly for SSR and client targets with zero warnings', () => {
    const src = fs.readFileSync(ABOUT_PATH, 'utf8');
    const serverOut = compile(src, { filename: 'src/routes/about/+page.svelte', generate: 'server' });
    const clientOut = compile(src, { filename: 'src/routes/about/+page.svelte', generate: 'client' });
    expect(serverOut.warnings).toEqual([]);
    expect(clientOut.warnings).toEqual([]);
  });

  it('places GitHub + Donations in the prominent top CTA row and moves Download Font (.ttf) to the bottom action row', () => {
    const src = fs.readFileSync(ABOUT_PATH, 'utf8');
    const ast = parse(src, { modern: true }) as unknown as AstNode;

    const heroRowNode = findElementByClass(ast.fragment, 'about-hero-actions');
    const secondaryRowNode = findElementByClass(ast.fragment, 'about-secondary-actions');
    expect(heroRowNode).toBeTruthy();
    expect(secondaryRowNode).toBeTruthy();

    const heroRow = src.slice(heroRowNode!.start!, heroRowNode!.end!);
    const secondaryRow = src.slice(secondaryRowNode!.start!, secondaryRowNode!.end!);

    // Top prominent CTA row: GitHub Open Source + Donation / Support (/donations)
    expect(heroRow).toContain('id="about-github-cta"');
    expect(heroRow).toContain('class="about-github-btn"');
    expect(heroRow).toContain('href="https://github.com/evan1liu/sinosphere-sans"');
    expect(heroRow).toContain("t(appState.dict, 'starOnGitHub')");

    expect(heroRow).toContain('{#if stripeUrl}');
    expect(heroRow).toContain('id="about-donations-btn"');
    expect(heroRow).toContain('class="about-donations-btn"');
    expect(heroRow).toContain('href="/donations"');
    expect(heroRow).toContain('<Icon name="coffee"');
    expect(heroRow).toContain("t(appState.dict, 'navDonations')");
    expect(heroRow).toContain("trackEvent('donate_click', { dim: 'about_page', lang: appState.lang })");
    expect(heroRow.indexOf('id="about-github-cta"')).toBeLessThan(heroRow.indexOf('id="about-donations-btn"'));

    // Download Font must no longer sit in the top hero CTA row
    expect(heroRow).not.toContain('about-download-font-btn');
    expect(heroRow).not.toContain('/api/font.ttf');
    expect(heroRow).not.toContain('downloadFont');
    expect(heroRow).not.toContain('notifyFontDownload');

    // Bottom action row: Start Drawing -> Inspect 愛 -> Download Font (.ttf)
    expect(secondaryRow).toContain("appState.openSession('notes')");
    expect(secondaryRow).toContain("t(appState.dict, 'startDrawing')");
    expect(secondaryRow).toContain("t(appState.dict, 'inspectAi')");
    expect(secondaryRow).toContain('id="about-download-font-btn"');
    expect(secondaryRow).toContain('href="/api/font.ttf"');
    expect(secondaryRow).toContain('download="SinosphereSans-Regular.ttf"');
    expect(secondaryRow).toContain('class="btn-ghost"');
    expect(secondaryRow).toContain('<Icon name="download"');
    expect(secondaryRow).toContain("t(appState.dict, 'downloadFont')");
    expect(secondaryRow).toContain("appState.notifyFontDownload('about')");

    const startIdx = secondaryRow.indexOf("t(appState.dict, 'startDrawing')");
    const aiIdx = secondaryRow.indexOf("t(appState.dict, 'inspectAi')");
    const dlIdx = secondaryRow.indexOf('id="about-download-font-btn"');
    expect(startIdx).toBeGreaterThan(-1);
    expect(aiIdx).toBeGreaterThan(startIdx);
    expect(dlIdx).toBeGreaterThan(aiIdx);

    // Donations button must no longer sit in the bottom action row
    expect(secondaryRow).not.toContain('about-donations-btn');
    expect(secondaryRow).not.toContain('href="/donations"');
    expect(secondaryRow).not.toContain('navDonations');

    // Styling preserves matching dark/light hero pair and responsive full-width layout
    const styleBlock = src.slice(src.indexOf('<style>'));
    expect(styleBlock).toContain('.about-github-btn,');
    expect(styleBlock).toContain('.about-donations-btn');
    expect(styleBlock).toContain('.about-github-btn { background: var(--btn-primary-bg); color: var(--btn-primary-ink);');
    expect(styleBlock).toContain('.about-donations-btn { background: var(--surface); color: var(--ink);');
    expect(styleBlock).toContain('.about-github-btn, .about-donations-btn { width: 100%; }');
    expect(styleBlock).not.toContain('.about-download-btn');
  });

  it('preserves 5-language CTA copy parity and about_page donate_click telemetry', () => {
    expect(LANGUAGES.length).toBe(5);
    for (const { code } of LANGUAGES) {
      for (const key of ['starOnGitHub', 'navDonations', 'startDrawing', 'inspectAi', 'downloadFont'] as const) {
        expect(t(code, key).trim().length).toBeGreaterThan(0);
      }
      expect(sanitizeTelemetryEvent({ name: 'donate_click', dim: 'about_page', lang: code })).toEqual({
        name: 'donate_click',
        dim: 'about_page',
        ptr: '',
        val: 0,
        lang: code,
      });
    }
  });
});
