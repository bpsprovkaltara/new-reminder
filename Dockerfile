FROM oven/bun:1.4.5-slim AS base

WORKDIR /app

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock bunfig.toml ./
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY packages/domain/package.json ./packages/domain/
COPY packages/shared/package.json ./packages/shared/
COPY prisma ./prisma
COPY patches ./patches

# Production deps depend only on manifests, so this layer stays cached until
# bun.lock changes; pruning after the source build re-snapshotted node_modules
# on every commit (minutes on the CI runner).
FROM base AS prod-deps
RUN bun install --frozen-lockfile --production

FROM base AS builder
RUN bun install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts

RUN bun node_modules/prisma/build/index.js generate
RUN bun run --cwd apps/web build

FROM oven/bun:1.4.5-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY prisma ./prisma
COPY --from=prod-deps /app/node_modules ./node_modules
# Bun runs the TypeScript source directly; node_modules links to these packages.
COPY apps/server/package.json ./apps/server/
COPY apps/server/src ./apps/server/src
COPY packages/domain/package.json ./packages/domain/
COPY packages/domain/src ./packages/domain/src
COPY packages/shared/package.json ./packages/shared/
COPY packages/shared/src ./packages/shared/src
# Fastify serves this directory as the static SPA (registerStaticRoutes) —
# dist/server (the TanStack Start prerender server) is build-time only and
# never runs in production, so it doesn't need to ship.
COPY --from=builder /app/apps/web/dist/client ./apps/web/dist/client
COPY scripts/docker-entrypoint.sh /docker-entrypoint.sh
# wa-relink fetches the browser capture script from the image (see docs/operations.md).
COPY scripts/wa-browser-capture.cjs ./scripts/wa-browser-capture.cjs
RUN chmod +x /docker-entrypoint.sh

RUN bun node_modules/prisma/build/index.js generate

EXPOSE 3000

# One healthcheck for every role; Coolify and compose both inherit it.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/readyz').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"

CMD ["/docker-entrypoint.sh"]
