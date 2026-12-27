import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const WORKTOP_CACHE_READ_HOOK =
  'let pragma = req.headers.get("cache-control") || "";\n    let res = !pragma.includes("no-cache") && await r2(req);';
const WORKTOP_CACHE_WRITE_HOOK =
  'return pragma && res.status < 400 ? c(req, res, ctx) : res;';

const WORKTOP_CACHE_READ_PATCH = [
  'const __reqPath = new URL(req.url).pathname;',
  '    const __allowWorktopCache = __reqPath.startsWith("/api/ext-font/") || __reqPath.startsWith("/api/meta/v1/");',
  '    let pragma = req.headers.get("cache-control") || "";',
  '    let res = __allowWorktopCache && !pragma.includes("no-cache") && await r2(req);',
].join('\n');

const WORKTOP_CACHE_WRITE_PATCH =
  'return __allowWorktopCache && pragma && res.status < 400 ? c(req, res, ctx) : res;';

/**
 * Restrict @sveltejs/adapter-cloudflare's worktop/cfw.cache hooks strictly to immutable
 * versioned asset endpoints (/api/ext-font/* and /api/meta/v1/*), keeping req unmodified
 * so req.cf is 100% preserved and never caching HTML, /_app/immutable/*, or dynamic JSON APIs.
 * Throws loudly if either hook is missing so adapter upgrades cannot silently regress this.
 * @param {string} workerSrc
 * @returns {string}
 */
export function patchWorktopCacheHooks(workerSrc) {
  if (!workerSrc.includes(WORKTOP_CACHE_READ_HOOK)) {
    throw new Error(
      'svelte.config.js: expected @sveltejs/adapter-cloudflare worktop cache read hook not found in _worker.js'
    );
  }
  if (!workerSrc.includes(WORKTOP_CACHE_WRITE_HOOK)) {
    throw new Error(
      'svelte.config.js: expected @sveltejs/adapter-cloudflare worktop cache write hook not found in _worker.js'
    );
  }
  return workerSrc
    .replace(WORKTOP_CACHE_READ_HOOK, () => WORKTOP_CACHE_READ_PATCH)
    .replace(WORKTOP_CACHE_WRITE_HOOK, () => WORKTOP_CACHE_WRITE_PATCH);
}

/**
 * Generate the outer _worker.js entrypoint that wraps svelteWorker.fetch and scheduled cron.
 * Rewrites Cache-Control to no-store on >= 400 responses for /_app/immutable/* so missing
 * chunk 404s are never cached by Cloudflare for 1 year.
 * @returns {string}
 */
export function buildCloudflareWorkerWrapper() {
  return [
    "import svelteWorker from './_svelte_worker.js';",
    "import { handleScheduled } from '../../src/lib/server/scheduled.ts';",
    '',
    'export default {',
    '  async fetch(request, env, ctx) {',
    '    const res = await svelteWorker.fetch(request, env, ctx);',
    "    if (res.status >= 400 && new URL(request.url).pathname.startsWith('/_app/immutable/')) {",
    '      const headers = new Headers(res.headers);',
    "      headers.set('Cache-Control', 'no-store');",
    '      return new Response(res.body, {',
    '        status: res.status,',
    '        statusText: res.statusText,',
    '        headers,',
    '      });',
    '    }',
    '    return res;',
    '  },',
    '  scheduled: handleScheduled,',
    '};',
    '',
  ].join('\n');
}

const cfAdapter = adapter();

/** @type {import('@sveltejs/kit').Adapter} */
const cloudflareWithCron = {
  name: `${cfAdapter.name}+cron`,
  async adapt(builder) {
    await cfAdapter.adapt(builder);
    const dir = builder.getBuildDirectory('cloudflare');
    const headersPath = `${dir}/_headers`;
    const versionHeaderRule =
      '/_app/version.json\n  ! Cache-Control\n  Cache-Control: no-store, no-cache, must-revalidate\n';
    const existingHeaders = existsSync(headersPath) ? readFileSync(headersPath, 'utf8') : '';
    if (!/^\/_app\/version\.json\s*$/m.test(existingHeaders)) {
      const separator = existingHeaders.length > 0 && !existingHeaders.endsWith('\n') ? '\n' : '';
      writeFileSync(headersPath, `${existingHeaders}${separator}${versionHeaderRule}`);
    }
    const rawWorker = readFileSync(`${dir}/_worker.js`, 'utf8');
    const patchedWorker = patchWorktopCacheHooks(rawWorker);
    writeFileSync(`${dir}/_svelte_worker.js`, patchedWorker);
    appendFileSync(`${dir}/.assetsignore`, '\n_svelte_worker.js\n');
    writeFileSync(`${dir}/_worker.js`, buildCloudflareWorkerWrapper());
  },
  emulate: cfAdapter.emulate,
};

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  vitePlugin: {
    onwarn(warning, handler) {
      // SvelteKit 2.70.4 emits these deprecated {@const} tags in its generated root component.
      // Their exact generated expression is unique; keep all other application and dependency warnings visible.
      if (warning.code === 'const_tag_deprecated' && warning.frame?.includes('Pyramid_0 = constructors[0]')) return;
      handler(warning);
    },
  },
  kit: {
    adapter: cloudflareWithCron,
    inlineStyleThreshold: 12288,
    version: {
      pollInterval: 30_000,
    },
  },
};

export default config;
