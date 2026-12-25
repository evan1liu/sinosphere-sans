import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';
import { load as donationsLoad } from '../src/routes/donations/+page.server';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_PATH = path.join(ROOT, 'src/routes/donations/+page.server.ts');
const PAGE_PATH = path.join(ROOT, 'src/routes/donations/+page.svelte');

type AstNode = {
  type?: string;
  start?: number;
  end?: number;
  name?: string;
  test?: { type?: string; name?: string };
  consequent?: AstNode;
  alternate?: AstNode | null;
  nodes?: AstNode[];
  fragment?: AstNode;
  [key: string]: unknown;
};

function findIfBlockByTestIdent(node: AstNode | null | undefined, ident: string): AstNode | null {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'IfBlock' && node.test?.type === 'Identifier' && node.test.name === ident) {
    return node;
  }
  for (const val of Object.values(node)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        const hit = findIfBlockByTestIdent(item as AstNode, ident);
        if (hit) return hit;
      }
    } else if (val && typeof val === 'object') {
      const hit = findIfBlockByTestIdent(val as AstNode, ident);
      if (hit) return hit;
    }
  }
  return null;
}

function sliceFragment(src: string, fragment: AstNode | null | undefined): string {
  const nodes = fragment?.nodes ?? [];
  if (nodes.length === 0) return '';
  const start = nodes[0].start ?? 0;
  const end = nodes[nodes.length - 1].end ?? start;
  return src.slice(start, end);
}

function makeLoadEvent(env?: Record<string, string | undefined>, cfCountry = 'TW', lang = 'zh-TW') {
  const url = new URL('https://sinosphere-sans.com/donations');
  return {
    url,
    request: new Request(url, { headers: cfCountry ? { 'cf-ipcountry': cfCountry } : {} }),
    locals: { isProductionHost: true, canonicalOrigin: 'https://sinosphere-sans.com', lang },
    platform: env !== undefined ? { env, cf: cfCountry ? { country: cfCountry } : {} } : undefined,
    parent: async () => ({ stats: null }),
  } as unknown as Parameters<typeof donationsLoad>[0];
}

describe('/donations customCheckoutEnabled gating (#2758)', () => {
  it('page.server.ts exports customCheckoutEnabled derived from STRIPE_SECRET_KEY || STRIPE_RESTRICTED_KEY', async () => {
    const serverSrc = fs.readFileSync(SERVER_PATH, 'utf8');
    expect(serverSrc).toContain('customCheckoutEnabled:');
    expect(serverSrc).toContain('platform?.env?.STRIPE_SECRET_KEY');
    expect(serverSrc).toContain('platform?.env?.STRIPE_RESTRICTED_KEY');

    const withSecret = await donationsLoad(makeLoadEvent({ STRIPE_SECRET_KEY: 'sk_live_test' }));
    expect(withSecret).toMatchObject({ customCheckoutEnabled: true, detectedCurrency: 'twd' });

    const withRestricted = await donationsLoad(makeLoadEvent({ STRIPE_RESTRICTED_KEY: 'rk_live_test' }));
    expect(withRestricted).toMatchObject({ customCheckoutEnabled: true });

    const withBlankKeys = await donationsLoad(
      makeLoadEvent({ STRIPE_SECRET_KEY: '   ', STRIPE_RESTRICTED_KEY: '\t ' })
    );
    expect(withBlankKeys).toMatchObject({ customCheckoutEnabled: false });

    const withNoKeys = await donationsLoad(makeLoadEvent({}));
    expect(withNoKeys).toMatchObject({ customCheckoutEnabled: false });

    const withNoPlatform = await donationsLoad(makeLoadEvent(undefined));
    expect(withNoPlatform).toMatchObject({ customCheckoutEnabled: false });
  });

  it('page.svelte compiles cleanly, gates currency picker and amount input on customCheckoutEnabled, and falls back to direct stripeUrl anchor', () => {
    const src = fs.readFileSync(PAGE_PATH, 'utf8');
    expect(src).toContain('const customCheckoutEnabled = $derived(Boolean(data.customCheckoutEnabled));');

    // Verify Svelte 5 compiler accepts the component for both SSR and client targets.
    expect(() => compile(src, { filename: 'src/routes/donations/+page.svelte', generate: 'server' })).not.toThrow();
    expect(() => compile(src, { filename: 'src/routes/donations/+page.svelte', generate: 'client' })).not.toThrow();

    const ast = parse(src, { modern: true }) as unknown as AstNode;
    const gate = findIfBlockByTestIdent(ast.fragment, 'customCheckoutEnabled');
    expect(gate).toBeTruthy();
    expect(gate?.consequent).toBeTruthy();
    expect(gate?.alternate).toBeTruthy();

    const enabledBranch = sliceFragment(src, gate?.consequent);
    const disabledBranch = sliceFragment(src, gate?.alternate);
    const outsideGate = src.slice(0, gate!.start!) + src.slice(gate!.end!);

    // Enabled branch preserves full 6-currency picker, custom amount input, and POST checkout form
    // with ONLY the amount input + single primary Support CTA (no competing GitHub link inside checkout form/card).
    expect(enabledBranch).toContain('<form class="donations-form" onsubmit={handleCheckout} novalidate>');
    expect(enabledBranch).toContain('class="donations-currency-bar"');
    expect(enabledBranch).toContain('id="donations-amount-input"');
    expect(enabledBranch).toContain('id="donations-stripe-cta"');
    expect(enabledBranch).toContain('type="submit"');
    expect(enabledBranch).not.toContain('github.com');
    expect(enabledBranch).not.toContain('viewOnGitHub');

    // Disabled fallback branch hides currency picker and amount input and renders ONLY the direct calm stripeUrl anchor
    // without a competing GitHub link inside the primary CTA row.
    expect(disabledBranch).not.toContain('donations-currency-bar');
    expect(disabledBranch).not.toContain('donations-amount-input');
    expect(disabledBranch).not.toContain('DONATION_CURRENCIES');
    expect(disabledBranch).not.toContain('donations-form');
    expect(disabledBranch).not.toContain('handleCheckout');
    expect(disabledBranch).not.toContain('btn-seal');
    expect(disabledBranch).not.toMatch(/\$|NT\$|₩|¥/);
    expect(disabledBranch).not.toContain('github.com');
    expect(disabledBranch).not.toContain('viewOnGitHub');

    expect(disabledBranch).toContain('<a');
    expect(disabledBranch).toContain('id="donations-stripe-cta"');
    expect(disabledBranch).toContain('href={stripeUrl}');
    expect(disabledBranch).toContain('target="_blank"');
    expect(disabledBranch).toContain('rel="noopener noreferrer"');
    expect(disabledBranch).toContain('class="btn-primary donations-primary-btn"');
    expect(disabledBranch).toContain("onclick={() => trackEvent('donate_click', { dim: 'donations_page', lang: appState.lang })}");

    // Entire .donations-card section must stay focused on checkout without a competing GitHub button.
    const cardMatch = /<section class="lab-panel donations-card">[\s\S]*?<\/section>/.exec(src);
    expect(cardMatch).toBeTruthy();
    expect(cardMatch![0]).not.toContain('github.com');
    expect(cardMatch![0]).not.toContain('viewOnGitHub');

    // Currency bar and amount input must NEVER leak outside the customCheckoutEnabled gate in markup,
    // while the calm secondary "View on GitHub" link sits cleanly in the bottom secondary actions bar below the card.
    const templateOutsideGate = outsideGate.slice(outsideGate.indexOf('<main'), outsideGate.indexOf('<style>'));
    expect(templateOutsideGate).not.toContain('donations-currency-bar');
    expect(templateOutsideGate).not.toContain('donations-amount-input');

    const belowCard = src.slice(src.indexOf('</section>'), src.indexOf('</main>'));
    expect(belowCard).toContain('https://github.com/evan1liu/sinosphere-sans');
    expect(belowCard).toContain("t(appState.dict, 'viewOnGitHub')");
    expect(belowCard).toContain("t(appState.dict, 'startDrawing')");
    expect(belowCard).toContain("t(appState.dict, 'downloadFont')");
  });
});
