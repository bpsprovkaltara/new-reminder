# Testing

Standar workspace ada di `TESTING.md` (§2–§5). Dokumen ini mencatat penerapannya di new-reminder.

## Lane dan perintah

Suite API memakai Vitest 4 di Bun (`bun --bun`, ADR 0001 workspace) dengan satu config di root, `vitest.config.ts`, dan dua project. Web punya config sendiri (`apps/web/vitest.config.ts`, jsdom).

| Script | Isi |
|---|---|
| `bun run test:unit` | Project `unit`: `test/unit/**`. Tanpa DB dan Redis |
| `bun run test:integration` | Project `integration`: `test/integration/**`, DB dan Redis uji worktree |
| `bun run test` | Kedua project API, lalu `test` web |
| `bun run test:coverage` | Kedua project API dengan coverage istanbul, lalu `test:coverage` web |

Satu file: `bun --bun vitest run --project unit test/unit/<file>.test.ts`.

- **Unit.** setupFiles `test/support/unit-env.ts` mengarahkan `DATABASE_URL` dan `REDIS_URL` ke port tertutup, sehingga test DB/Redis yang salah taruh di `unit` gagal, bukan hijau. File berjalan paralel.
- **Integration.** globalSetup `test/support/global-setup.ts` menyiapkan DB sekali per run dan gagal tanpa `TEST_DATABASE_URL` (tidak di-skip). setupFiles `test/support/test-env.ts` mengisi env DB dan Redis di setiap worker. `fileParallelism: false`, karena semua file berbagi satu DB run dan satu prefix Redis (setara `--test-concurrency=1` lama). Timeout test dan hook 30 s, karena node:test dulu tanpa batas waktu.
- **Env sebelum import.** Import ESM di-hoist; nilai env khusus satu file ditulis di `vi.hoisted(...)` agar terbaca `env.ts` saat import.
- **Port runtime.** `Bun.password` hanya ada di `apps/api/src/domain/adapters/auth/bun-password-hasher.ts` (port: `adapters/auth/port.ts`). Route auth, `web:bootstrap-admin`, dan seed memakai adapter itu. `test/unit/bun-password-hasher.test.ts` menguji adapter asli di Bun, termasuk hash argon2id lama.
- **Patch `light-my-request`.** Di Bun, `Response` milik `inject()` tidak pernah menyetel `writableEnded`, sehingga Fastify menjalankan handler route setelah hook async sudah membalas (mis. 401 dari guard). HTTP sungguhan di Bun tidak terdampak. `patches/light-my-request@6.8.0.patch` memperbaikinya; `test/unit/inject-guard-harness.test.ts` gagal bila patch tidak lagi terpasang.

## Coverage

Istanbul (`@vitest/coverage-v8` butuh `node:inspector`, yang tidak ada di Bun). `include` mencakup `apps/api/src/**` dan `packages/shared/src/**`; file khusus tipe dan barrel re-export tidak punya statement sehingga tidak muncul di laporan. Threshold global = floor baseline, hanya boleh naik, target 80.

| Metrik | Baseline | Threshold | Diukur | Tindak lanjut |
|---|---|---|---|---|
| lines | 39.29% | 39 | 2026-11-03 | [#24](https://github.com/bpsprovkaltara/new-reminder/issues/24) |
| functions | 44.24% | 44 | 2026-11-03 | [#24](https://github.com/bpsprovkaltara/new-reminder/issues/24) |
| branches | 34.62% | 34 | 2026-11-03 | [#24](https://github.com/bpsprovkaltara/new-reminder/issues/24) |
| statements | 38.86% | 38 | 2026-11-03 | [#24](https://github.com/bpsprovkaltara/new-reminder/issues/24) |

## Database dan Redis uji

| Sumber daya | Nama |
|---|---|
| Templat Postgres | `new_reminder_<slug>_tmpl_test` |
| DB run | `new_reminder_<slug>_test` |
| Redis | `TEST_REDIS_URL`, DB 1–15 (default 15) |
| Prefix key dan antrean BullMQ | `<slug>:` (mis. `<slug>:bull:reminder-outbound`) |

- Slug `main` di checkout utama, `snake(basename)` di worktree; `TEST_DB_SLUG` menimpanya.
- Nama DB harus cocok `^[a-z0-9_]+_test$` sebelum query pertama dikirim.
- Templat dibangun ulang dengan `prisma migrate deploy` hanya bila hash `prisma/migrations` berubah (disimpan sebagai komentar DB). DB run dibuat ulang setiap run dengan `CREATE DATABASE ... TEMPLATE`.
- `TEST_DATABASE_URL` menunjuk server lokal saja, tanpa nama DB dan tanpa `?host=`. Preload mengisi `DATABASE_URL_TEST` dan menimpa `DATABASE_URL`, sehingga `DATABASE_URL` dev dari `.env` tidak pernah dipakai test. `DATABASE_URL_TEST` yang diisi tangan tetap wajib lokal dan berakhiran `_test`.
- Redis uji wajib lokal; DB 0 (dev) ditolak. Preload selalu mengisi `REDIS_URL` dan `REDIS_KEY_PREFIX`, juga untuk test yang hanya memasang placeholder.
- Tanpa `TEST_DATABASE_URL`, project `integration` gagal di globalSetup; `test:unit` tetap jalan tanpa service.
- `FLUSHALL`/`FLUSHDB` dilarang. Bersihkan hanya key dengan prefix sendiri.

`REDIS_KEY_PREFIX` juga dipakai aplikasi: semua key Redis biasa dan opsi `prefix` BullMQ (`${REDIS_KEY_PREFIX}bull`). Default kosong, jadi keyspace produksi tetap `bull:` dan `reminder:`.

```bash
cp .env.test.example .env.test   # isi USER
bun run test
```

Helper hanya membaca variabel `TEST_*` dari `.env.test`. Worktree tanpa `.env.test` memakai milik checkout utama. `WEB_JWT_ACCESS_SECRET` diisi placeholder khusus test oleh setupFiles bila kosong (CI tetap mengisinya). CI memakai `postgres:16`, `redis:7`, dan `TEST_DATABASE_URL` tanpa nama DB, sehingga run CI memakai `new_reminder_main_test` dan prefix `main:`.

## Akun uji

Sumber tunggal: `prisma/test-accounts.ts`. Sandi `TEST_PASSWORD=Test1234!` (bukan rahasia).

| Email | Kegunaan |
|---|---|
| `admin@test.local` | Admin dashboard SPA |

`AdminUser` hanya punya email dan sandi: tanpa peran, status aktif, atau unit. Akun negatif `nonaktif`, `tanpaunit`, dan `pegawai2` belum bisa diwakili tanpa perubahan skema.

## E2E

```bash
bunx playwright install chromium   # sekali per mesin
bun run test:e2e
E2E_SKIP_BUILD=1 bun run test:e2e   # pakai apps/web/.output yang sudah ada
```

`playwright.config.ts` menjalankan API role `web` (yang juga menyajikan SPA) di port bebas (`reuseExistingServer: false`) dan menunggu `/readyz`. Sebelum start, `e2e/setup-db.ts` membuat ulang `new_reminder_<slug>_e2e_test` dari templat worktree dan menjalankan `prisma/seed.ts`. Lalu `bun run build:web`, kecuali `E2E_SKIP_BUILD=1`. Redis memakai `TEST_REDIS_URL` dengan prefix `<slug>_e2e:`, terpisah dari suite Vitest. `WEB_JWT_ACCESS_SECRET` acak per run; `WEB_COOKIE_SECURE=false` karena server lokal memakai HTTP.

- `e2e/auth.setup.ts` login lewat UI sekali per akun uji dan menyimpan `storageState` di `e2e/.auth/` (gitignored).
- `e2e/role-matrix.spec.ts`: `admin@test.local` membuka `/` (Ringkasan) dan `/users`. Dashboard hanya punya satu peran, jadi "halaman peran lain" diwakili pengunjung tanpa sesi: `/users` dikembalikan ke `/login?redirect=/users`. Sandi salah ditolak.

`test:e2e` berjalan lewat `scripts/browser-slot.sh`, yang mengambil satu browser slot mesin (`TESTING.md` §5e) dan langsung menjalankan perintah bila `CI` terpasang. Slot yang sedang dipakai membuat perintah menunggu, lalu keluar dengan kode 75 tanpa menyalakan browser. Di lokal, `with-browser-slot` harus ada di `PATH` (`python3 ../../setup/machine-sync.py apply --only local-bin-links`). Worker lokal diambil dari `PW_WORKERS` (anggaran mesin, default 2) dan run dibatasi `globalTimeout` 45 menit. Sub-agent tidak menjalankan lane ini; gate menjalankannya sekali. Test web di `apps/web` berjalan di jsdom, bukan browser, jadi belum ada lane `test:browser`; bila ditambahkan, scriptnya juga lewat shim ini.

Chromium headless. Trace, screenshot, dan video hanya disimpan saat gagal (`test-results/`). Job CI `e2e` memakai `postgres:16` dan `redis:7`, dan mengunggah `test-results/` serta `playwright-report/` sebagai artefak `e2e-trace` bila gagal.

## Profil lane

New-reminder adalah API Fastify dengan SPA React terpisah (`TESTING.md` §9). Bobot utama test ada di tier unit dan integration untuk API (Postgres dan Redis uji, termasuk job BullMQ). Lane browser hanya untuk smoke peran dan satu E2E tipis; komponen kritis SPA yang butuh browser sungguhan masuk ke Browser Mode, bukan ke E2E. Test baru untuk logika atau otorisasi masuk ke tier integration.

## Skill verifikasi

[verify-new-reminder](../.claude/skills/verify-new-reminder/SKILL.md) dan [peta fitur](../.claude/skills/verify-new-reminder/features/README.md) menjalankan role web terisolasi. Helper membuktikan login serta pembuatan pengguna fiktif dan membaca efeknya dari PostgreSQL uji tanpa menjalankan worker WhatsApp.

## Seed dev

```bash
bun run db:seed
```

Seed membuat atau memperbarui `admin@test.local` dengan hash Argon2id; seed ulang mengembalikan sandi. Seed menolak bila `NODE_ENV=production`, host bukan localhost/127.0.0.1/[::1] (termasuk override `?host=`), atau nama DB bukan `new_reminder`, `*_dev`, `*_test`. Admin produksi tetap lewat `web:bootstrap-admin` dengan email dan sandi eksplisit; script itu tidak lagi punya default dev.

Guard DB/Redis uji ada di `test/unit/test-db.test.ts`; guard seed di `test/unit/test-accounts.test.ts`.
