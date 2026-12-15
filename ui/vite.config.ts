// The Vite and Vitest setup of the page. Today there is one build: the web variant (`vite build --mode web`), one
// module with everything in it, out of `dist-web/`; `web/pack.mjs` turns that into the single `telemetry.html`.
// Nothing in it may fetch: no preload, no split chunk, no file next to the page.

import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [svelte()],
  base: './',
  define: {
    __WEB_BUILD__: JSON.stringify(process.env['WEB_BUILD'] ?? null),
  },
  build: {
    outDir: 'dist-web',
    target: 'es2022',
    assetsInlineLimit: (file: string) => file.endsWith('.svg'),
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      input: 'index.web.html',
      output: { codeSplitting: false },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'web/**/*.test.mjs'],
  },
});
