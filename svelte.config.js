import { appendFileSync, renameSync, writeFileSync } from 'node:fs';
import adapter from '@sveltejs/adapter-cloudflare';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

const cfAdapter = adapter();

/** @type {import('@sveltejs/kit').Adapter} */
const cloudflareWithCron = {
  name: `${cfAdapter.name}+cron`,
  async adapt(builder) {
    await cfAdapter.adapt(builder);
    const dir = builder.getBuildDirectory('cloudflare');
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
    inlineStyleThreshold: 12288
  }
};

export default config;
