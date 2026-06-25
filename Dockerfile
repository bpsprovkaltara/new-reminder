FROM node:22-bookworm-slim AS builder

WORKDIR /app

RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

# corepack provides pnpm, required by the @bpsprovkaltara/design-system git
# dependency's prepare script (pnpm run build:lib) during install.
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

COPY package.json package-lock.json ./
COPY prisma ./prisma
# --include=dev guarantees build deps (vite, tsc, design-system) even if the
# build env sets NODE_ENV=production.
RUN npm ci --include=dev

COPY tsconfig.json ./
COPY src ./src
COPY dashboard ./dashboard

RUN npx prisma generate
RUN npm run build

# Strip dev dependencies, keeping the already-compiled native modules
# (argon2, libsignal) so the runner can reuse this node_modules without a
# compiler toolchain — keeps the runtime image small.
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production

# Only openssl is needed at runtime (Prisma query engine). No build toolchain:
# the production node_modules (with prebuilt natives) is copied from builder.
RUN apt-get update -y \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/dashboard/dist ./dashboard/dist

RUN npx prisma generate

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/src/index.js"]
