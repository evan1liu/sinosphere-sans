import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { readCssWithImports } from './helpers/readCss';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMPONENT_PATH = path.join(ROOT, 'src/lib/components/DesktopQrDialog.svelte');
const INDEX_CSS_PATH = path.join(ROOT, 'src/lib/styles/index.css');

/**
 * Normalize Svelte 5 scoping suffixes (`.svelte-xxxx` and `:where(.svelte-xxxx)`)
 * and extract the declaration body for the first top-level rule matching `selectorPattern`.
 */
function extractRuleBody(css: string, selectorPattern: RegExp): string | null {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  // Strip @media blocks so top-level rules are inspected independently.
  const topLevel = withoutComments.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(topLevel)) !== null) {
    const normalizedSelector = match[1]
      .replace(/:where\(\.svelte-[\w-]+\)/g, '')
      .replace(/\.svelte-[\w-]+/g, '')
      .trim();
    if (selectorPattern.test(normalizedSelector)) {
      return match[2];
    }
  }
  return null;
}

describe('DesktopQrDialog scoped modal overlay styling (#2767)', () => {
  const source = fs.readFileSync(COMPONENT_PATH, 'utf8');
  const indexCss = readCssWithImports(INDEX_CSS_PATH);

  it('compiles cleanly with svelte/compiler for client and server with 0 warnings and emits scoped CSS', () => {
    const client = compile(source, {
      filename: 'src/lib/components/DesktopQrDialog.svelte',
      generate: 'client',
    });
    const server = compile(source, {
      filename: 'src/lib/components/DesktopQrDialog.svelte',
      generate: 'server',
    });

    expect(client.warnings).toEqual([]);
    expect(server.warnings).toEqual([]);
    expect(client.css?.code).toBeTruthy();
    expect(server.css?.code).toBeTruthy();

    const ast = parse(source, { modern: true });
    expect(ast.css).toBeTruthy();
  });

  it('styles .qr-center-backdrop as a centered fixed full-viewport modal overlay with high z-index', () => {
    const compiled = compile(source, {
      filename: 'src/lib/components/DesktopQrDialog.svelte',
      generate: 'client',
    });
    const css = compiled.css?.code ?? '';

    const backdrop = extractRuleBody(css, /^\.qr-center-backdrop(?:\.svelte-[\w-]+)?$/);
    expect(backdrop).toBeTruthy();
    expect(backdrop).toMatch(/position\s*:\s*fixed\b/);
    expect(backdrop).toMatch(/inset\s*:\s*0\b/);

    const zMatch = backdrop!.match(/z-index\s*:\s*(\d+)/);
    expect(zMatch).toBeTruthy();
    expect(Number(zMatch![1])).toBeGreaterThanOrEqual(65);

    expect(backdrop).toMatch(/display\s*:\s*flex\b/);
    expect(backdrop).toMatch(/align-items\s*:\s*center\b/);
    expect(backdrop).toMatch(/justify-content\s*:\s*center\b/);
    expect(backdrop).toMatch(/backdrop-filter\s*:\s*blur\(3px\)/);

    // Responsive guard keeps the desktop QR modal hidden on narrow/touch screens.
    expect(css).toMatch(
      /@media\s*\(max-width:\s*820px\)\s*,\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.qr-center-backdrop(?:\.svelte-[\w-]+)?\s*\{[\s\S]*?display\s*:\s*none\b/
    );
  });

  it('styles .qr-center-card with warm-paper surface styling and styles all inner dialog elements inside <style>', () => {
    const compiled = compile(source, {
      filename: 'src/lib/components/DesktopQrDialog.svelte',
      generate: 'client',
    });
    const css = compiled.css?.code ?? '';

    const card = extractRuleBody(css, /^\.qr-center-card(?:\.svelte-[\w-]+)?$/);
    expect(card).toBeTruthy();
    expect(card).toMatch(/position\s*:\s*relative\b/);
    expect(card).toMatch(/background\s*:\s*var\(--surface\)/);
    expect(card).toMatch(/border\s*:\s*1\.5px\s+solid\s+var\(--hairline-strong\)/);
    expect(card).toMatch(/border-radius\s*:\s*var\(--radius-lg\)/);
    expect(card).toMatch(/box-shadow\s*:/);
    expect(card).toMatch(/display\s*:\s*flex\b/);
    expect(card).toMatch(/flex-direction\s*:\s*column\b/);
    expect(card).toMatch(/align-items\s*:\s*center\b/);
    expect(card).toMatch(/text-align\s*:\s*center\b/);

    const closeBtn = extractRuleBody(css, /^\.qr-center-close(?:\.svelte-[\w-]+)?$/);
    expect(closeBtn).toBeTruthy();
    expect(closeBtn).toMatch(/position\s*:\s*absolute\b/);
    expect(closeBtn).toMatch(/top\s*:\s*12px\b/);
    expect(closeBtn).toMatch(/right\s*:\s*12px\b/);

    const closeHover = extractRuleBody(css, /^\.qr-center-close(?:\.svelte-[\w-]+)?:hover$/);
    expect(closeHover).toBeTruthy();
    expect(closeHover).toMatch(/background\s*:\s*var\(--paper-deep\)/);

    const title = extractRuleBody(css, /^\.qr-center-title(?:\.svelte-[\w-]+)?$/);
    expect(title).toBeTruthy();
    expect(title).toMatch(/color\s*:\s*var\(--ink\)/);
    expect(title).toMatch(/font-size\s*:\s*19px\b/);

    const qrBox = extractRuleBody(css, /^\.qr-code-box(?:\.svelte-[\w-]+)?$/);
    expect(qrBox).toBeTruthy();
    expect(qrBox).toMatch(/background\s*:\s*#ffffff\b/i);
    expect(qrBox).toMatch(/border\s*:\s*1px\s+solid\s+var\(--hairline\)/);

    const qrImg = extractRuleBody(css, /^\.qr-code-box\s+img$/);
    expect(qrImg).toBeTruthy();
    expect(qrImg).toMatch(/width\s*:\s*184px\b/);
    expect(qrImg).toMatch(/height\s*:\s*184px\b/);
    expect(qrImg).toMatch(/display\s*:\s*block\b/);

    const sub = extractRuleBody(css, /^\.qr-center-sub(?:\.svelte-[\w-]+)?$/);
    expect(sub).toBeTruthy();
    expect(sub).toMatch(/color\s*:\s*var\(--ink-soft\)/);
    expect(sub).toMatch(/max-width\s*:\s*32ch\b/);
  });

  it('only references CSS custom properties defined in index.css :root', () => {
    const compiled = compile(source, {
      filename: 'src/lib/components/DesktopQrDialog.svelte',
      generate: 'client',
    });
    const css = compiled.css?.code ?? '';

    const usedVars = new Set(Array.from(css.matchAll(/var\((--[\w-]+)\)/g), (m) => m[1]));
    expect(usedVars.size).toBeGreaterThan(0);

    for (const token of usedVars) {
      expect(indexCss, `Expected ${token} to be defined in index.css`).toContain(`${token}:`);
    }
  });
});
