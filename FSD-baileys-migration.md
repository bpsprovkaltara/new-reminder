# Functional Specification Document — Reminder Presensi BPS Kalimantan Utara

> **Tujuan dokumen:** Menjadi blueprint fungsional yang cukup detail untuk membangun ulang aplikasi ini di atas library **Baileys** (`@whiskeysockets/baileys`) tanpa bergantung pada `whatsapp-web.js`/Puppeteer. Fokus pada **APA** yang dilakukan sistem — logika bisnis, aturan, alur data, edge case — bukan pada gaya penulisan kode saat ini.

---

## Context

Sistem saat ini adalah WhatsApp bot berbasis `whatsapp-web.js` (Puppeteer + Chromium) yang mengirim reminder presensi pagi/sore ke pegawai BPS Provinsi Kalimantan Utara. Arsitektur saat ini mengalami beberapa gesekan operasional yang ingin dihilangkan dengan migrasi ke Baileys:

- Event loop sering diblokir Chromium ~700ms → memaksa pakai `setInterval` alih-alih `node-cron` untuk loop utama (lihat `scheduler.js:40-48`).
- Perlu cleanup lock file Chromium setiap startup (`index.js:67-84`).
- Footprint memori besar, QR hanya via terminal, fitur interaktif (List/Buttons) adalah hack internal `whatsapp-web.js/src/structures`.

Baileys (WebSocket native WhatsApp MD) menghilangkan Chromium sepenuhnya, menyediakan event bus (`messages.upsert`, `connection.update`, dsb.), dan dukungan first-class untuk pesan interaktif & status broadcast. Blueprint di bawah memetakan semua fitur eksisting ke konsep yang setara di Baileys.

---

## A. Core Business Logic

### A.1 Identitas Target & Filter Penerima

- Sumber kebenaran user ada di **tabel `users`** (PostgreSQL), bukan CSV. CSV `database_pegawai.csv` hanya dipakai sebagai **seed script** (`scripts/import-users.js`). Di sistem baru, perlakukan CSV sama: import sekali → tabel `users`.
- Kolom penting per user:
  - `phone` (PK, format `62xxxxxxxxxx`)
  - `name`, `role` (`user` | `admin`)
  - `reminder_pagi` / `reminder_sore` (HH:MM, WITA)
  - `uses_default_pagi` / `uses_default_sore` (boolean → mengikuti perubahan default global)
  - `jadwal_khusus` (JSON `{ "5": { "sore": "16:35" } }` override per hari)
  - `hari_kerja` (JSON array JS day number, default `[1,2,3,4,5]`)
  - `max_followups` (INT, 1–10, default `DEFAULT_MAX_FOLLOWUPS=1`)
  - `is_active` (boolean, nonaktif = tidak menerima reminder)
- **Filter penerima reminder** (`scheduler.js:192-234`):
  1. `users.is_active = TRUE`
  2. `phone !== BOT_PHONE`
  3. Hari ini termasuk dalam `hari_kerja` user
  4. User **tidak** memiliki `leave_requests` aktif (status `approved`, tanggal hari ini antara `start_date` dan `end_date`)
  5. User **belum** punya record di `attendance_log` untuk `(phone, date, type)` hari ini
  6. Jam efektif user untuk slot (`pagi`/`sore`) == jam check saat ini

### A.2 Jadwal & Kapan Reminder Dikirim

- **Zona waktu:** Asia/Makassar (WITA). Semua helper dibungkus `src/config/time.js` (ada mode simulasi `--time/--date/--day/--speed` untuk testing).
- **Loop utama:** `setInterval` tiap 60 detik (atau `60000/speedMultiplier` di simulasi). Loop memanggil `checkAndSendReminders()`.
- **Catch-up:** Jika event loop terblokir dan menit terlewat, fungsi `getMinutesSinceLastCheck` mengumpulkan semua menit `lastCheckedMinute+1..currentTime` (maks 5 menit) lalu menjalankan check untuk masing-masing. **Wajib dipertahankan** di arsitektur baru — meski Baileys tidak memblokir event loop, catch-up tetap bermanfaat saat restart.
- **Jam efektif per user** (`database.js:271-284` `getEffectiveReminderTime`):
  1. Jika ada `jadwal_khusus[day][type]` → pakai itu.
  2. Fallback ke `reminder_pagi`/`reminder_sore` user.
- **Default global** tersimpan di tabel `settings` dengan key `default_reminder_pagi` / `default_reminder_sore`. Nilai pertama kali berasal dari `defaults.REMINDER_PAGI='07:25'` / `REMINDER_SORE='16:05'`. Default khusus Jumat sore `16:35` diterapkan lewat `DEFAULT_JADWAL_KHUSUS={"5":{"sore":"16:35"}}`.
- **Early exit hari libur:** Jika `isHoliday(currentDate)` → loop skip semua reminder hari itu (`scheduler.js:162-166`).
- **Stagger pengiriman:** Untuk N reminder match di satu menit, setiap pengiriman di-delay `i * 500 ms` via `setTimeout` untuk menghindari rate limit WA (`scheduler.js:241-260`).

### A.3 Jenis Pesan yang Dikirim

1. **Reminder awal pagi / sore** → template `MESSAGES.REMINDER_PAGI` / `REMINDER_SORE`. Placeholder: `{name}`, `{maxpengingat}`.
2. **Follow-up berjenjang** (Fibonacci) setelah reminder awal jika belum konfirmasi:
  - Interval (menit): `[5, 8, 13, 21, 34, 55, 89, 144, 233, 377]`
  - Template dipilih berdasarkan urutan follow-up:
    - `FOLLOWUP_TIER1` (follow-up 1–2) — sopan
    - `FOLLOWUP_TIER2` (follow-up 3–5) — lebih tegas
    - `FOLLOWUP_TIER3` (follow-up 6+) — urgent singkat
  - Placeholder: `{count}`, `{max}`, `{TYPE}`, `{type}`, `{name}`, `{footer}` (footer auto-generated menunjukkan interval berikutnya atau "pengingat terakhir").
3. **WhatsApp Status (Story)** di jam reminder default (`STATUS_PAGI`, `STATUS_SORE`) — hanya hari kerja (Senin–Jumat), **dedup sekali per hari per tipe** (`statusPostedToday`).
4. **Konfirmasi absen** (`CONFIRMED`) — response saat user balas `1`.
5. **Snooze ack** (`SNOOZED`) — response saat user balas `2`.
6. **Sudah dikonfirmasi** (`ALREADY_CONFIRMED`) — response saat user coba konfirmasi dua kali.
7. **Registration** (`REGISTRATION_WELCOME` / `REGISTRATION_INVALID`).
8. **Quick leave flow** (`LEAVE_ASK_END_DATE`, `LEAVE_REGISTERED`, `LEAVE_INVALID_DATE`).
9. **Weekly recap** (`WEEKLY_RECAP_HEADER` + `WEEKLY_RECAP_PERSONAL`) — **manual**, via command `#rekapmingguan`.
10. **Rate limit exceeded** (`RATE_LIMIT_EXCEEDED`).
11. **Notifikasi admin:** `BOT_STARTED`, `BOT_STOPPED`, `BOT_RECONNECTED`, `DAILY_HEALTH_REPORT`.
12. **Broadcast admin** → prefix `📢 *[BROADCAST]*`.
13. **Leave approval request** (ke admin) — **tombol interaktif** `leave_ok_<id>` / `leave_no_<id>`. Di Baileys gunakan interactive button atau list message; jika tidak tersedia, fallback ke teks dengan instruksi reply.
14. **Reminder interaktif (opsional):** jika `USE_INTERACTIVE_REMINDERS=true` → reminder awal dikirim sebagai **List message** dengan 4 row (`qr_1`…`qr_4`). Fallback ke teks jika gagal.

---

## B. WhatsApp Interaction Flow

### B.1 Daftar Perintah

**Untuk semua user** (registered):


| Command              | Fungsi                                                                 |
| -------------------- | ---------------------------------------------------------------------- |
| `#help`              | Panduan (dibangun dinamis, berbeda untuk user vs admin)                |
| `#status`            | Status absen hari ini + flag hari libur / cuti                         |
| `#jadwal`            | Jam reminder aktif + override hari + upcoming holidays                 |
| `#setwaktu <pagi     | sore> [HH:MM](HH:MM) [hari]`                                           |
| `#hari [1,2,3,4,5]`  | Lihat / set hari kerja (1=Sen .. 7=Min, dikonversi ke JS day internal) |
| `#nama [Nama Baru]`  | Lihat / ubah nama (min 2 char)                                         |
| `#izin <tanggal      | range> `/`#izin batal [nomor]`                                         |
| `#maxpengingat [1-10 | reset]`                                                                |
| `#pause` / `#resume` | `#pause` → flow tanya cuti/perjadin; `#resume` set `is_active=true`    |
| `#riwayat`           | 14 record absen terakhir                                               |
| `#rekapmingguan`     | Trigger rekap mingguan untuk diri sendiri                              |


**Admin-only** (check via `db.isAdmin(phone)` — tabel `users.role='admin'`):


| Command                            | Fungsi                                              |
| ---------------------------------- | --------------------------------------------------- |
| `#users`                           | Daftar semua user                                   |
| `#statuspegawai`                   | Dashboard status seluruh pegawai (`adminStatus.js`) |
| `#adduser <62xxx> <Nama>`          | Tambah user (validasi format + `isRegisteredUser`)  |
| `#removeuser <62xxx>`              | Hapus user + semua data terkait (transactional)     |
| `#libur [YYYY-MM-DD <keterangan>]` | List / tambah libur kantor (is_national=false)      |
| `#setdefault <pagi                 | sore> [HH:MM](HH:MM)`                               |
| `#broadcast <pesan>`               | Kirim ke semua user aktif (skip sender + BOT_PHONE) |
| `#test <pagi                       | sore>`                                              |
| `#waktu`                           | Info waktu sistem (real vs simulasi)                |


**Quick reply angka** (tanpa prefix `#`):

- `1` → konfirmasi absen slot yang **pending** untuk hari ini
- `2` → acknowledge snooze (auto-resend tetap jalan)
- `3` → quick flow cuti (Reason = "Cuti")
- `4` → quick flow perjadin (Reason = "Perjadin")

**Interactive button IDs:**

- `qr_1` .. `qr_4` → dipetakan ke `1`..`4` oleh `utils/messageBody.js`
- `leave_ok_<id>` / `leave_no_<id>` → approval admin

### B.2 Logika Pesan Masuk (`handler.handleMessage`)

Urutan filter pada setiap message yang masuk:

1. **Filter channel:** skip jika `message.from` berakhiran `@g.us` (grup) atau sama dengan `status@broadcast`.
2. **Ekstrak body:** `extractBody(message)` → jika pesan interaktif (List/Button response) ambil id & map ke angka; jika tidak, `message.body.trim()`.
3. **Normalisasi nomor:** dari `contact.number` / `contact.id.user` / `from`, jika diawali `0` konversi ke `62xxxx`.
4. **Cek interactive leave approval** (`leave_ok_<id>` / `leave_no_<id>`) → route ke `handleLeaveApproval`.
5. **Rate limit:** 10 pesan / 60 detik per user. Dilewati (skip) jika body `∈ {1,2,3,4}`, berupa `leave_(ok|no)_*`, atau user punya `pending_reminder_context` aktif hari ini — agar konfirmasi reminder tidak ter-block.
6. **Resume flow aktif** dari tabel `flow_state`:
  - `kind='registration'` → `handleRegistration`
  - `kind='leave'` → `handleLeaveFlow` (menunggu end date)
  - `kind='pause'` → `handlePauseFlow` (menunggu pilihan 1/2)
7. **Belum terdaftar?** → buat flow `registration`, kirim `REGISTRATION_WELCOME`.
8. **Quick reply** `1/2/3/4` → handler masing-masing.
9. **Diawali `#`** → `handleCommand` (cek admin-only, switch case).
10. **Teks lain** → balas hint "#help".

### B.3 Koneksi & Otentikasi

- Saat ini: `LocalAuth` (session file di `.wwebjs_auth/`), QR di-print di terminal (`qrcode-terminal`).
- Event yang ditangani: `qr`, `authenticated`, `auth_failure`, `ready`, `disconnected`, `change_state`.
- Saat `ready`: ambil `client.info.wid.user` sebagai `adminPhone` runtime → didaftarkan sebagai admin di DB (selain `PRIMARY_ADMIN` & `BOT_PHONE` dari env).
- **Reconnect backoff eksponensial:** 15s × 2^n, max 5 menit, max 8 percobaan. Setelah sukses reset ke 0. `reconnectBusy` flag cegah duplikasi.
- Notifikasi admin (PRIMARY_ADMIN + semua admin di DB) saat `BOT_STARTED` / `BOT_STOPPED` / `BOT_RECONNECTED`.

### B.4 Retry Pengiriman

`wa.sendMessage` retry `SEND_MESSAGE_MAX_RETRIES` kali dengan backoff `SEND_MESSAGE_RETRY_BASE_MS * attempt`. Return `null` jika habis retry (tidak throw). Metric `messagesFailed` bertambah.

---

## C. Data Flow & Integrasi

### C.1 Skema Database (PostgreSQL)


| Tabel                      | Fungsi                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `users`                    | Master pegawai + preferensi reminder                                                                                      |
| `attendance_log`           | Log konfirmasi absen (`UNIQUE(phone, date, type)`), `method ∈ {manual, auto}`                                             |
| `snooze_state`             | Hitungan snooze per (phone, date, type) — dipakai lemah                                                                   |
| `leave_requests`           | Cuti/izin dengan status `approved` / `pending` / `cancelled`                                                              |
| `holidays`                 | Libur nasional (sync API) + kantor (manual admin)                                                                         |
| `rate_limit`               | Counter rate limit per phone (window 60s)                                                                                 |
| `settings`                 | KV `default_reminder_pagi`, `default_reminder_sore`, dsb.                                                                 |
| `schema_migrations`        | Jejak migrasi ringan                                                                                                      |
| `flow_state`               | State flow interaktif per phone (`kind ∈ registration, leave, pause`, `data jsonb`) — **persist** melewati restart        |
| `pending_reminder_context` | Slot reminder terakhir yang dikirim ke user untuk hari ini (supaya quick reply `1` tahu apakah konfirmasi pagi atau sore) |
| `auto_resend_state`        | Rantai Fibonacci per (phone, date, type) — `next_run_at` timestamp                                                        |


### C.2 Dari CSV ke DB

- Script `scripts/import-users.js` membaca `database_pegawai.csv` lalu `upsertUser(phone, name, role)`. Semua preferensi mengikuti default.
- Migrasi SQLite lama → PG via `scripts/migrate-sqlite-to-pg.js`.

### C.3 Relasi Pengiriman ↔ Log

- Reminder yang dikirim **tidak** disimpan sebagai log pengiriman eksplisit. Yang disimpan hanyalah:
  - `pending_reminder_context` (agar `1`/`2` tahu slot aktif)
  - `auto_resend_state` (rantai follow-up)
  - Counter Prometheus `remindersSent{kind=initial_pagi|initial_sore|followup_pagi|followup_sore}`
- Absensi tercatat hanya saat **user konfirmasi** (`attendance_log`). Method = `manual` (user balas `1`) atau `auto` (jalur yang memicu `confirmAttendance(..., 'auto')` — saat ini praktis hanya manual).
- Stop auto-resend dipicu oleh: konfirmasi (`1`), cuti approved, admin hapus user, dsb.

### C.4 Cron Harian & Interval


| Jadwal                  | Aksi                                                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Setiap menit (interval) | `checkAndSendReminders` + `processDueAutoResends`                                                                                                                                                                                              |
| `00:00`                 | Reset `snooze_state`, bersihkan `pending_reminder_context` tanggal <hari ini, hapus `auto_resend_state` tanggal <hari ini, reset tracker status story, callback `clearPendingStates` → hapus seluruh `flow_state` & `pending_reminder_context` |
| `02:00` (env)           | `pg_dump` ke `data/backups/reminder-<ts>.sql`, hapus file >7 hari                                                                                                                                                                              |
| `03:00`                 | Sync `holidays` nasional via `libur.deno.dev` (current year + next year); initial sync juga dilakukan 5 detik setelah startup                                                                                                                  |
| `06:00` (env)           | Kirim `DAILY_HEALTH_REPORT` ke primary admin + semua admin di DB                                                                                                                                                                               |


### C.5 Integrasi Eksternal

- **Holiday API** `https://libur.deno.dev/api?year=YYYY` — HTTPS tanpa auth. Idempotent sync: `DELETE WHERE is_national=TRUE` lalu `INSERT ON CONFLICT DO NOTHING`. Libur kantor (is_national=false) dipertahankan.
- **Prometheus** `/metrics` (opsional, token auth).
- **Sentry** opsional bila `SENTRY_DSN` diset.

---

## D. Edge Cases & Error Handling

1. **Pengiriman gagal:**
  - `sendMessage` retry N kali dengan backoff. Return `null` → log error + `messagesFailed.inc`. **Tidak** blokir loop lain.
  - Interactive List gagal → fallback ke teks biasa (`scheduler.js:307-309`).
2. **Hari libur nasional / kantor:**
  - `isHoliday` true → **seluruh** user skip reminder hari itu (termasuk status story).
  - `#libur` admin: tambah baris dengan `is_national=false`.
  - Sync API tidak menghapus `is_national=false` (libur kantor aman).
3. **User cuti:**
  - Cuti `approved` menonaktifkan reminder **dan** auto-resend (dipanggil `stopAutoResend(phone, 'pagi'|'sore')` saat leave diapprove atau dibuat dengan `LEAVE_APPROVAL_REQUIRED=false`).
  - Cuti `pending` → reminder **tetap jalan** sampai admin approve. Admin dapat pesan tombol Setujui/Tolak.
  - `findOverlappingLeave` mencegah double booking.
4. **Rate limit 10/60 detik:**
  - Dikecualikan untuk quick reply `1–4`, leave approval button, dan user dengan `pending_reminder_context` aktif — agar konfirmasi tidak ketahan.
5. **Event loop blocking (Puppeteer legacy):**
  - Monitor loop print warning jika delay >50ms.
  - `lastCheckedMinute` + catch-up sampai 5 menit.
  - Stagger 500ms antar reminder.
  - Di Baileys masalah ini seharusnya hilang; catch-up tetap dipertahankan untuk startup/restart.
6. **Flow interaktif expired / corrupt:**
  - `handleLeaveFlow` cek validitas `flowData`; jika null → clear & minta user ulangi.
  - Input `batal`/`cancel` batalkan flow.
7. **Double start scheduler:** `schedulerRunning` flag guard.
8. **Reconnect storm:** `reconnectBusy` + max 8 attempts + exp backoff capped 5 menit.
9. **Chromium zombie locks:** Dihapus di startup — tidak relevan di Baileys.
10. **Nomor tidak terdaftar WA:** `#adduser` panggil `isRegisteredUser(phone)`; reject jika `false`. Di Baileys: `sock.onWhatsApp([jid])`.
11. **Bot phone sebagai sender/receiver:** Dilewati di broadcast & scheduler (`user.phone === BOT_PHONE`).
12. **Timezone:** `time.getCurrentDate()` dihitung dari TZ konfigurasi (bukan server). Kritis untuk `attendance_log.date`.

---

## E. Rekomendasi Arsitektur Baru dengan Baileys

### E.1 Pemetaan Event


| whatsapp-web.js                                | Baileys equivalent                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `client.on('qr', ...)`                         | `connection.update` → `qr` field (encode sendiri ke terminal via `qrcode-terminal`)                   |
| `client.on('ready', ...)`                      | `connection.update` → `connection === 'open'`                                                         |
| `client.on('authenticated', ...)`              | `creds.update` (simpan via `useMultiFileAuthState` atau Postgres store)                               |
| `client.on('disconnected', ...)`               | `connection.update` → `connection === 'close'` + inspect `DisconnectReason`                           |
| `client.on('message', ...)`                    | `messages.upsert` dengan filter `type === 'notify'` & `!m.key.fromMe`                                 |
| `client.on('change_state', ...)`               | Tidak ada padanan — cukup log `connection.update`                                                     |
| `msg.reply(text)`                              | `sock.sendMessage(jid, { text }, { quoted: m })`                                                      |
| `client.sendMessage(jid, new List(...))`       | `sock.sendMessage(jid, { text, buttons, footer, headerType })` atau `templateButtons` / `listMessage` |
| `client.sendMessage('status@broadcast', text)` | `sock.sendMessage('status@broadcast', { text }, { statusJidList, backgroundColor, font })`            |
| `client.isRegisteredUser(jid)`                 | `sock.onWhatsApp([jid])`                                                                              |
| `msg.getContact()` / `contact.number`          | Parse sendiri dari `m.key.remoteJid` (`jidDecode`)                                                    |
| `MessageTypes.BUTTONS_RESPONSE`                | `m.message.buttonsResponseMessage.selectedButtonId`                                                   |
| `MessageTypes.LIST_RESPONSE`                   | `m.message.listResponseMessage.singleSelectReply.selectedRowId`                                       |


**Catatan penting Baileys:**

- `useMultiFileAuthState('./auth')` untuk session; atau implement custom store di Postgres untuk stateless deploy.
- Gunakan `makeWASocket({ auth, printQRInTerminal: false, logger: pino(...), browser: ['Reminder BPS','Chrome','1.0'] })`.
- **Reconnect:** logika manual berdasarkan `lastDisconnect.error.output.statusCode`. `DisconnectReason.loggedOut` → stop; lainnya → reconnect dengan backoff yang sama (15s × 2^n, cap 5 menit, max 8).
- Baileys punya dukungan interactive button yang berbeda-beda tergantung versi WA MD; test dulu. Jika tidak stabil, **fallback default ke pesan teks + instruksi reply angka** — logika existing sudah siap menerima `"1"`/`"2"`/`"3"`/`"4"`.
- Deduplication: Baileys bisa kirim `messages.upsert` berulang untuk pesan lama saat startup → filter `m.messageTimestamp >= bootTimestamp`.

### E.2 Struktur Folder Rekomendasi

```
src/
├── app.ts                      # Composition root: load env, connect DB, init socket, wire handlers
├── config/
│   ├── env.ts                  # Zod schema + dotenv parse
│   ├── defaults.ts             # Templates & konstanta
│   └── time.ts                 # Real/simulated time (port dari existing)
├── infra/
│   ├── db/
│   │   ├── pool.ts             # pg Pool singleton
│   │   ├── migrations/         # SQL files berumur panjang (pakai node-pg-migrate atau umzug)
│   │   └── repositories/
│   │       ├── users.repo.ts
│   │       ├── attendance.repo.ts
│   │       ├── leaves.repo.ts
│   │       ├── holidays.repo.ts
│   │       ├── flowState.repo.ts
│   │       ├── pendingReminder.repo.ts
│   │       ├── autoResend.repo.ts
│   │       ├── rateLimit.repo.ts
│   │       └── settings.repo.ts
│   ├── wa/
│   │   ├── socket.ts           # createSocket(): makeWASocket + event wiring + reconnect policy
│   │   ├── authStore.ts        # multi-file or pg-based auth state
│   │   ├── send.ts             # sendText, sendInteractive, sendStatus + retry policy
│   │   └── parse.ts            # extractBody, getInteractivePayload, normalizePhone
│   ├── holidayApi.ts           # libur.deno.dev client
│   ├── http/
│   │   ├── server.ts           # health + metrics
│   │   └── auth.ts             # HEALTH_TOKEN guard
│   ├── logger.ts
│   └── metrics.ts
├── domain/
│   ├── reminder/
│   │   ├── scheduler.ts        # loop setInterval + catch-up
│   │   ├── dispatcher.ts       # decide targets & send (pure logic, testable)
│   │   └── autoResend.ts       # Fibonacci chain (DB-backed)
│   ├── attendance/
│   │   └── confirm.ts
│   ├── leave/
│   │   ├── flow.ts             # registration / leave / pause state machines
│   │   └── approval.ts
│   ├── holiday/
│   │   └── sync.ts
│   └── broadcast/
│       └── statusStory.ts
├── handlers/
│   ├── messageRouter.ts        # entry dari messages.upsert
│   ├── commands/
│   │   ├── user/               # help, status, jadwal, setwaktu, hari, nama, izin, maxpengingat, pause, resume, riwayat, rekapmingguan
│   │   └── admin/              # users, statuspegawai, adduser, removeuser, libur, setdefault, broadcast, test, waktu
│   ├── quickReply.ts           # 1/2/3/4
│   └── flows.ts                # resume registration/leave/pause flows
├── cron/
│   ├── dailyCleanup.ts         # 00:00
│   ├── backup.ts               # 02:00 (pg_dump spawn)
│   ├── holidaySync.ts          # 03:00
│   └── healthReport.ts         # 06:00
└── scripts/
    ├── import-users.ts
    └── migrate-from-wwebjs.ts  # optional: move .wwebjs_auth users → pg
```

**Prinsip layering:**

- `infra/`* bicara ke dunia luar (DB, WA, HTTP, cron).
- `domain/`* logika bisnis murni — **tidak** import Baileys langsung; tergantung interface `WaSender` yang dipenuhi oleh `infra/wa/send.ts`. Ini membuat unit test reminder dispatcher mudah (mock sender + clock).
- `handlers/`* glue antara inbound WA event dan domain service.
- State machine flow (`domain/leave/flow.ts`) konsumsi & produksi `flow_state` row — gampang di-test dengan in-memory repo.

### E.3 Catatan Migrasi & Risiko

- **Session WA lama (`.wwebjs_auth`) tidak bisa dipakai di Baileys** — perlu scan QR ulang sekali.
- **Interactive List/Button Baileys** bisa intermittent; default ke teks + instruksi balas angka untuk reliability. Logic parsing existing sudah handle keduanya.
- **Status broadcast** di Baileys butuh `statusJidList` (daftar JID penerima). Untuk meniru broadcast publik existing, kumpulkan JID semua user aktif → pass ke opsi `statusJidList`.
- **Type-checking:** sekalian migrasi ke TypeScript (opsional tapi disarankan, mengingat banyaknya placeholder/state).
- **Test** reminder dispatcher dengan fake clock: `time.configure({ time: '07:25', date: '2026-04-22' })` sudah ada.

---

## Critical Files (referensi saat implementasi ulang)

Yang paling padat logika bisnis dan wajib dibaca ulang saat port:

- `src/modules/scheduler.js` (loop, catch-up, status story, health report, weekly recap)
- `src/modules/autoResendDb.js` (rantai Fibonacci berbasis DB)
- `src/modules/handler.js` (router command, quick reply, state machine flow)
- `src/db/database.js` (skema + repo — jadikan panduan tabel & query)
- `src/modules/whatsapp.js` (retry + reconnect policy — porting langsung ke Baileys)
- `src/modules/holiday.js` (client API eksternal)
- `src/modules/adminStatus.js` (dashboard pegawai)
- `src/utils/messageBody.js` (mapping interactive id)
- `src/config/defaults.js` (semua template & konstanta — copy verbatim)

---

## Verifikasi (bila nanti diimplementasi)

1. **Simulasi reminder pagi:** `node src/app.ts --time 07:24 --date 2026-04-22 --speed 60` → 1 menit kemudian kirim reminder pagi ke semua user aktif non-admin/non-BOT, non-cuti, hari kerja match.
2. **Flow registrasi:** kirim pesan dari nomor baru → dapat `REGISTRATION_WELCOME`; kirim nama → user tersimpan + welcome + jadwal default.
3. **Quick reply `1`:** saat ada `pending_reminder_context` → `attendance_log` tercatat, auto-resend dihentikan, user dapat `CONFIRMED`.
4. **Fibonacci:** belum konfirmasi selama 5 menit → follow-up tier 1; terus hingga `max_followups` habis atau user konfirmasi.
5. **Leave approval:** `LEAVE_APPROVAL_REQUIRED=true`, user `#izin 2026-04-23 Sakit` → admin dapat pesan tombol; tekan Setujui → user dapat notifikasi + reminder dinonaktifkan.
6. **Holiday sync:** restart → log "Synced N national holidays"; `#jadwal` menampilkan upcoming.
7. **Reconnect:** matikan koneksi WA → setelah delay backoff, socket reconnect + admin dapat `BOT_RECONNECTED`.
8. **Daily health report:** jalankan pada jam 06:00 WITA (atau mock clock) → admin(s) dapat laporan berisi status WA/DB/uptime/user stats/absen kemarin.
9. **Backup:** `pg_dump` menghasilkan file di `data/backups/`, ukuran >32 bytes, file >7 hari terhapus.
10. **Metrics:** `GET /metrics` (dengan token) mengembalikan counter `reminders_sent_total{kind=...}` dan `messages_failed_total`.

