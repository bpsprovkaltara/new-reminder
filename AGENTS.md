# Panduan Agent — new-reminder

## Identitas proyek

Panduan ini berlaku untuk semua agent yang bekerja di repositori ini. Kerjakan perubahan sekecil mungkin, jaga perilaku yang tidak diminta, dan buktikan hasil dengan pemeriksaan yang relevan.

## Stack

| Teknologi | Sumber versi |
|---|---|
| Bun 1.3.14 | `packageManager`; runtime API dan image Docker |
| Fastify 5.11.0, Prisma 6.19.3, BullMQ 5.81.3, Baileys 7.0.0-rc14 | `bun.lock` |
| React 19.2.8, Vite 8.2.0 | `bun.lock` |
| PostgreSQL dan Redis | Layanan eksternal; konfigurasi Docker/operasional |

## Perintah

Jalankan dari root repositori: `bun install`. Install tidak butuh token. Komponen design system BPS adalah salinan shadcn registry (`@bps`, `https://design.kaltarastats.id/r`, ADR 0003 repo design system) di `apps/web/src/components/ui/`, `apps/web/src/components/patterns/`, `apps/web/src/hooks/use-toast.ts`, `apps/web/src/lib/utils.ts`, dan `apps/web/src/styles/bps-tokens.css`. Jangan edit salinan itu di sini: perbaiki di repo design system, lalu tarik ulang dengan `cd apps/web && bunx shadcn@4.22.1 add @bps/<item> --overwrite` dan tinjau diff `src/styles.css`. Salinan dikecualikan dari ESLint dan Prettier. Gotcha install lain ada di `bunfig.toml` (`linker = "hoisted"`) dan `package.json` (`trustedDependencies`, `patchedDependencies`) — baca sebelum mengubah dependency.

```bash
bun install

bun run dev
bun run dev:api
bun run dev:web
bun run dev:stack
bun run build
bun run build:api
bun run build:web
bun run start
bun run start:scheduler
bun run start:worker
bun run start:web
bun run prisma:generate
bun run prisma:migrate
bun run users:import
bun run web:bootstrap-admin -- <email> '<password>'
```

`bun run dev`/`start` memakai role `all`; `dev:api` memakai role `web`. `dev:web` menjalankan Vite di port 5173 dan mem-proxy `/api` serta endpoint health ke API lokal.

## Sumber kebenaran

Urutan rujukan ketika sumber berbeda:
1. Perilaku yang sedang berjalan dan kontrak di source serta test.
2. `package.json`, package workspace, config TypeScript/Vite/Vitest, `prisma/schema.prisma`, dan migrasi.
3. `.env.example` dicocokkan ke `apps/api/src/domain/config/env.ts` untuk default dan validasi.
4. `README.md` dan `docs/` untuk konteks, arsitektur, API, dan keputusan.

Jangan mengarang script, path, endpoint, model, atau fungsi.

## Struktur / Lapisan

`new-reminder` adalah bot reminder absensi WhatsApp dan dashboard operasi. Repositori memakai **Bun workspaces** (`workspaces` di `package.json`), versi Bun di-pin lewat field `packageManager`.

| Lokasi | Paket | Tanggung jawab |
| --- | --- | --- |
| `apps/api` | `api` | Fastify, Prisma, BullMQ, Baileys |
| `apps/web` | `web` | TanStack Start + React + Vite, dibangun sebagai SPA statis |
| `packages/shared` | `@new-reminder/shared` | Konstanta bersama |

PostgreSQL menyimpan state bisnis persisten melalui Prisma. Redis menopang antrean BullMQ, throttle, dan koordinasi sementara. Dashboard memakai `spa: { enabled: true }`; build statis di `apps/web/.output/public` dilayani Fastify kecuali `WEB_DASHBOARD_STATIC_DIR` menunjuk lokasi lain. **`src` di root adalah symlink ke `apps/api/src/domain`** — jangan bikin pohon implementasi kedua di root `src`, jangan ganti symlink jadi direktori. Path kanonik untuk file baru: `apps/api/src/domain/...`. Entry point proses: `apps/api/src/main.ts`.

| Role | Komponen |
| --- | --- |
| `all` | Fastify/dashboard + scheduler + Baileys dan seluruh worker |
| `scheduler` | Scheduler dan health HTTP; tidak memiliki koneksi Baileys |
| `worker` | Baileys, worker reminder, worker notifikasi, dan worker webhook |
| `web` | Fastify REST/dashboard statis; tidak menjalankan scheduler atau Baileys |

`REMINDER_ROLE` (`apps/api/src/domain/config/env.ts`) default `all`. Satu akun WhatsApp jangan dimiliki beberapa worker sekaligus. State auth Baileys disimpan via Prisma dan dibedakan `BAILEYS_SESSION_ID`; `BAILEYS_AUTH_DIR` (default `.baileys_auth`) tersisa sebagai kompatibilitas lama, bukan sumber state utama.

## Invariant dan alur

### Reminder

1. Scheduler memeriksa slot waktu, hari kerja, libur, cuti, user aktif, dan definisi reminder.
2. Scheduler membuat `ReminderDelivery` berstatus `QUEUED`, memasukkan job ke antrean BullMQ `reminder-outbound` di Redis.
3. Worker memeriksa batas SLA, status WhatsApp, completion/cuti, dan suppression ack 463 sebelum mengirim.
4. Throttle Redis memberi jarak per nomor; gate outbound Baileys mengatur laju global.
5. Baileys mengirim pesan; PostgreSQL diperbarui ke `SENT`, `FAILED`, `SKIPPED`, atau `EXPIRED`.
6. Balasan masuk diproses controller WhatsApp, dicatat via Prisma, menghentikan follow-up terkait, dan dapat membuka suppression reach-out.

Follow-up memakai interval Fibonacci dari `defaults.FIBONACCI_INTERVALS` (`[5,8,13,21,34,55,89,144,233,377]`), bukan interval linear. Job yang melewati `REMINDER_SLA_MINUTES`/`NOTIFY_SLA_MINUTES` harus berakhir `EXPIRED` tanpa dikirim telat.

### Notifikasi dan rekonsiliasi ack 463

`POST /api/v1/notifications` menyimpan notifikasi; worker mengirimnya asinkron via antrean `notification-outbound`. Mapping sementara message ID WhatsApp ke notification ID disimpan di Redis. Saat Baileys menerima ack error 463: blokir outreach ke nomor itu selama `REACHOUT_BLOCK_TTL_MS`; mapping message ID dikonsumsi sekali pakai; notifikasi `SENT` direkonsiliasi jadi `FAILED`; callback kegagalan dijadwalkan bila `callbackUrl` tersedia. Pesan masuk dari nomor tersebut membuka blokir. Jangan hapus mapping, suppression, idempotensi, status terminal, SLA, atau langkah rekonsiliasi demi menyederhanakan flow.

### Implementasi

- Akses database melalui Prisma/repository/facade yang sudah ada; perubahan skema butuh migrasi baru, jangan edit migrasi yang sudah diterapkan.
- State bisnis penting di PostgreSQL, bukan `Map`/timer proses.
- Pertahankan idempotency key, BullMQ job ID, dan transisi status untuk mencegah pengiriman ganda.
- Pertahankan pemisahan role: `web` tidak boleh diam-diam memulai Baileys/scheduler; `scheduler` tidak boleh memiliki sesi WhatsApp.
- Semua I/O eksternal wajib error handling, timeout/retry terbatas, dan logging teredaksi.
- Gunakan objek baru dan update immutable; hindari mutasi lintas modul serta singleton state baru tanpa kebutuhan terverifikasi.
- Route baru mengikuti prefix `/api/v1`, auth hook, schema validation, rate limit, dan audit untuk mutasi administratif.
- Route UI file-based di `apps/web/src/routes`; `routeTree.gen.ts` adalah hasil generator, bukan tempat edit manual.

## Keamanan

- REST aplikasi di bawah `/api/v1`; health/observability di `/livez`, `/readyz`, `/health`, `/metrics`.
- Dashboard admin memakai cookie JWT access/refresh; mutasi wajib CSRF double-submit; refresh token berotasi disimpan sebagai hash.
- Integrasi server-to-server memakai API key via bearer atau `X-Api-Key`, hormati scope `read`/`write`.
- Webhook status ditandatangani HMAC-SHA256 atas raw JSON body dengan `NOTIFY_WEBHOOK_SECRET`; ubah serialisasi body atau header `X-Signature` = perubahan kontrak.
- Callback URL wajib lewat SSRF guard di dua titik: saat request diterima dan saat worker mengirim. Larang userinfo, protokol non-HTTP(S), redirect otomatis, loopback, IP private/link-local/metadata, dan DNS yang diblokir. `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS=true` hanya keputusan operator eksplisit.
- Rate limit dan throttle di Redis, bukan state proses lokal.
- Validasi semua input di trust boundary; query Prisma, jangan rangkai SQL dari input.
- Jangan log body WhatsApp, token, password, cookie, API key, pairing code, atau PII yang tidak perlu.
- Jangan hardcode atau commit secret/`.env`/credential/session; secret JWT access >=32 karakter. Refresh memakai token acak berotasi yang disimpan sebagai hash, bukan JWT secret kedua.

## Cara kerja

- Cari sempit dulu (grep/search) sebelum membaca file utuh.
- Untuk tugas kompleks, nyatakan rencana singkat dan kriteria verifikasi sebelum mengedit.
- Edit terarah; jaga perubahan user/agent lain; jangan cleanup atau refactor di luar permintaan.
- Jangan mengandalkan ingatan model untuk API framework — cocokkan ke versi di manifest/lockfile, rujuk dokumentasi resmi Fastify, Prisma, BullMQ, Baileys, TanStack Start/Router, Vite, Vitest, dan React.
- Dokumentasi repo menjelaskan intent, tetapi source dan test yang membuktikan implementasi; kutip path/fungsi nyata dan tandai inferensi.
- Jangan menjalankan layanan, migrasi, atau test integrasi terhadap data produksi.
- Tinjau diff file yang disentuh sebelum selesai.

### Workflow lintas-agent

- Baca `../../WORKFLOW.md` sebelum memulai perubahan.
- Untuk detail mode/scope dan quality gate, buka `../../PLAYBOOKS.md` bila relevan.
- Berlaku sama di Claude Code dan OpenCode — keduanya membaca file ini dan
  skill di `.claude/skills/`. Jangan menganggap capability tool tersedia tanpa
  memeriksa runtime aktif.
- OpenCode tidak memuat `../../WORKFLOW.md` otomatis; baca sendiri saat memulai.

## Verifikasi

| Perubahan | Pemeriksaan minimum |
| --- | --- |
| Domain/API umum | `bun run --cwd apps/api lint` lalu test terkait |
| Unit root/API | `bun run test:unit` (satu file: `bun --bun vitest run --project unit test/unit/<file>.test.ts`) |
| Seluruh suite | `bun run test` (API unit + integration, lalu web) |
| Coverage | `bun run test:coverage` |
| Integrasi Prisma/Fastify | `bun run test:integration` dengan `TEST_DATABASE_URL`; DB, Redis, dan prefix antrean per worktree ([testing](docs/testing.md)) |
| Dashboard SPA/auth | `bun run test:e2e` (smoke Playwright headless) |
| Web React/TanStack | `bun run --cwd apps/web typecheck`, `bun run --cwd apps/web lint`, `bun run --cwd apps/web test` |
| Coverage web | `bun run --cwd apps/web test:coverage` |
| Build API saja | `bun run --cwd apps/api build` |
| Build dashboard saja | `bun run --cwd apps/web build` |
| Dokumentasi saja | periksa link/path/perintah yang disentuh dan `git diff --check` |
| Sebelum PR | `bun run check` (CI menjalankan yang sama dengan Postgres/Redis) |

Script `lint` di `apps/api` menjalankan `tsc --noEmit`, bukan eslint. Suite API memakai Vitest di Bun (`bun --bun`, `vitest.config.ts` root) dengan project `unit` (`test/unit/`) dan `integration` (`test/integration/`); test di `apps/web/src/**/*.test.{ts,tsx}` jalan lewat Vitest/jsdom (`apps/web/vitest.config.ts`). Coverage API memakai istanbul dengan threshold ratchet global (baseline di [testing](docs/testing.md)); threshold 80% di `apps/web/vitest.config.ts` hanya berlaku pada file yang terdaftar di sana. Jangan mengklaim coverage lulus jika tidak benar-benar diukur.

## Definition of Done

1. Requirement dapat dipetakan ke diff yang fokus; tidak ada refactor/reformat di luar scope.
2. Source, schema/migrasi, `.env.example`, API docs, dan changelog diselaraskan **jika** kontraknya berubah.
3. Auth, CSRF, HMAC, SSRF guard, rate limit, throttle, SLA, idempotensi, dan rekonsiliasi tetap utuh atau memiliki test untuk perubahan yang disengaja.
4. Test terfokus lulus, lalu typecheck/lint/build/test workspace relevan dijalankan sesuai matriks; check yang tidak dapat dijalankan dilaporkan apa adanya.
5. Kode baru/berubah menargetkan coverage >=80% tanpa mengklaim gate yang tidak ada.
6. Diff sudah ditinjau, `git diff --check` bersih, tidak ada secret atau artefak tak sengaja, dan dokumentasi/perintah tetap akurat.

## Rujukan

`PRODUCT.md`, `DESIGN.md`, `docs/architecture.md`, `docs/api.md`, `docs/database.md`, `docs/development.md`, `docs/migrations.md`, `docs/operations.md`, `docs/notification-integration-guide.md`, `docs/adr/`.

<!-- SKILL-ROUTING:START -->
## Skills

Skill stack repo ini ada di `.claude/skills/` (tidak ikut clone; pakai hanya
jika terpasang), kecuali `api-design` dan `backend-patterns` yang global.
Tabel berikut trigger khusus repo.

| Skill | Kondisi Pemicu (Trigger) |
|---|---|
| `tanstack-query` | Buka saat memakai server state TanStack Query di `apps/web/` |
| `api-design` | Buka saat merancang atau memperbarui kontrak REST endpoint `/api/v1/` baru |
| `backend-patterns` | Buka sebelum merancang queue/worker BullMQ, flow rekonsiliasi, caching Redis, atau arsitektur modular backend |
| `fastify-best-practices` | Buka saat membuat/mengubah plugin Fastify, hook siklus request, schema validation, atau error handler |
| `prisma-cli` | Buka sebelum menjalankan command migrasi, seeding, db push, atau generate Prisma |
| `prisma-client-api` | Buka sebelum menulis query Prisma apa pun yang menyentuh relasi, `$transaction`, atau tipe hasil — jangan menjawab dari ingatan |
| `vercel-react-best-practices` | Buka saat mengoptimalkan performa komponen React di `apps/web/`: re-render, waterfall data fetching, atau bundle size |
| `vercel-composition-patterns` | Buka saat merancang API komponen React di `apps/web/` yang mulai penuh prop boolean, atau memecah komponen menjadi compound component |

Skill `apps/web/` UI SPA Vite/TanStack Start: `tanstack-query`,
`vercel-composition-patterns`, `vercel-react-best-practices`.


Impeccable `init`/`document` tersedia sebagai skill global untuk PRODUCT/DESIGN; tidak dipasang sebagai skill lokal repo.
<!-- SKILL-ROUTING:END -->
