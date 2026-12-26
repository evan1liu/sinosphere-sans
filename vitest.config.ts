import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      $lib: path.resolve(__dirname, 'src/lib'),
      '$app/environment': path.resolve(__dirname, 'test/shims/appEnvironment.ts'),
      '#sinosphere-wasm': path.resolve(__dirname, 'src/lib/server/wasm/nodeWasmLoader.ts'),
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
