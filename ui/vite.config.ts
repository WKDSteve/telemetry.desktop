// The Vite and Vitest setup of the page. Two builds of the same page:
// - the web variant (`vite build --mode web`): one module with everything in it, out of `dist-web/`; `web/pack.mjs` turns
//   that into the single `telemetry.html`. Nothing in it may fetch: no preload, no split chunk, no file next to the page.
// - the page of the hub (`vite build --mode hub`): `index.html` and the files in `assets/`, out of `dist/`, which the
//   program embeds (crates/telemetry-hub/build.rs). It talks to its hub only.

import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  plugins: [svelte()],
  base: './',
  define: {
    __WEB_BUILD__: JSON.stringify(process.env['WEB_BUILD'] ?? null),
  },
  build: {
    outDir: mode === 'hub' ? 'dist' : 'dist-web',
    target: 'es2022',
    assetsInlineLimit: mode === 'hub' ? 0 : (file: string) => file.endsWith('.svg'),
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    rollupOptions: {
      input: mode === 'hub' ? 'index.html' : 'index.web.html',
      output: { codeSplitting: false },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'web/**/*.test.mjs'],
  },
}));
