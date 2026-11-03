FROM oven/bun:1.3.14-slim AS builder

WORKDIR /app

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock bunfig.toml .npmrc ./
COPY apps/api/package.json ./apps/api/
COPY apps/web/package.json ./apps/web/
COPY packages/shared/package.json ./packages/shared/
COPY prisma ./prisma
COPY patches ./patches

# Token from the build secret (CI) or, failing that, the build arg (Coolify
# does not mount build secrets). The ARG lives only in this builder stage.
ARG GITHUB_TOKEN
RUN --mount=type=secret,id=github_token \
  TOKEN="$(cat /run/secrets/github_token 2>/dev/null || true)"; \
  TOKEN="${TOKEN:-$GITHUB_TOKEN}"; \
  { test -n "$TOKEN" || { echo "GITHUB_TOKEN missing: pass it as build secret github_token or build arg." >&2; exit 1; }; } \
  && printf '//npm.pkg.github.com/:_authToken=%s\n' "$TOKEN" >> .npmrc \
  && bun install --frozen-lockfile

COPY apps ./apps
COPY packages ./packages
COPY scripts ./scripts

RUN bun node_modules/prisma/build/index.js generate
RUN bun run --cwd apps/api build
RUN bun run --cwd apps/web build
# .npmrc (with the token) only exists in this builder stage; the runner copies node_modules alone.
RUN bun install --frozen-lockfile --production && rm -f .npmrc

FROM oven/bun:1.3.14-slim AS runner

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

RUN bun node_modules/prisma/build/index.js generate

EXPOSE 3000

# One healthcheck for every role; Coolify and compose both inherit it.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/readyz').then(r=>process.exit(r.status===200?0:1)).catch(()=>process.exit(1))"

CMD ["/docker-entrypoint.sh"]
