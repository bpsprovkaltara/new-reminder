import { defineConfig } from 'vitest/config';

// API suite (apps/api + packages/shared), run directly with Bun (TESTING.md §2a/§2b).
// The web workspace keeps its own config: apps/web/vitest.config.ts.
export default defineConfig({
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          // No DB, no Redis: both URLs point at a closed port (test/support/unit-env.ts).
          setupFiles: ['test/support/unit-env.ts'],
          // The shared CI runner can stall a fast test past Vitest's 5 s default.
          testTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/integration/**/*.test.ts'],
          // Per-worktree run DB, rebuilt from the template once per run (test/support/test-db.ts).
          globalSetup: ['test/support/global-setup.ts'],
          setupFiles: ['test/support/test-env.ts'],
          // Files share one run DB and one Redis prefix; same semantics as the old --test-concurrency=1.
          fileParallelism: false,
          // The old node --test runner had no default timeout; real BullMQ/Postgres round trips exceed Vitest's 5 s/10 s.
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
    ],
    coverage: {
      provider: 'istanbul', // v8 needs node:inspector, which Bun lacks
      include: ['apps/api/src/**', 'packages/shared/src/**'],
      // Type-only files and re-export barrels have no statements, so istanbul omits them from the report.
      exclude: [
        '**/*.d.ts', // type declarations only
      ],
      thresholds: {
        // Global floors: all four istanbul metrics ≥80 (#24).
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
  },
});
