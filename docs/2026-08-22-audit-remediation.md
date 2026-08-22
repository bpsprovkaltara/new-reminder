# Rencana Perbaikan Audit new-reminder (2026-08-22)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menutup semua temuan audit 2026-08-22 (keamanan, arsitektur, kualitas, higiene) dengan perubahan terarah dan teruji.

**Architecture:** 15 tugas bertahap; setiap tugas punya siklus test sendiri dan bisa direview/ditolak independen. Tugas 0 adalah runbook operasional (rewrite history) yang tidak boleh dicampur ke branch kode.

**Tech Stack:** Fastify, Prisma + PostgreSQL, BullMQ + Redis, Baileys, Node test runner (`node --import tsx --test`), pnpm workspaces.

**Spec:** Laporan audit sesi 2026-08-22 (temuan A1-A9, B1-B5, C1-C6, D1-D3).

## Global Constraints

- REST di bawah `/api/v1`; jangan ubah kontrak HMAC `X-Signature`, serialisasi body webhook, atau header yang sudah terdokumentasi di `docs/api.md` tanpa update docs.
- Perubahan skema wajib migrasi baru (jangan edit migrasi lama). Akses DB via Prisma/repository.
- Rate limit/throttle/state koordinasi di Redis, bukan state proses.
- Jangan log body WhatsApp/token/cookie/PII. Secret produksi ≥32 char.
- Matriks verifikasi AGENTS.md: `pnpm --filter api run lint`, `node --import tsx --test test/unit/<f>.test.ts`, `pnpm test:integration` (PG/Redis test), `git diff --check`.

## Pemetaan Temuan → Tugas

| Temuan | Tugas |
|---|---|
| A2/D1/D2 (PII, artefak) | 0 (ops runbook) |
| A1 (log body) | 1 |
| A5 (/metrics) | 2 |
| A6 (trustProxy) | 3 |
| A7, A8 (.env, secret mati) | 4 |
| A9 (header) | 5 |
| A3 (SSRF receive-side) | 6 |
| B1 (dedup initial) | 7, 8 |
| B5, C3, C4 (reminder-queue) | 9 |
| B2 (leader lock) | 10 |
| C2 (test queue) | 11, 12 |
| C1 (pecah controller) | 13 |
| A4, B3, B4 + docs/CHANGELOG | 14 |

---

### Tugas 0 — Runbook Operasional: Purge PII dari Git (DI LUAR BRANCH KODE)

Temuan: A2, D1, D2. Rewrite history membatalkan semua clone existing; koordinasikan dengan kolaborator; jalankan saat window tenang. Bagian non-destruktif (`git rm --cached` + `.gitignore`) boleh masuk branch kode; bagian destruktif (filter-repo + force-push) butuh konfirmasi eksplisit.

- [ ] **0.1** Backup: `git clone --mirror . ../new-reminder-backup.git`
- [ ] **0.2** Hapus dari tracking: `git rm --cached database_pegawai.csv database_pegawai_nomor_nama.csv scratch/test.ts && git rm -r --cached graphify-out`
- [ ] **0.3** Tambah ke `.gitignore`: `database_pegawai*.csv`, `graphify-out/`, `scratch/`
- [ ] **0.4** Purge: `git filter-repo --invert-paths --path database_pegawai.csv --path database_pegawai_nomor_nama.csv --path graphify-out --path scratch --force`
- [ ] **0.5** `git push --force --all` + `git push --force --tags`; umumkan ke kolaborator
- [ ] **0.6** Catat insiden di SECURITY.md

Verifikasi: `git log --all --oneline -- database_pegawai.csv` kosong; `pnpm users:import -- <path-lokal>.csv` masih berfungsi.

---

### Tugas 1 — Redaksi PII dari Log Handler (A1)

Files: `apps/api/src/domain/interfaces/whatsapp/message.controller.ts:1259-1262`; Test: `test/unit/message-received-logging.test.ts` (baru).

- [ ] **1.1** Test gagal dulu untuk `redactInboundMessageLog`
- [ ] **1.2** Implementasi helper + ganti log
- [ ] **1.3** Test PASS
- [ ] **1.4** Pastikan tidak ada log body lain
- [ ] **1.5** `pnpm --filter api run lint`, commit

---

### Tugas 2 — /metrics Fail-Closed (A5)

Files: `apps/api/src/domain/web/routes/health.ts:20-32`; rewrite `test/integration/web-metrics-open.test.ts` → assert 401; `.env.example` HEALTH_TOKEN comment.

---

### Tugas 3 — trustProxy Default True (A6)

Files: `apps/api/src/domain/config/env.ts:117`; `.env.example`.

---

### Tugas 4 — Bersihkan .env.example & Secret Mati (A7, A8)

Files: `.env.example`; `env.ts:103`; `web/auth.ts:22-31`; test yang men-set WEB_JWT_REFRESH_SECRET.

---

### Tugas 5 — Header Hardening Baseline (A9)

Files: `apps/api/src/domain/web/server.ts:86-90`; Test baru `test/integration/web-headers.test.ts`. CSP API baseline; CSP SPA = follow-up terdokumentasi.

---

### Tugas 6 — SSRF Guard di Titik Receive (A3)

Files: `apps/api/src/domain/web/routes/notifications.ts:94-97`; tambah kasus test di `web-notifications-contract.test.ts`; update `docs/api.md` error `unsafe_callback_url`.

---

### Tugas 7 — Dedup Initial Send via Dispatch Log (B1a)

Files: `scheduler.ts:58-101`; `sent-message.repository.ts` (+`releaseDispatched`) + facade; Test baru `test/integration/scheduler-initial-dedup.test.ts`. Kunci dispatch = jobId format `initial|safePhone|reminderId|date`.

---

### Tugas 8 — Partial Unique Index Delivery Terjadwal (B1b, backstop DB)

Migrasi baru: dedupe existing lalu `CREATE UNIQUE INDEX uq_reminder_deliveries_scheduled_initial ON reminder_deliveries (phone, date, reminder_id) WHERE kind='INITIAL' AND slot_time<>'test';` Komentar di schema.prisma; penanganan P2002 di `sendReminder`.

---

### Tugas 9 — reminder-queue polish (B5, C4, C3)

EXPIRED-vs-FAILED berbasis SLA pada retry exhaustion; throttle admin alert; `addMinutesIso` immutable.

---

### Tugas 10 — Scheduler Leader Lock Redis (B2)

File baru `infra/scheduler-lock.ts` (SET NX PX + renew); integrasi `tickScheduler`; test unit ala reachout-suppression override.

---

### Tugas 11 — Seam Test untuk Worker Queue (C2a)

Messaging override di modul wa (`_test.setMessagingOverride`); export processor via `_test`.

---

### Tugas 12 — Test Integrasi Queue Worker (C2b)

`test/integration/reminder-queue.test.ts`, `test/integration/notification-queue.test.ts`: SLA EXPIRED, skip paths, SENT+Fibonacci nextRunAt, retry exhaustion→EXPIRED, mapping msgId.

---

### Tugas 13 — Pecah message.controller.ts (C1)

Characterization test dulu; ekstrak `services/blast.service.ts`, `services/phone-resolution.service.ts`; perilaku tak berubah.

---

### Tugas 14 — Sinkronisasi Dokumentasi & CHANGELOG

CHANGELOG (config-breaking), docs/runbook.md, SECURITY.md (residual risk DNS rebinding, insiden CSV), .env.example ↔ env.ts final.

---

## Urutan Eksekusi & Verifikasi Akhir

Dependensi: 7→8; 9→12; 11→12; sisanya independen. Verifikasi akhir: `pnpm --filter api run lint && pnpm test && pnpm test:integration && pnpm build:api`.
