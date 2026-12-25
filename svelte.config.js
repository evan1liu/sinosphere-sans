import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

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
    renameSync(`${dir}/_worker.js`, `${dir}/_svelte_worker.js`);
    appendFileSync(`${dir}/.assetsignore`, '\n_svelte_worker.js\n');
    writeFileSync(
      `${dir}/_worker.js`,
      [
        "import svelteWorker from './_svelte_worker.js';",
        "import { handleScheduled } from '../../src/lib/server/scheduled.ts';",
        'export default { fetch: svelteWorker.fetch, scheduled: handleScheduled };',
        '',
      ].join('\n')
    );
  },
  emulate: cfAdapter.emulate,
};

/** @type {import('@sveltejs/kit').Config} */
const config = {
  preprocess: vitePreprocess(),
  kit: {
    adapter: cloudflareWithCron,
    inlineStyleThreshold: 12288,
    version: {
      pollInterval: 30_000,
    },
  },
};

export default config;
