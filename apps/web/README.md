# Dashboard new-reminder

SPA TanStack Start/React yang dilayani proses API Fastify. Routes file-based berada di src/routes; routeTree.gen.ts adalah hasil generator, bukan tempat edit manual.

## Setup

Ikuti [pengembangan root](../../docs/development.md): dependency private GitHub Packages, konfigurasi .env, PostgreSQL/Redis dan API role web. Dari root:

```bash
bun run dev:api
# Terminal kedua
bun run dev:web
```

Vite port 5173 mem-proxy /api dan health ke 127.0.0.1 pada API_PORT atau PORT (default 3000). WEB_PORT mengubah port Vite. Konfigurasi spa enabled berada di vite.config.ts; build statis .output/public dilayani Fastify atau lokasi WEB_DASHBOARD_STATIC_DIR.

## Perintah

Dari root: `bun run --cwd apps/web <script>` untuk `typecheck`, `lint`, `test`, `test:coverage`, dan `build`. Vitest/jsdom menjalankan test frontend; test Node root merupakan suite terpisah. Vite/TanStack meregenerasi route tree saat dev/build.

## Rujukan

[README root](../../README.md), [PRODUCT](../../PRODUCT.md), [DESIGN](../../DESIGN.md), [API](../../docs/api.md), dan [AGENTS](../../AGENTS.md). Primitif UI adalah salinan shadcn registry design system BPS (`components.json`, `src/components/ui/`); jangan diedit di sini.
