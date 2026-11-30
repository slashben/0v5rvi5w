import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// Resolve the core package from source so tests need no prior build.
export default defineConfig({
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  resolve: {
    alias: {
      '@0v5rvi5w/core': fileURLToPath(new URL('./packages/core/src/index.ts', import.meta.url)),
    },
  },
});
