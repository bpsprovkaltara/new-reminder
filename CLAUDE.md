# CLAUDE Project Guide

Konteks proyek agar agent/kontributor bekerja konsisten. **Repo adalah satu-satunya sumber kebenaran** — JANGAN dokumentasikan atau asumsikan arsitektur, perintah, dependensi, atau path yang tidak bisa diverifikasi dari repo.

## Ringkasan Proyek

- **Nama**: `new-reminder` · **Versi**: 0.1.0
- **Tujuan**: Bot WhatsApp reminder absensi pegawai (pagi/sore) + dashboard operasi
- **Runtime**: Node.js 22 · TypeScript 5.8 (api) / 6.x (web)
- **Monorepo**: npm workspaces (`apps/*`, `packages/*`)

| Workspace | Nama paket | Stack |
|-----------|-----------|-------|
| `apps/api` | `api` | Fastify 5, Prisma 6, BullMQ 5, Baileys 7 |
| `apps/web` | `web` | TanStack Start (React 19 + Vite), Tailwind 4, `@bpsprovkaltara/design-system` 4.5.1 |
| `packages/shared` | `@new-reminder/shared` | Konstanta bersama |

Domain logic ada di `apps/api/src/domain/` (symlink `src/` → dir ini). Web static di-serve oleh role `web` (lihat `WEB_DASHBOARD_STATIC_DIR`).

## Prasyarat Install

Design system di-host di GitHub Packages. `.npmrc` butuh token — tanpa ini `npm install` **gagal**:

```bash
export GITHUB_TOKEN=<token dengan scope read:packages>
npm install   # postinstall menjalankan prisma generate
```

## Arsitektur Sistem

Satu binary, empat role via `REMINDER_ROLE` (`apps/api/src/main.ts` → `resolveRole()`):

| Role | Deskripsi | Port (docker) |
|------|-----------|---------------|
| `all` | Monolith — web + scheduler + worker | — |
| `scheduler` | Enqueue cron + health | 3000 |
| `worker` | Baileys + konsumer BullMQ | 3001 |
| `web` | REST API Fastify (`/api/v1/*`) + serve SPA | 3002 |

**Alur reminder**: Scheduler → BullMQ (Redis) → Worker → Baileys → WhatsApp → `handleMessage` → Postgres (Prisma).

## Perintah

```bash
# Dev
npm run dev              # monolith REMINDER_ROLE=all (watch)
npm run dev:api          # role=web (watch, :3000)
npm run dev:web          # TanStack Start UI (:5173, proxy /api → :3000)
npm run dev:stack        # api + web bersamaan

# Build
npm run build            # build -w api (tsc) + build -w web (vite)

# Produksi (per role)
npm run start:scheduler  # / start:worker / start:web / start (all)

# Database
npx prisma migrate deploy      # apply migrasi
npx prisma generate            # regen client (juga jalan di postinstall)

# Skrip domain
npm run users:import                                   # import pegawai dari CSV
npm run web:bootstrap-admin -- <email> '<password>'    # buat admin pertama
```

## Kualitas & Test

| Area | Perintah | Isi |
|------|----------|-----|
| Lint api | `npm run lint -w api` | `tsc --noEmit` (type-check) |
| Lint/format web | `npm run lint -w web` · `npm run typecheck -w web` · `npm run check -w web` | eslint · tsc · prettier |
| Test (root) | `npm test` · `npm run test:integration` | `node --import tsx --test` atas `test/{,unit/,integration/}*` |
| Test web | `npm run test -w web` | vitest (jsdom + testing-library) |

- Bug fix MUST mulai dari test yang gagal & reproducible di framework yang relevan, lalu perbaiki. Refactor MUST menjaga perilaku teramati — verifikasi sebelum & sesudah.
- Logika non-trivial (branch/loop/parser/jalur uang/keamanan) MUST meninggalkan minimal satu check runnable.

## Konfigurasi (env)

Semua env di `.env.example` — pakai sebagai referensi kanonik. Kunci penting:

| Var | Fungsi |
|-----|--------|
| `DATABASE_URL` · `REDIS_URL` | Postgres + Redis (wajib) |
| `REMINDER_ROLE` | `all` \| `scheduler` \| `worker` \| `web` |
| `PRIMARY_ADMIN` · `BOT_PHONE` · `BAILEYS_SESSION_ID` | WhatsApp/admin |
| `WEB_JWT_ACCESS_SECRET` · `WEB_JWT_REFRESH_SECRET` | Auth dashboard — MUST ≥ 32 char di produksi |
| `NOTIFY_WEBHOOK_SECRET` · `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS` | HMAC callback + SSRF guard |
| `THROTTLE_*` · `OUTBOUND_*` | Rate/throttle kirim WhatsApp (warm-up pasca-463) |

## Konvensi

- **Data**: akses DB HANYA lewat Prisma (`prisma/schema.prisma`). Perubahan skema MUST via migrasi (`prisma/migrations/`) — JANGAN edit DB manual atau ubah migrasi yang sudah rilis.
- **API**: REST di bawah prefix `/api/v1/*`; health `/livez`, `/readyz`, `/metrics` (Prometheus). Auth admin JWT (argon2 hash), integrasi eksternal via API key scope (`nrk_...`).
- **Keamanan**: JANGAN longgarkan validasi di trust boundary, SSRF guard webhook, verifikasi HMAC, atau secret handling. JANGAN commit secret/token.

## Prinsip Kerja (WAJIB)

- **Pikir dulu**: nyatakan asumsi material sebelum implement; angkat ambiguitas/tradeoff, jangan pilih diam-diam. Berhenti & tanya bila ambiguitas mempengaruhi korektnes. JANGAN mengarang konteks yang hilang.
- **Simplicity first**: implement solusi minimum yang memenuhi permintaan. TIDAK ada fitur tak diminta, abstraksi spekulatif, config untuk nilai yang tak pernah berubah, atau penanganan skenario yang mustahil di bawah constraint terverifikasi.
- **Surgical changes**: ubah HANYA file/baris yang diperlukan; jaga arsitektur, konvensi, gaya. JANGAN refactor/rename/reformat tak terkait — laporkan terpisah. Setiap baris berubah MUST bisa dilacak ke outcome yang diminta.
- **Goal-driven**: terjemahkan tugas ke kriteria terverifikasi (`[Langkah] → verify: [check]`), iterasi sampai lolos atau blocker konkret teridentifikasi.

## Definition of Done

1. `npm run lint -w api` hijau; web: `typecheck` + `lint` + `test` bila tersentuh
2. `npm run build -w api` dan `npm run build -w web` sukses
3. Health `/readyz` + `/livez` OK per role terdampak
4. `CHANGELOG.md` di-update untuk perubahan fungsional
