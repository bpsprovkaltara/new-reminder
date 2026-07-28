# Panduan Claude — new-reminder

Panduan ini berlaku untuk seluruh repositori. Kerjakan perubahan sekecil mungkin, jaga perilaku yang tidak diminta, dan buktikan hasil dengan pemeriksaan yang relevan.

## Gambaran Proyek

`new-reminder` adalah bot reminder absensi WhatsApp dan dashboard operasi. Repositori memakai **npm workspaces**:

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

Jalankan dari root repositori. Instalasi memakai npm; `.npmrc` mengambil `@bpsprovkaltara` dari GitHub Packages dan membutuhkan `GITHUB_TOKEN` yang memiliki akses paket.

```bash
npm install

npm run dev
npm run dev:api
npm run dev:web
npm run dev:stack

npm run build
npm run build:api
npm run build:web

npm run start
npm run start:scheduler
npm run start:worker
npm run start:web

npm run prisma:generate
npm run prisma:migrate
npm run users:import
npm run web:bootstrap-admin -- <email> '<password>'
```

`npm run dev`/`start` memakai role `all`; `dev:api` memakai role `web`. `dev:web` menjalankan Vite pada port 5173 dan mem-proxy `/api` serta endpoint health ke API lokal.

## Matriks Kualitas dan Test

Root API dan workspace web memakai runner berbeda. Jangan menukar opsi keduanya.

| Perubahan | Pemeriksaan minimum |
| --- | --- |
| Domain/API umum | `npm run lint -w api` lalu test Node terkait |
| Unit root/API | `node --import tsx --test test/unit/<file>.test.ts` |
| Seluruh suite root | `npm test` |
| Integrasi Prisma/Fastify | `npm run test:integration` dengan PostgreSQL/Redis test yang aman |
| Web React/TanStack | `npm run typecheck -w web`, `npm run lint -w web`, `npm run test -w web` |
| Coverage web | `npm run test:coverage -w web` |
| Build API saja | `npm run build -w api` |
| Build dashboard saja | `npm run build -w web` |
| Dokumentasi saja | periksa link/path/perintah yang disentuh dan `git diff --check` |

`npm test` adalah Node built-in test runner melalui `node --import tsx --test` untuk `test/`, `test/unit/`, dan `test/integration/`. Test di `apps/web/src/**/*.test.{ts,tsx}` dijalankan oleh Vitest/jsdom melalui workspace web.

Untuk bug, tulis reproduksi gagal terlebih dahulu bila praktis, implementasikan perbaikan minimum, lalu jalankan test terfokus dan pemeriksaan area. Targetkan **>=80% line, branch, function, dan statement coverage untuk kode baru/berubah**. Ini target kualitas perubahan, bukan klaim bahwa root memiliki gate coverage global. Konfigurasi Vitest saat ini hanya menegakkan threshold 80% pada file yang tercantum di `apps/web/vitest.config.ts`; jangan menyatakan coverage lulus jika tidak benar-benar diukur. Bila coverage tidak dapat diukur, dokumentasikan test yang dijalankan dan gap-nya.

## Framework Kerja dan Dokumentasi Claude

- Mulai dari pencarian sempit (`Glob`/`Grep`), lalu baca manifest, config, source, test, dan dokumen yang langsung terkait sebelum mengedit.
- Untuk tugas kompleks, nyatakan rencana singkat dan kriteria verifikasi. Tanyakan hanya jika keputusan yang hilang benar-benar mengubah hasil; selain itu lanjutkan dengan asumsi yang eksplisit dan dapat dibatalkan.
- Gunakan edit terarah, pertahankan perubahan user lain, dan jangan melakukan cleanup atau refactor di luar permintaan.
- Jangan mengandalkan ingatan model untuk API framework. Cocokkan versi di lockfile/package manifest; gunakan Context7 atau dokumentasi resmi Fastify, Prisma, BullMQ, Baileys, TanStack Start/Router, Vite, Vitest, dan React bila sintaks atau perilaku versi tidak jelas.
- Dokumentasi repo menjelaskan intent, tetapi source dan test membuktikan implementasi. Kutip path/fungsi yang nyata dan tandai inferensi; jangan menyalin contoh generik TanStack atau framework lain sebagai kontrak proyek.
- Gunakan subagent hanya untuk subtask independen yang jelas bila diminta atau benar-benar diizinkan oleh instruksi aktif. Satukan hasil dengan verifikasi sendiri.
- Jangan menjalankan layanan, migrasi, atau test integrasi terhadap data produksi. Tinjau status dan diff file yang disentuh sebelum selesai.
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
python3 -c "from graphify.watch import _rebuild_code; from pathlib import Path; _rebuild_code(Path('.'))"
```

Perubahan dokumentasi saja tidak memerlukan rebuild graph kode.

<!-- SKILL-ROUTING:START -->
## Skill Routing

Katalog lengkap ada di level user dan tidak dipangkas. Blok ini cuma menunjuk
yang relevan untuk repo ini. Regenerasi: `/skill-routing`.
Terakhir diperbarui: 2026-07-28

### NOW
| Skill | Untuk apa di repo ini | Frasa pemicu |
|---|---|---|
| agent `everything-claude-code:security-reviewer` | riwayat nyata: SSRF, IDOR lintas aktor, API key eksternal, hardening web layer | "cek keamanan", "audit endpoint", "API key aman?" |
| agent `everything-claude-code:silent-failure-hunter` | worker BullMQ dan rekonsiliasi ack WhatsApp gampang menelan error diam-diam | "notifikasi nggak terkirim", "job gagal diam", "ack nyangkut" |
| `everything-claude-code:backend-patterns` | Fastify langsung tanpa framework opinionated; pola route/plugin harus konsisten | "tambah endpoint", "struktur route", "middleware auth" |
| `everything-claude-code:api-design` | API notifikasi dipakai aplikasi eksternal (Suaraku), kontraknya publik internal | "desain API", "kontrak notifikasi", "versi endpoint" |
| `everything-claude-code:postgres-patterns` | Prisma + Postgres menyimpan auth Baileys, jadwal, dan log kirim | "query lambat", "tambah index", "migrasi prisma" |
| agent `everything-claude-code:database-reviewer` | review schema/migrasi sebelum `prisma:migrate` | "review schema", "cek migrasi" |
| `everything-claude-code:docker-patterns` | riwayat panjang `fix(docker)`: build pnpm dep git, prune dev deps, runner image | "docker gagal build", "image kegedean", "compose error" |
| `everything-claude-code:deployment-patterns` | deploy Coolify satu proses per kontainer, SPA disajikan Fastify | "deploy gagal", "compose coolify", "env produksi" |
| `superpowers:systematic-debugging` | bug protokol WhatsApp (`@lid`, ack 463) tidak bisa ditebak, harus diisolasi | "kenapa WA gagal", "pesan nggak sampai", "QR nggak muncul" |
| `everything-claude-code:build-fix` | npm workspaces dua paket, `tsc` lintas workspace mudah pecah | "build gagal", "typecheck merah" |
| `graphify` | `graphify-out/` ada; alur reminder → queue → WA → rekonsiliasi lebar | "rebuild graph", "peta alur" |
| `superpowers:verification-before-completion` | DoD + matriks kualitas ada di `CLAUDE.md` | "sudah selesai?", "cek DoD" |
| `commit-commands:commit` | Conventional Commits konsisten di riwayat | "commit", "buat commit" |

### LATER
- `everything-claude-code:e2e-testing` — aktifkan kalau dashboard SPA dapat suite Playwright.
- `everything-claude-code:test-coverage` — aktifkan kalau script `test` bukan lagi placeholder dan coverage gate dipasang.
- `impeccable` dan `ui-ux-pro-max` — aktifkan pada siklus polish dashboard berikutnya; DS 4.6.0 baru saja diadopsi.
- `everything-claude-code:mcp-server-patterns` — aktifkan kalau API notifikasi diekspos sebagai MCP server.
- `claude-api` — aktifkan kalau bot menambah balasan atau klasifikasi berbasis LLM.
- `everything-claude-code:eval-harness` — aktifkan setelah ada komponen LLM yang perlu diukur.
- `everything-claude-code:security-review` (skill) — tumpang tindih dengan agent `security-reviewer`; agent menang karena membaca kode nyata. Pakai skill ini kalau butuh checklist tanpa spawn agent.

### NEVER
`nestjs-patterns` dan `nestjs-best-practices` — NestJS sudah dilepas di commit `136e5e0 refactor(api)!: drop NestJS, boot Fastify directly`. Juga: bahasa lain (Go, Rust, Java/Spring, Kotlin, C++, C#, Python, Perl, Dart/Flutter, Swift), framework frontend lain (Vue, Svelte, Angular, Laravel, Django), domain bisnis lain (healthcare, logistik, finance, energy, customs, investor/market research, web3/DeFi) — tetap terpasang untuk proyek lain.

### BROKEN
- `everything-claude-code:docs-lookup` (agent) — frontmatter `tools:` menyebut `mcp__context7__*`, nama nyata di harness `mcp__plugin_everything-claude-code_context7__*`; agent tidak bisa memanggil MCP-nya.
- `~/.claude/skills/learned/` — direktori kosong tanpa `SKILL.md`, tidak pernah termuat.
- Sebagian besar command `everything-claude-code:*` (mis. `jira`, `instinct-*`, `pm2`) tidak punya `description`, jadi tidak pernah tersaring otomatis — panggil eksplisit atau abaikan.
<!-- SKILL-ROUTING:END -->
