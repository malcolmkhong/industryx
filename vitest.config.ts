// vitest.config.ts — Vitest configuration for IndustriaX
//
// Run all test types via `npm test`. The `RUN_LIVE_TESTS=1` env var
// (or `BASE_URL`/`NEWS_GENERATOR_URL` overrides) enables network-bound
// integration and security tests. Default is to skip those (CI mode).

import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'node:path';

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  css: {
    // Skip PostCSS plugin discovery — Tailwind is configured in next.config
    postcss: { plugins: [] },
  },
  test: {
    // Allow glob patterns from CLI to filter
    include: ['tests/**/*.{test,spec}.{ts,tsx}'],
    // Exclude heavy / unrelated dirs
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.next/**',
      '**/.history/**',
      'cloudflare/**',
      'planning/**',
      'public/**',
      'scripts/**',
      'supabase/**',
      // Legacy node:test files — run via `npm test` (tsx --test), not Vitest
      'tests/integration/**',
      'tests/security/**',
      // Playwright E2E tests — run via `npx playwright test`, not Vitest.
      // They use `test.describe()` from @playwright/test which is
      // incompatible with vitest's runtime.
      'tests/e2e/**',
    ],
    // Default to plain Node: almost every test exercises logic, routes or
    // source patterns, and a per-file happy-dom setup cost ~8s/file
    // (full suite ~240s → ~60s). Files that need a DOM opt in with a
    // `// @vitest-environment happy-dom` docblock on their first line.
    environment: 'node',
    // Worker threads start faster than forked processes on Windows.
    pool: 'threads',
    setupFiles: ['./tests/setup.ts'],
    globals: false,
    testTimeout: 15_000,
    hookTimeout: 30_000,
    reporters: process.env.CI ? ['default'] : ['default', 'html'],
    coverage: {
      reporter: ['text', 'json', 'html'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: [
        'src/**/*.d.ts',
        'src/**/types.ts',
        'src/**/index.ts',
        'src/app/**/layout.tsx',
        'src/app/**/loading.tsx',
        'src/app/**/error.tsx',
      ],
    },
  },
});
