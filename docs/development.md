# Pengembangan new-reminder

## Prasyarat

| Tool | Sumber versi / kebutuhan |
|---|---|
| Bun | packageManager root: 1.3.14; runtime API dan image Docker |
| Node.js | 22 (`.nvmrc`, engines); tooling E2E saja. Test API memakai Vitest di Bun |
| TypeScript/framework | bun.lock |
| PostgreSQL/Redis | Layanan lokal/test terpisah; jangan memakai produksi |
| GitHub Packages | Token read:packages untuk paket private design system |

Periksa bun --version dan node --version. Token GitHub Packages tidak ditulis ke `.npmrc` repo; ikuti komentar di `.npmrc` (CI menambah `_authToken` hanya di runner). Bila memakai gh, autentikasi read:packages dilakukan operator sebelum instalasi; jangan menulis token ke repo/log.

## Setup lokal

Dari root checkout, siapkan PostgreSQL/Redis lokal dahulu: compose repo ini tidak menyediakan service postgres/redis.

```bash
bun install
cp .env.example .env
# Isi DATABASE_URL, REDIS_URL, PRIMARY_ADMIN dan WEB_JWT_ACCESS_SECRET
bun run prisma:migrate
bun run prisma:generate
bun run web:bootstrap-admin -- <email> '<password>'
bun run dev
```

Role all membuka WhatsApp untuk pairing awal. Untuk mengembangkan dashboard tanpa koneksi bot, jalankan bun run dev:api dan bun run dev:web di dua terminal, atau bun run dev:stack.

## Environment

Config authoritative apps/api/src/domain/config/env.ts; template .env.example. Semua role berbagi DB/Redis yang sama. JWT hanya WEB_JWT_ACCESS_SECRET (>=32 karakter); refresh adalah token acak/hash berotasi. WEB_JWT_REFRESH_SECRET pada template Docker lama diabaikan implementasi, bukan secret kedua yang harus dibuat.

Baca bunfig.toml dan package.json sebelum mengubah dependency: `linker = "hoisted"`, `trustedDependencies` dan `patchedDependencies` adalah konfigurasi nyata. Versi resolved ada di bun.lock.

## Scripts

| Perintah root | Fungsi |
|---|---|
| bun run dev / dev:api / dev:web / dev:stack | All, API role web, Vite atau keduanya |
| bun run build / build:api / build:web | Build dua paket atau salah satu |
| bun run start / start:scheduler / start:worker / start:web | Proses dari build API |
| bun run lint | tsc --noEmit pada API |
| bun run test / test:unit / test:integration / test:coverage | Vitest di Bun (project `unit`, `integration`); `test` dan `test:coverage` juga menjalankan web |
| bun run prisma:generate / prisma:migrate | Client/schema existing |
| bun run users:import -- path.csv | CSV pegawai lokal |
| bun run web:bootstrap-admin -- email password | Bootstrap admin produksi (email dan sandi wajib) |
| bun run db:seed | Akun uji `admin@test.local` / `Test1234!` ke DB lokal |
| bun run test:e2e | Playwright: smoke dashboard headless ([testing](testing.md#e2e)) |

Frontend: bun run --cwd apps/web typecheck/lint/test/test:coverage/build. API: bun run --cwd apps/api build/lint/start:dev. postinstall menjalankan Prisma generate; package shared tidak mempunyai build/test script sendiri.

## Branching dan commit

Konvensi branch/commit khusus: diisi operator — belum ditetapkan. Agent menjaga WIP dan tidak commit/push/merge tanpa permintaan eksplisit; workflow workspace tetap berlaku.

## Alur menambah fitur

1. Baca AGENTS/source/caller dan tentukan kontrak/test.
2. Perubahan data melalui schema+SQL migration/repository/facade; jangan menambah implementasi pada root src.
3. Business logic di domain services/modules, route Fastify tipis pada web/routes.
4. Gunakan guard read/write, CSRF untuk mutasi cookie, schema body/response dan mapper camelCase.
5. Tambahkan query hooks/UI bila perlu; route tree dihasilkan Vite/TanStack.
6. Perbarui API/config/domain docs dan jalankan checks terkait.

### Commands WhatsApp dan pagination

Handler commands berada di apps/api/src/domain/interfaces/whatsapp/message.controller.ts. Tambahkan handler/service/repository dan help response serta test yang relevan.

Reminder/tim memakai client slice untuk katalog kecil (PAGE_SIZE 10); pengguna memakai take/skip 50, delivery memakai take/cursor 50. Jangan menyeragamkan paging tanpa mempertimbangkan volume.

## Konvensi kode

TypeScript bertipe, routes berschema, parameter database melalui Prisma. Jangan log PII, body WhatsApp, credential atau pairing. Frontend memakai [DESIGN](../DESIGN.md), komponen design-system dan server state TanStack Query.

## Testing

Unit di test/unit tanpa DB dan Redis (URL keduanya menunjuk port tertutup); test yang butuh Postgres atau Redis ada di test/integration. Jangan menjalankan suite terhadap produksi.

```bash
bun --bun vitest run --project unit test/unit/<file>.test.ts
bun run --cwd apps/api lint
bun run test:unit
bun run test:integration
bun run test
bun run test:coverage
bun run --cwd apps/web typecheck
bun run --cwd apps/web lint
bun run --cwd apps/web test
bun run --cwd apps/web test:coverage
```

Project `integration` menyiapkan DB `new_reminder_<slug>_test` dari `TEST_DATABASE_URL` di globalSetup, lalu setupFiles `test/support/test-env.ts` mengisi `DATABASE_URL_TEST`, Redis uji (DB 1–15) dan prefix antrean per worktree. Tanpa `TEST_DATABASE_URL` project integration gagal, tidak di-skip. Mode lama `RUN_INTEGRATION_TESTS=1` (memakai `DATABASE_URL` dev) dihapus. Rincian dan akun uji di [testing](testing.md).

Vitest/jsdom frontend memakai config sendiri (`apps/web/vitest.config.ts`). Threshold 80% hanya untuk file yang terdaftar di vitest.config.ts; bukan gate coverage global seluruh repo.

## Debugging

- Pino JSON dapat dipipe ke pino-pretty; filter nama child logger tanpa mencetak body sensitif.
- WhatsApp terputus: periksa readiness/worker/sessionId dan [playbook](operations.md). Re-link menghapus state database sesi tertentu hanya sebagai tindakan operator; jangan hapus auth-dir/volume pada rebuild.
- Queue menumpuk: cek worker/Redis/throttle/SLA dan status persisten, bukan menghapus antrean secara membabi buta.
- Simulasi waktu tersedia di apps/api/src/domain/config/time.ts; contoh bun run dev -- --date 2026-05-05 --time 07:24 --day 1 --speed 60. Percepatan tick hanya untuk lingkungan uji.
- Login gagal: periksa satu access secret, cookie secure/proxy, CSRF dan admin bootstrap.

## Kontribusi

Diff fokus, test sesuai kontrak, source/schema/env/docs selaras, secret/artefak tidak ikut, git diff --check bersih. Review wajib menilai HMAC/SSRF/CSRF/throttle/idempotensi/SLA/rekonsiliasi serta WIP. Laporkan check yang tidak dijalankan.
