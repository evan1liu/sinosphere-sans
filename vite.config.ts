import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [sveltekit()],
  ssr: {
    external: ['#sinosphere-wasm'],
  },
  build: {
    target: 'es2022',
    cssMinify: true,
    rollupOptions: {
      external: ['#sinosphere-wasm'],
    },
  },
});
