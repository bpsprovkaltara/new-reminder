# new-reminder dashboard

The Fastify API serves this TanStack Start and React SPA. File-based routes live in `src/routes`. Let the generator update `routeTree.gen.ts`.

## Setup

Follow the [development guide](../../docs/development.md) to configure dependencies, `.env`, PostgreSQL, Redis, and the API's `web` role. Run these commands from the root in separate terminals.

```bash
bun run dev:api
# Second terminal
bun run dev:web
```

Vite listens on port 5173 and proxies `/api` and health endpoints to `127.0.0.1` on `API_PORT` or `PORT` (default 3000). Set `WEB_PORT` to change the Vite port. The SPA is enabled in `vite.config.ts`. Fastify serves the static build from `.output/public` or the directory set by `WEB_DASHBOARD_STATIC_DIR`.

## Commands

Use `bun run --cwd apps/web <script>` from the root for `typecheck`, `lint`, `test`, `test:coverage`, and `build`. Vitest and jsdom run the frontend tests. The root Node.js test suite runs separately. Vite and TanStack regenerate the route tree during development and builds.

## References

The UI primitives are copies from the BPS design system's shadcn registry (see `components.json` and `src/components/ui/`). Make changes in the design-system repository and sync them here.

[Root README](../../README.md), [product](../../PRODUCT.md), [design](../../DESIGN.md), [API](../../docs/api.md), and [agent guide](../../AGENTS.md).
