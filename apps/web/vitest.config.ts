import { defineConfig } from 'vitest/config'

// Zona waktu pengguna (WITA, UTC+8). Uji tanggal lokal butuh offset positif;
// runner GitHub-hosted berjalan di UTC. Worker mewarisi env ini.
process.env.TZ = 'Asia/Makassar'

export default defineConfig({
  // Sama dengan vite.config.ts: salinan registry DS memakai alias `@/`.
  resolve: { tsconfigPaths: true },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // The shared CI runner can stall a fast test past Vitest's 5 s default.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      include: [
        'src/lib/app-adapters.ts',
        'src/lib/dashboard-link.tsx',
        'src/routes/_authenticated.tsx',
        'src/test/router-test-utils.tsx',
      ],
      thresholds: { lines: 80, functions: 80, branches: 80, statements: 80 },
    },
  },
})
