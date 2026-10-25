FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# Bun is the package manager; build and runtime stay on Node until the runtime PR.
COPY --from=oven/bun:1.3.14 /usr/local/bin/bun /usr/local/bin/bun
RUN ln -s bun /usr/local/bin/bunx

COPY package.json bun.lock bunfig.toml .npmrc ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY prisma ./prisma

RUN --mount=type=secret,id=github_token \
  printf '//npm.pkg.github.com/:_authToken=%s\n' "$(cat /run/secrets/github_token)" >> ~/.npmrc \
  && bun install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts

RUN bunx prisma generate
RUN bun run --cwd apps/api build
RUN bun run --cwd apps/web build
RUN bun install --frozen-lockfile --production

FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json ./
COPY prisma ./prisma
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
# Fastify serves this directory as the static SPA (registerStaticRoutes) —
# .output/server (the nitro SSR/prerender server) is build-time only and
# never runs in production, so it doesn't need to ship.
COPY --from=builder /app/apps/web/.output/public ./apps/web/.output/public
COPY scripts/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

RUN node node_modules/prisma/build/index.js generate

EXPOSE 3000

CMD ["/docker-entrypoint.sh"]
