# CLAUDE Project Guide

Dokumen ini berisi konteks proyek agar agent/kontributor bisa bekerja konsisten.

## Ringkasan Proyek

- **Nama**: `new-reminder`
- **Tujuan**: Bot WhatsApp untuk reminder kegiatan pegawai (absensi pagi/sore)
- **Runtime**: Node.js 22 · TypeScript
- **Versi**: 0.1.0
- **Monorepo**: npm workspaces
  - `apps/api` — NestJS (roles via `REMINDER_ROLE`)
  - `apps/web` — TanStack Start dashboard
  - `packages/shared` — konstanta bersama
- **Domain logic**: `apps/api/src/domain/` (ported from legacy `src/`)
- **Package manager**: npm (workspaces)

## Arsitektur Sistem

Aplikasi berjalan via `REMINDER_ROLE` di Nest bootstrap (`apps/api/src/main.ts`):

| Mode | Deskripsi |
|------|-----------|
| `all` | Monolith — Nest modules web + scheduler + WhatsApp/worker |
| `scheduler` | Enqueue cron + HTTP health |
| `worker` | Baileys + BullMQ consumers |
| `web` | Nest Fastify API (`/api/v1/*`) + Start UI (Docker proxy) |

**Alur reminder**: Scheduler → BullMQ → Worker → Baileys → WhatsApp → `handleMessage` → DB

## Perintah yang Sering Dipakai

```bash
npm install
npm run dev:api          # Nest REMINDER_ROLE=web (watch)
npm run dev:web          # TanStack Start (proxy /api → :3000)
npm run dev:stack        # API + Start bersamaan
npm run build            # nest build + start build
npm run start:scheduler  # production role
npm run start:worker
npm run start:web
npx prisma migrate deploy
npx prisma generate
```

## Checklist Sebelum Selesai

1. `npm run lint -w api` (tsc)
2. `npm run build -w api` dan `npm run build -w web`
3. Health `/readyz` + `/livez` per role
4. Update `CHANGELOG.md` untuk perubahan fungsional
