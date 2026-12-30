import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('$app/environment', () => ({
  version: 'test-version',
  browser: false,
  dev: false,
  building: false,
}));

import { isMyFontEnabled } from '../src/lib/server/featureFlags';
import { buildCoreSitemapXml } from '../src/lib/server/seo';
import { handle } from '../src/hooks.server';
import { load as loadMyFontPage } from '../src/routes/my-font/+page.server';
import { load as loadLetterPage } from '../src/routes/letter/+page.server';
import { GET as getSitemapPages } from '../src/routes/sitemap-pages.xml/+server';
import {
  GET as getPersonalFontAsset,
  HEAD as headPersonalFontAsset,
  OPTIONS as optionsPersonalFontAsset,
} from '../src/routes/api/personal-font/asset/[name]/+server';

const ROOT = path.resolve(import.meta.dirname, '..');

function parseJsonc(raw: string): Record<string, unknown> {
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const withoutTrailingCommas = withoutComments.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(withoutTrailingCommas) as Record<string, unknown>;
}

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

describe('Systemic staging-only gate for /my-font (ENABLE_MY_FONT)', () => {
  it('fails closed unless ENABLE_MY_FONT === "1"', () => {
    expect(isMyFontEnabled(undefined)).toBe(false);
    expect(isMyFontEnabled(null)).toBe(false);
    expect(isMyFontEnabled({})).toBe(false);
    expect(isMyFontEnabled({ ENABLE_MY_FONT: '' })).toBe(false);
    expect(isMyFontEnabled({ ENABLE_MY_FONT: '0' })).toBe(false);
    expect(isMyFontEnabled({ ENABLE_MY_FONT: 'false' })).toBe(false);
    expect(isMyFontEnabled({ ENABLE_MY_FONT: 'true' })).toBe(false);
    expect(isMyFontEnabled({ ENABLE_MY_FONT: '1' })).toBe(true);
  });

  it('keeps production vars free of ENABLE_MY_FONT="1" and sets it ONLY on env.staging.vars in wrangler config', () => {
    const configFiles = ['wrangler.jsonc.example'];
    if (fs.existsSync(path.join(ROOT, 'wrangler.jsonc'))) {
      configFiles.push('wrangler.jsonc');
    }

    for (const rel of configFiles) {
      const parsed = parseJsonc(fs.readFileSync(path.join(ROOT, rel), 'utf8')) as {
        vars?: Record<string, string>;
        env?: { staging?: { vars?: Record<string, string> } };
      };
      const prodVars = parsed.vars ?? {};
      const stagingVars = parsed.env?.staging?.vars ?? {};

      expect(
        prodVars.ENABLE_MY_FONT,
        `${rel} production vars.ENABLE_MY_FONT must be absent or "0" (NEVER "1")`
      ).not.toBe('1');
      expect(
        prodVars.ENABLE_MY_FONT === undefined || prodVars.ENABLE_MY_FONT === '0',
        `${rel} production vars.ENABLE_MY_FONT must be unset or "0"`
      ).toBe(true);
      expect(isMyFontEnabled(prodVars), `${rel} production env must disable /my-font`).toBe(false);

      expect(
        stagingVars.ENABLE_MY_FONT,
        `${rel} env.staging.vars.ENABLE_MY_FONT must be "1"`
      ).toBe('1');
      expect(isMyFontEnabled(stagingVars), `${rel} staging env must enable /my-font`).toBe(true);
    }
  });

  it('omits /my-font from production sitemap-pages.xml and includes it only when enabled', async () => {
    const prodXml = buildCoreSitemapXml('https://sinosphere-sans.com');
    expect(prodXml).not.toContain('https://sinosphere-sans.com/my-font');

    const prodRes = await getSitemapPages({
      url: new URL('https://sinosphere-sans.com/sitemap-pages.xml'),
      locals: { isProductionHost: true, myFontEnabled: false },
    } as Parameters<typeof getSitemapPages>[0]);
    const prodBody = await prodRes.text();
    expect(prodRes.status).toBe(200);
    expect(prodBody).not.toContain('/my-font');

    const stagingRes = await getSitemapPages({
      url: new URL('https://sinosphere-sans-staging.evan20050827.workers.dev/sitemap-pages.xml'),
      locals: { isProductionHost: false, myFontEnabled: true },
    } as Parameters<typeof getSitemapPages>[0]);
    const stagingBody = await stagingRes.text();
    expect(stagingRes.status).toBe(200);
    expect(stagingBody).toContain('/my-font');
  });

  it('returns HTTP 404 on /my-font page load when disabled, and loads normally when enabled', async () => {
    let thrown: unknown = null;
    try {
      await loadMyFontPage({
        url: new URL('https://sinosphere-sans.com/my-font'),
        locals: { isProductionHost: true, myFontEnabled: false },
      } as Parameters<typeof loadMyFontPage>[0]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeTruthy();
    expect((thrown as { status?: number }).status).toBe(404);

    const enabled = await loadMyFontPage({
      url: new URL('https://sinosphere-sans-staging.evan20050827.workers.dev/my-font'),
      locals: { isProductionHost: false, myFontEnabled: true },
    } as Parameters<typeof loadMyFontPage>[0]);
    expect(enabled).toBeTruthy();
    expect((enabled as { seo: { canonical: string } }).seo.canonical).toContain('/my-font');
  });

  it('returns HTTP 404 on /api/personal-font/* in both route handlers and hooks.server.ts when disabled', async () => {
    const req = new Request('https://sinosphere-sans.com/api/personal-font/asset/manifest_v4.json');
    const getRes = await getPersonalFontAsset({
      params: { name: 'manifest_v4.json' },
      request: req,
      locals: { myFontEnabled: false, bucket: null },
    } as Parameters<typeof getPersonalFontAsset>[0]);
    expect(getRes.status).toBe(404);

    const headRes = await headPersonalFontAsset({
      params: { name: 'manifest_v4.json' },
      request: new Request(req.url, { method: 'HEAD' }),
      locals: { myFontEnabled: false, bucket: null },
    } as Parameters<typeof headPersonalFontAsset>[0]);
    expect(headRes.status).toBe(404);

    const optRes = await optionsPersonalFontAsset({
      locals: { myFontEnabled: false },
    } as Parameters<typeof optionsPersonalFontAsset>[0]);
    expect(optRes.status).toBe(404);

    for (const [method, pathname] of [
      ['GET', '/api/personal-font/asset/manifest_v4.json'],
      ['POST', '/api/personal-font/my-drawings'],
      ['GET', '/api/personal-font/anything'],
    ] as const) {
      const event = {
        url: new URL(`https://sinosphere-sans.com${pathname}`),
        request: new Request(`https://sinosphere-sans.com${pathname}`, { method }),
        cookies: { get: () => undefined },
        platform: { env: { CANONICAL_ORIGIN: 'https://sinosphere-sans.com', D1_BINARY_WRITES: '1' } },
        locals: {} as App.Locals,
        isDataRequest: false,
      };
      const res = await handle({
        event: event as unknown as Parameters<typeof handle>[0]['event'],
        resolve: async () => new Response('should-not-reach', { status: 200 }),
      });
      expect(res.status, `hooks.server.ts ${method} ${pathname} must 404 in prod`).toBe(404);
      expect(event.locals.myFontEnabled).toBe(false);
    }

    // Confirm hooks.server.ts enables myFontEnabled on staging env
    const stagingEvent = {
      url: new URL('https://sinosphere-sans-staging.evan20050827.workers.dev/api/personal-font/asset/manifest_v4.json'),
      request: new Request('https://sinosphere-sans-staging.evan20050827.workers.dev/api/personal-font/asset/manifest_v4.json'),
      cookies: { get: () => undefined },
      platform: { env: { CANONICAL_ORIGIN: 'https://sinosphere-sans.com', ENABLE_MY_FONT: '1' } },
      locals: {} as App.Locals,
      isDataRequest: false,
    };
    const stagingRes = await handle({
      event: stagingEvent as unknown as Parameters<typeof handle>[0]['event'],
      resolve: async () => new Response('ok', { status: 200 }),
    });
    expect(stagingRes.status).toBe(200);
    expect(stagingEvent.locals.myFontEnabled).toBe(true);
  });

  it('keeps /letter working cleanly in production without redirecting to 404 /my-font', async () => {
    const prodLetter = (await loadLetterPage({
      url: new URL('https://sinosphere-sans.com/letter'),
      locals: { isProductionHost: true, myFontEnabled: false },
      parent: async () => ({ stats: { totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0 } }),
    } as unknown as Parameters<typeof loadLetterPage>[0])) as {
      seo: { canonical: string };
      redirectTarget: string | null;
    };
    expect(prodLetter.redirectTarget).toBeNull();
    expect(prodLetter.seo.canonical).toBe('https://sinosphere-sans.com/letter');

    const stagingLetter = (await loadLetterPage({
      url: new URL('https://sinosphere-sans-staging.evan20050827.workers.dev/letter'),
      locals: { isProductionHost: false, myFontEnabled: true },
      parent: async () => ({ stats: { totalDrawings: 0, totalContributors: 0, uniqueDrawn: 0 } }),
    } as unknown as Parameters<typeof loadLetterPage>[0])) as {
      seo: { canonical: string };
      redirectTarget: string | null;
    };
    expect(stagingLetter.redirectTarget).toBe('/my-font?tab=letter');
    expect(stagingLetter.seo.canonical).toContain('/my-font');
  });

  it('gates every non-/my-font UI link to /my-font behind myFontEnabled and exposes it via +layout.server.ts', () => {
    const layoutServer = fs.readFileSync(path.join(ROOT, 'src/routes/+layout.server.ts'), 'utf8');
    expect(layoutServer).toContain('myFontEnabled: Boolean(locals.myFontEnabled)');

    const svelteFiles = walkFiles(path.join(ROOT, 'src')).filter((f) => f.endsWith('.svelte'));
    for (const file of svelteFiles) {
      const rel = path.relative(ROOT, file);
      if (rel.startsWith('src/routes/my-font/') || rel.startsWith('src/lib/components/PersonalFont')) {
        continue;
      }
      const src = fs.readFileSync(file, 'utf8');
      if (src.includes('href="/my-font"')) {
        expect(
          src,
          `${rel} contains href="/my-font" and MUST gate it behind myFontEnabled`
        ).toMatch(/\{#if\s+[^}]*myFontEnabled[^}]*\}[\s\S]{0,250}href="\/my-font"/);
      }
    }
  });
});
