import { defineConfig } from 'vite';

// Second build step: bundles the CLI (and src/core) into dist/cli.js, next to the web build.
export default defineConfig({
  build: {
    ssr: 'src/cli.ts',
    outDir: 'dist',
    emptyOutDir: false,
    target: 'node22',
    rollupOptions: { output: { entryFileNames: 'cli.js', banner: '#!/usr/bin/env node' } },
  },
});
