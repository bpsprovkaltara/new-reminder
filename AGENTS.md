# Panduan Agen — new-reminder

Panduan ini berlaku untuk seluruh repositori. Kerjakan perubahan sekecil mungkin, jaga perilaku yang tidak diminta, dan buktikan hasil dengan pemeriksaan yang relevan.

## Gambaran Proyek

`new-reminder` adalah bot reminder absensi WhatsApp dan dashboard operasi. Repositori memakai **pnpm workspaces** (dipin via Corepack field `packageManager`):

| Lokasi | Paket | Tanggung jawab |
| --- | --- | --- |
| `apps/api` | `api` | Node.js/TypeScript, Fastify, Prisma, BullMQ, Baileys |
| `apps/web` | `web` | TanStack Start + React + Vite, dibangun sebagai SPA statis |
| `packages/shared` | `@new-reminder/shared` | Konstanta bersama |

PostgreSQL adalah penyimpanan persisten melalui Prisma. Redis menopang antrean BullMQ, throttle, dan state operasional sementara. Dashboard TanStack Start memakai `spa: { enabled: true }`; hasil build statis berada di `apps/web/.output/public` dan dilayani Fastify, kecuali `WEB_DASHBOARD_STATIC_DIR` mengarah ke lokasi lain.

Kode domain API yang sebenarnya berada di `apps/api/src/domain/`. Path root `src` adalah **symlink** ke direktori itu (`src -> apps/api/src/domain`) untuk kompatibilitas path lama. Jangan membuat pohon implementasi kedua di root `src`, jangan mengganti symlink dengan direktori, dan gunakan path kanonik `apps/api/src/domain/...` untuk file baru serta dokumentasi baru. Entry point proses adalah `apps/api/src/main.ts`.

## Sumber Kebenaran

Urutan rujukan ketika sumber berbeda:

1. Perilaku yang sedang berjalan dan kontrak di source serta test.
2. `package.json`, package workspace, config TypeScript/Vite/Vitest, `prisma/schema.prisma`, dan migrasi.
3. `.env.example` untuk inventaris konfigurasi; cocokkan default dan validasinya dengan `apps/api/src/domain/config/env.ts`.
4. `README.md`, `SECURITY.md`, `CHANGELOG.md`, dan `docs/` untuk konteks, runbook, API, dan keputusan.
5. `graphify-out/` adalah artefak turunan untuk navigasi, bukan pengganti source.

Jangan mengarang script, path, endpoint, model, atau fungsi. Dokumentasi lama dapat tertinggal dari implementasi; bila ada konflik, verifikasi source lalu perbarui dokumentasi yang memang termasuk scope.

## Arsitektur dan Role

`REMINDER_ROLE` dibaca di `apps/api/src/domain/config/env.ts`, lalu `apps/api/src/main.ts` menentukan komponen yang dinyalakan:

| Role | Komponen |
| --- | --- |
| `all` | Fastify/dashboard + scheduler + Baileys dan seluruh worker |
| `scheduler` | Scheduler dan health HTTP; tidak memiliki koneksi Baileys |
| `worker` | Baileys, worker reminder, worker notifikasi, dan worker webhook |
| `web` | Fastify REST/dashboard statis; tidak menjalankan scheduler atau Baileys |

Semua role terhubung ke PostgreSQL dan Redis. `scheduler` dan role tanpa dashboard hanya mendaftarkan route health; `web`/`all` membangun aplikasi Fastify lengkap. Satu akun WhatsApp jangan dimiliki beberapa proses worker secara bersamaan. State autentikasi Baileys saat ini disimpan melalui Prisma dan dibedakan oleh `BAILEYS_SESSION_ID`; `BAILEYS_AUTH_DIR` tersisa sebagai konfigurasi kompatibilitas lama, bukan sumber state autentikasi utama.

### Alur reminder

1. Scheduler memeriksa slot waktu, hari kerja, libur, cuti, user aktif, dan definisi reminder.
2. Scheduler membuat `ReminderDelivery` berstatus `QUEUED`, lalu memasukkan job initial/follow-up ke antrean BullMQ `reminder-outbound` di Redis.
3. Worker memeriksa batas SLA, status WhatsApp, completion/cuti, dan suppression ack 463 sebelum mengirim.
4. Throttle Redis memberi jarak per nomor; gate outbound Baileys juga mengatur laju global.
5. Baileys mengirim pesan. PostgreSQL diperbarui ke `SENT`, `FAILED`, `SKIPPED`, atau `EXPIRED`.
6. Balasan masuk diproses controller WhatsApp, dicatat melalui Prisma, menghentikan follow-up terkait, dan dapat membuka suppression reach-out.

Follow-up menggunakan interval Fibonacci dari `defaults.FIBONACCI_INTERVALS`, bukan interval linear. Job yang melewati `REMINDER_SLA_MINUTES` atau `NOTIFY_SLA_MINUTES` harus berakhir `EXPIRED` tanpa dikirim terlambat.

### Alur notifikasi dan rekonsiliasi

`POST /api/v1/notifications` menyimpan notifikasi, lalu worker mengirimnya secara asinkron melalui `notification-outbound`. Mapping sementara message ID WhatsApp ke notification ID disimpan di Redis. Jika Baileys kemudian menerima ack error 463, handler:

- memblokir outreach ke nomor itu selama `REACHOUT_BLOCK_TTL_MS`;
- mengonsumsi mapping message ID satu kali;
- merekonsiliasi notifikasi yang semula `SENT` menjadi `FAILED`;
- menjadwalkan callback kegagalan bila `callbackUrl` tersedia.

Pesan masuk dari nomor tersebut membuka blokir reach-out. Jangan menghapus mapping, suppression, idempotensi job, status terminal, SLA, atau langkah rekonsiliasi demi menyederhanakan flow.

## Kontrak API dan Keamanan

- REST aplikasi berada di bawah `/api/v1`. Health/observability berada di `/livez`, `/readyz`, `/health`, dan `/metrics`.
- Dashboard admin memakai cookie JWT access/refresh. Mutasi dengan cookie admin wajib melewati CSRF double-submit. Refresh token berotasi dan disimpan sebagai hash.
- Integrasi server-to-server memakai API key melalui bearer atau `X-Api-Key`; hormati scope `read`/`write`. Jangan memperlakukan API key sebagai cookie dan jangan menonaktifkan auth hook route.
- Webhook status ditandatangani HMAC-SHA256 atas raw JSON body dengan `NOTIFY_WEBHOOK_SECRET`. Perubahan serialisasi body dan header `X-Signature` adalah perubahan kontrak.
- Callback URL harus melewati SSRF guard saat request diterima **dan** saat worker mengirim. Jangan izinkan userinfo, protokol selain HTTP(S), redirect otomatis, loopback, private/link-local/metadata IP, atau hasil DNS yang diblokir. `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS=true` hanya untuk keputusan operator yang eksplisit.
- Rate limit global Fastify dan rate limit login memakai Redis. Pesan WhatsApp masuk dibatasi per nomor; throttle outbound per nomor juga berada di Redis. Jangan menggantinya dengan state proses lokal.
- Validasi semua input pada trust boundary. Gunakan query Prisma, jangan merangkai SQL dari input. Jangan log body WhatsApp, token, password, cookie, API key, pairing code, atau PII yang tidak perlu.
- Jangan hardcode atau commit secret, `.env`, credential, atau session. Secret JWT produksi masing-masing minimal 32 karakter dan harus berbeda.

## Invariant Implementasi

- Akses database melalui Prisma/repository/facade yang sudah ada. Perubahan skema membutuhkan migrasi baru; jangan edit migrasi yang sudah diterapkan.
- PostgreSQL menyimpan state bisnis penting. Redis menyimpan antrean dan koordinasi yang memang dirancang dapat dipulihkan; jangan memindahkan state penting ke `Map` atau timer proses.
- Pertahankan idempotency key, BullMQ job ID, transaksi/claim, dan transisi status untuk mencegah pengiriman ganda.
- Pertahankan pemisahan role. Kode `web` tidak boleh diam-diam memulai Baileys/scheduler; kode `scheduler` tidak boleh menjadi pemilik sesi WhatsApp.
- Semua I/O eksternal harus memiliki penanganan error, timeout/retry yang terbatas, dan logging yang sudah diredaksi.
- Gunakan objek baru dan update immutable pada kode aplikasi. Hindari mutasi lintas modul serta singleton state baru tanpa kebutuhan terverifikasi.
- Route baru mengikuti prefix `/api/v1`, auth hook, schema validation, format error yang ada, rate limit, dan audit untuk mutasi administratif.
- Route UI tetap file-based di `apps/web/src/routes`; `routeTree.gen.ts` adalah hasil generator, bukan tempat edit manual.

## Perintah Terverifikasi

Jalankan dari root repositori. Instalasi memakai pnpm (Corepack mengaktifkan versi dari field `packageManager`). Paket privat `@bpsprovkaltara` diambil dari GitHub Packages; pnpm **tidak** mengekspansi `${GITHUB_TOKEN}` di `.npmrc` project-level, jadi token harus ada di `~/.npmrc` user-level (`//npm.pkg.github.com/:_authToken=${GITHUB_TOKEN}` dengan scope `read:packages`). Bila memakai token `gh` CLI, cukup sekali: `gh auth refresh -h github.com -s read:packages`.

```bash
pnpm install

pnpm dev
pnpm dev:api
pnpm dev:web
pnpm dev:stack

pnpm build
pnpm build:api
pnpm build:web

pnpm start
pnpm start:scheduler
pnpm start:worker
pnpm start:web

pnpm prisma:generate
pnpm prisma:migrate
pnpm users:import
pnpm web:bootstrap-admin -- <email> '<password>'
```

`pnpm dev`/`start` memakai role `all`; `dev:api` memakai role `web`. `dev:web` menjalankan Vite pada port 5173 dan mem-proxy `/api` serta endpoint health ke API lokal.

## Matriks Kualitas dan Test

Root API dan workspace web memakai runner berbeda. Jangan menukar opsi keduanya.

| Perubahan | Pemeriksaan minimum |
| --- | --- |
| Domain/API umum | `pnpm --filter api run lint` lalu test Node terkait |
| Unit root/API | `node --import tsx --test test/unit/<file>.test.ts` |
| Seluruh suite root | `pnpm test` |
| Integrasi Prisma/Fastify | `pnpm test:integration` dengan PostgreSQL/Redis test yang aman |
| Web React/TanStack | `pnpm --filter web run typecheck`, `pnpm --filter web run lint`, `pnpm --filter web run test` |
| Coverage web | `pnpm --filter web run test:coverage` |
| Build API saja | `pnpm --filter api run build` |
| Build dashboard saja | `pnpm --filter web run build` |
| Dokumentasi saja | periksa link/path/perintah yang disentuh dan `git diff --check` |

`pnpm test` adalah Node built-in test runner melalui `node --import tsx --test` untuk `test/`, `test/unit/`, dan `test/integration/`. Test di `apps/web/src/**/*.test.{ts,tsx}` dijalankan oleh Vitest/jsdom melalui workspace web.

Untuk bug, tulis reproduksi gagal terlebih dahulu bila praktis, implementasikan perbaikan minimum, lalu jalankan test terfokus dan pemeriksaan area. Targetkan **>=80% line, branch, function, dan statement coverage untuk kode baru/berubah**. Ini target kualitas perubahan, bukan klaim bahwa root memiliki gate coverage global. Konfigurasi Vitest saat ini hanya menegakkan threshold 80% pada file yang tercantum di `apps/web/vitest.config.ts`; jangan menyatakan coverage lulus jika tidak benar-benar diukur. Bila coverage tidak dapat diukur, dokumentasikan test yang dijalankan dan gap-nya.

## Alur Kerja Codex

- Awali dengan `rtk rg --files` dan `rtk rg -n` untuk menemukan source of truth; baca file terkait sebelum mengedit.
- Prefix **setiap perintah shell** dengan `rtk`, termasuk `rtk git ...`, `rtk pnpm ...`, dan pemeriksaan diff. Gunakan `rtk proxy <cmd>` hanya bila filter RTK menghalangi pemeriksaan yang diperlukan.
- Gunakan `apply_patch` untuk edit manual. Pertahankan perubahan user/agent lain dan jangan memformat file yang tidak terkait.
- Nyatakan asumsi material, batasi scope, dan pilih verifikasi paling kecil yang dapat membuktikan hasil. Jangan menjalankan layanan, migrasi, atau test integrasi terhadap data produksi.
- Tinjau `rtk git status --short` dan diff file yang disentuh sebelum selesai.
- Jangan menjalankan operasi destruktif (`rm -rf`, reset keras, drop/truncate database, hapus volume, overwrite credential) tanpa instruksi eksplisit dan target yang sudah diverifikasi.
- Jangan membuat commit, push, merge, PR, rilis, atau perubahan resource eksternal kecuali user secara eksplisit memintanya.

## Definition of Done

Sebuah perubahan selesai hanya jika:

1. Requirement dapat dipetakan ke diff yang fokus; tidak ada refactor/reformat di luar scope.
2. Source, schema/migrasi, `.env.example`, API docs, dan changelog diselaraskan **jika** kontraknya berubah.
3. Auth, CSRF, HMAC, SSRF guard, rate limit, throttle, SLA, idempotensi, dan rekonsiliasi tetap utuh atau memiliki test untuk perubahan yang disengaja.
4. Test terfokus lulus, lalu typecheck/lint/build/test workspace relevan dijalankan sesuai matriks; check yang tidak dapat dijalankan dilaporkan apa adanya.
5. Kode baru/berubah menargetkan coverage >=80% tanpa mengklaim gate yang tidak ada.
6. Diff sudah ditinjau, `git diff --check` bersih, tidak ada secret atau artefak tak sengaja, dan dokumentasi/perintah tetap akurat.

## Graphify

Repositori memiliki knowledge graph turunan di `graphify-out/`.

- Sebelum menjawab pertanyaan arsitektur/codebase, baca `graphify-out/GRAPH_REPORT.md` untuk god nodes dan komunitas; bila `graphify-out/wiki/index.md` tersedia, gunakan sebagai indeks.
- Validasi setiap temuan graph terhadap source karena report dapat tertinggal atau memuat inferensi.
- Setelah mengubah **file kode** dalam sesi, perbarui graph dari root dengan:

```bash
rtk python3 -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"
```

Perubahan dokumentasi saja tidak memerlukan rebuild graph kode.

<!-- SKILL-ROUTING:START -->
## Skill Routing — Codex dan Pi

Terakhir diaudit: 2026-07-29

Repository instructions override skills. Classify effects as `READ_ONLY`, `LOCAL_WRITE`, `EXTERNAL_WRITE`, or `DESTRUCTIVE`; the last two need explicit approval. Lifecycle: standards/context → elaborate-spec/plan-work → develop-tdd or diagnose-root → domain work → audit-code → verify-work.

### Codex Skills

`backend-patterns`, `api-design`, `api-connector-builder`, `database-migrations`, `postgres-patterns`, `documentation-lookup`, `frontend-patterns`, `design-system`, `impeccable`, `accessibility`, `browser-qa`, `docker-patterns`, `deployment-patterns`, `error-handling`, `production-audit`, dan `graphify`. Review keamanan wajib untuk JWT, CSRF, SSRF, webhook, Baileys, dan worker.

### Pemicu repo

| Kelompok | Pemicu repo | Rute dan alasan |
| --- | --- | --- |
| Arsitektur/backend | “endpoint Fastify”, “queue BullMQ”, “Baileys” | API, connector, dan penanganan error. |
| Data/security | “JWT/CSRF/SSRF”, “migrasi Prisma”, “worker” | PostgreSQL dan review keamanan wajib. |
| Frontend | “dashboard Vite”, “DS”, “polish” | UI visual dan a11y. |
| QA/ops | “pesan tidak terkirim”, “Coolify”, “graph” | debugging, audit produksi, dan deploy. |

### Codex Agents

Only callable Codex roles: `reviewer`, `explorer`, and `docs_researcher`; use `reviewer` for code, database, and security-sensitive review.

### Codex Commands

Explicit-only: `/prompts:ecc-build-fix`, `/prompts:ecc-test-coverage`, `/prompts:ecc-refactor-clean`, and built-in `/review`.

### Pi Fallback

Use exact names from the active Pi manifest/personal surfaces: `elaborate-spec`, `plan-work`, `develop-tdd`, `diagnose-root`, and `verify-work`. Active project skills: `backend-patterns`, `api-design`, `api-connector-builder`, `database-migrations`, `postgres-patterns`, `frontend-patterns`, `design-system`, `impeccable`, `accessibility`, `browser-qa`, `docker-patterns`, `deployment-patterns`, `error-handling`, dan `production-audit`. Use `.agents` `documentation-lookup` and `graphify`; delegate only to `pi-subagents` `reviewer`, `researcher`, or `planner`. `/code-review` and `/commit` are explicit-only. Codex-only roles remain `reviewer`, `explorer`, and `docs_researcher`.

### LATER

- `mcp-server-patterns` hanya setelah server MCP benar-benar diperkenalkan; `mcp-builder` hanya greenfield MCP.
- `e2e-testing` hanya setelah suite Playwright dipelihara.
- Jangan rute NestJS, Next.js/Turbopack, Bun, shadcn, notification-ops, atau `production-scheduling`.

### Conditional and anti-routing rules

Frontend order when relevant: `frontend-patterns` → `impeccable` → `vercel-react-best-practices` → `vercel-composition-patterns` for component APIs → `accessibility` → `browser-qa` → maintained-suite `e2e-testing` only → `verify-work`. `impeccable` is for visual/UX work and requires product/design context (initialize it when absent), not nonvisual client API, transforms, state, or types. Do not default-route `tdd-workflow`; use `develop-tdd`. `verification-loop` is broad-QA explicit-only. Graphify reports are read-only; regeneration is explicit `LOCAL_WRITE`. Do not default-route AI/eval/content/media/social/investor skills. `security-scan` audits agent configuration; dashboard skills are not product UI; notification-ops skills operate live services.
<!-- SKILL-ROUTING:END -->
