# API new-reminder

Paket Fastify/BullMQ/Baileys dengan entry src/main.ts. Domain kanonik berada di src/domain; src pada root repo adalah symlink ke direktori ini.

## Setup

Pasang dependency dan konfigurasi dari root mengikuti [panduan pengembangan](../../docs/development.md). PostgreSQL/Redis harus tersedia di lingkungan lokal aman.

## Perintah

Dari root: `bun run --cwd apps/api start:dev`, `bun run --cwd apps/api build`, dan `bun run --cwd apps/api lint`. Lint adalah tsc --noEmit. Role proses diatur REMINDER_ROLE; scripts root menyediakan all/scheduler/worker/web.

## Rujukan

[README root](../../README.md), [API](../../docs/api.md), [database](../../docs/database.md), [operasional](../../docs/operations.md), dan [AGENTS](../../AGENTS.md).
