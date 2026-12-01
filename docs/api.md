# API new-reminder

## Summary

Base URL endpoint `/api/v1/*`: `http://localhost:3000` pada role web atau all. Port mengikuti konfigurasi PORT.

Endpoint health tersedia pada semua role di port masing-masing.

Field permintaan dan respons API memakai `camelCase`. Payload reminder
memakai `messageTemplate`, `teamId`, `maxFollowups` dan `isActive`; payload
pengguna memakai `reminderPagi`, `reminderSore`, `hariKerja`, `maxFollowups`,
dan `isActive`. `hariKerja` adalah array angka hari (`0` Minggu sampai `6`
Sabtu). Nama kolom database boleh snake_case di internal; nama itu bukan
bagian kontrak API.

## Authentication

Endpoint API menerima dua mekanisme autentikasi:

### Cookie session (admin dashboard)

Login melalui `POST /api/v1/auth/login`; server menetapkan tiga cookie:

- `web_access` — JWT access HttpOnly; TTL default 15 menit.
- `web_refresh` — token acak HttpOnly berotasi, disimpan sebagai hash; TTL default 7 hari.
- `web_csrf` — terbaca JavaScript; nilainya dikirim pada header `X-CSRF-Token` untuk mutasi.

**CSRF**: permintaan `POST`, `PUT`, `PATCH`, `DELETE` yang memakai sesi cookie harus menyertakan:

```
X-CSRF-Token: <value of web_csrf cookie>
```

Header yang hilang/tidak cocok ditolak dengan 403.

### API key

Kirim API key pada setiap request sebagai:

```
Authorization: Bearer nrk_<base64url>
```

atau:

```
X-Api-Key: nrk_<base64url>
```

API key berscope `read` untuk GET dan `write` untuk mutasi. Autentikasi API key tidak membutuhkan CSRF.

---

## Health and observability

### GET /livez

Probe liveness tanpa autentikasi.

**Respons 200:**

```json
{ "status": "live", "role": "all" }
```

```bash
curl http://localhost:3000/livez
```

---

### GET /readyz

Probe readiness memeriksa koneksi DB/Redis; role worker/all juga memeriksa koneksi WhatsApp. Tanpa autentikasi.

**Respons 200:**

```json
{
  "status": "ready",
  "role": "worker",
  "checks": {
    "db": "ok",
    "redis": "ok",
    "whatsapp": "ok"
  }
}
```

**Respons 503** bila salah satu pemeriksaan gagal:

```json
{
  "status": "not_ready",
  "role": "worker",
  "checks": {
    "db": "ok",
    "redis": "ok",
    "whatsapp": "connecting"
  }
}
```

```bash
curl http://localhost:3000/readyz
```

---

### GET /health

Detail health termasuk state scheduler; dapat dilindungi HEALTH_TOKEN.

**Autentikasi:** `Authorization: Bearer <HEALTH_TOKEN>` bila HEALTH_TOKEN dikonfigurasi.

**Respons 200:**

```json
{
  "status": "ok",
  "role": "all",
  "uptime": 3600,
  "scheduler": { "lastTick": "2026-05-02T06:00:00.000Z" },
  "checks": { "db": "ok", "redis": "ok", "whatsapp": "ok" }
}
```

```bash
curl -H "Authorization: Bearer <HEALTH_TOKEN>" http://localhost:3000/health
```

---

### GET /metrics

Format teks Prometheus tanpa autentikasi.

```bash
curl http://localhost:3000/metrics
```

---

## Sesi admin

### POST /api/v1/auth/login

Rate limit default 20 request/60 detik per IP. Menetapkan cookie web_access, web_refresh dan web_csrf.

**Body permintaan:**

```json
{ "email": "admin@example.com", "password": "StrongPassword123!" }
```

**Respons 200:**

```json
{ "ok": true }
```

**Respons 401:** kredensial tidak valid.

```bash
curl -c cookies.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"StrongPassword123!"}'
```

---

### POST /api/v1/auth/refresh

Merotasi token refresh dari cookie web_refresh dan menerbitkan ketiga cookie baru.

**Autentikasi:** cookie web_refresh HttpOnly yang ditetapkan saat login.

**Respons 200:**

```json
{ "ok": true }
```

**Respons 401:** token tidak valid/kedaluwarsa atau family dicabut.

```bash
curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/api/v1/auth/refresh
```

---

### POST /api/v1/auth/logout

Mencabut refresh token aktif dan menghapus cookie auth.

**Autentikasi:** sesi cookie
**CSRF:** `X-CSRF-Token` header wajib

**Respons 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/auth/logout \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/auth/me

Mengembalikan identitas admin yang terautentikasi.

**Autentikasi:** sesi cookie atau API key

**Respons 200:**

```json
{
  "id": "cuid_abc123",
  "email": "admin@example.com"
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/auth/me
```

---

## Reminder

### GET /api/v1/reminders

Daftar definisi reminder.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
[
  {
    "id": "pagi",
    "title": "Reminder Pagi",
    "time": "07:25",
    "days": [1, 2, 3, 4, 5],
    "messageTemplate": "Selamat pagi {name}, jangan lupa absen!",
    "target": "all_active",
    "maxFollowups": 1,
    "isActive": true,
    "teamId": null
  }
]
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders
```

---

### GET /api/v1/reminders/:id

Satu definisi reminder beserta peserta.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
{
  "id": "pagi",
  "title": "Reminder Pagi",
  "time": "07:25",
  "days": [1, 2, 3, 4, 5],
  "messageTemplate": "Selamat pagi {name}!",
  "target": "all_active",
  "maxFollowups": 1,
  "isActive": true,
  "participants": []
}
```

**Respons 404:** reminder tidak ditemukan.

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/pagi
```

---

### POST /api/v1/reminders

Membuat atau upsert definisi reminder.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:**

```json
{
  "id": "sore",
  "title": "Reminder Sore",
  "time": "16:05",
  "days": [1, 2, 3, 4, 5],
  "messageTemplate": "Selamat sore {name}, jangan lupa absen pulang!",
  "target": "all_active",
  "maxFollowups": 2,
  "isActive": true
}
```

Field target, maxFollowups dan isActive opsional; default all_active, 1 dan true.

**Respons 200:** definisi hasil create/update dengan bentuk sama seperti GET.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"id":"sore","title":"Reminder Sore","time":"16:05","days":[1,2,3,4,5],"messageTemplate":"Selamat sore {name}!"}'
```

---

### PATCH /api/v1/reminders/:id

Memperbarui sebagian field definisi reminder.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:** subset field berikut:

```json
{ "isActive": false, "maxFollowups": 3 }
```

**Respons 200:** definisi yang diperbarui.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

### PATCH /api/v1/reminders/:id/active

Mengubah status aktif reminder.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:**

```json
{ "isActive": true }
```

**Respons 200:** definisi yang diperbarui.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore/active \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":true}'
```

---

### GET /api/v1/reminders/:id/participants

Daftar nomor peserta custom suatu reminder.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
{ "phones": ["628120000001", "628120000002"] }
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/sore/participants
```

---

### POST /api/v1/reminders/:id/participants

Menambahkan nomor peserta custom.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:**

```json
{ "phones": ["628120000001", "628120000002"] }
```

**Respons 200:**

```json
{ "added": 2 }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/sore/participants \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phones":["628120000001"]}'
```

---

### DELETE /api/v1/reminders/:id/participants/:phone

Menghapus satu nomor dari peserta reminder.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Respons 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X DELETE \
  http://localhost:3000/api/v1/reminders/sore/participants/628120000001 \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### POST /api/v1/reminders/:id/test

Mengantrekan reminder test ad-hoc untuk nomor tertentu. Test ad-hoc tidak memakai dedup reminder terjadwal: boleh diulang, dan tidak memblokir reminder terjadwal nomor itu hari yang sama.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:**

```json
{ "phone": "628120000001" }
```

**Respons 200:**

```json
{ "ok": true, "deliveryId": "clx..." }
```

**Error:** `400 phone_required` / `400 unknown_user`, `404 not_found`, `503 dispatch_failed` (dispatch gagal; delivery yang sudah dibuat dicatat `FAILED`, aman diulang). Setiap test yang berhasil dicatat di audit admin (`reminder_test`)..

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/pagi/test \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001"}'
```

---

## Pengguna

### GET /api/v1/users

Daftar pengguna dengan pencarian/pagination opsional.

**Autentikasi:** sesi cookie atau API key (`read`)

**Parameter query:**


| Parameter  | Tipe    | Keterangan                        |
| ------ | ------- | ---------------------------------- |
| `q`    | string  | Cari nama atau nomor (opsional) |
| `take` | integer | Ukuran halaman, maksimum 200 (default 50)    |
| `skip` | integer | Offset pagination (default 0)  |


**Respons 200:**

```json
[
  {
    "phone": "628120000001",
    "name": "Budi Santoso",
    "role": "user",
    "isActive": true,
    "reminderPagi": "07:25",
    "reminderSore": "16:05",
    "hariKerja": [1, 2, 3, 4, 5],
    "maxFollowups": 1
  }
]
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/users?q=budi&take=20"
```

---

### POST /api/v1/users

Membuat pengguna.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:**

```json
{
  "phone": "628120000001",
  "name": "Budi Santoso",
  "role": "user"
}
```

Field role opsional; default role yang sudah ada, atau `user` untuk nomor baru. `role` hanya boleh dikirim sesi admin; API key yang mengirim `role` dibalas `403 forbidden`.

**Respons 201:** objek pengguna baru.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001","name":"Budi Santoso"}'
```

---

### PATCH /api/v1/users/:phone

Memperbarui sebagian field pengguna.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib) atau API key (`write`)

**Body permintaan:** subset field berikut:

```json
{
  "name": "Budi S.",
  "role": "admin",
  "reminderPagi": "07:30",
  "reminderSore": "16:00",
  "hariKerja": [1, 2, 3, 4, 5],
  "maxFollowups": 2,
  "isActive": false
}
```

`role` hanya boleh dikirim sesi admin; API key yang mengirim `role` dibalas `403 forbidden`.

**Respons 200:** objek pengguna yang diperbarui.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/users/628120000001 \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

## Pengiriman

### GET /api/v1/deliveries

Daftar delivery dengan filter dan pagination cursor.

**Autentikasi:** sesi cookie atau API key (`read`)

**Parameter query:**


| Parameter        | Tipe                | Keterangan                                         |
| ------------ | ------------------- | --------------------------------------------------- |
| `date`       | string (YYYY-MM-DD) | Filter tanggal tepat                                |
| `dateFrom`   | string (YYYY-MM-DD) | Awal rentang tanggal                                 |
| `dateTo`     | string (YYYY-MM-DD) | Akhir rentang tanggal                                   |
| `reminderId` | string              | Filter ID reminder                    |
| `phone`      | string              | Filter nomor                              |
| `status`     | string              | `QUEUED`, `SENT`, `FAILED`, `SKIPPED`, atau `EXPIRED` |
| `take`       | integer             | Ukuran halaman (default 50)                              |
| `cursor`     | string              | Cursor respons sebelumnya untuk halaman lanjut         |


**Respons 200:**

```json
{
  "items": [
    {
      "id": "clxxx",
      "phone": "628120000001",
      "date": "2026-05-02",
      "reminderId": "pagi",
      "kind": "INITIAL",
      "followupSeq": 0,
      "slotTime": "07:25",
      "status": "SENT",
      "sentAt": "2026-05-02T00:26:10.000Z",
      "createdAt": "2026-05-02T00:25:00.000Z"
    }
  ],
  "nextCursor": "clyyy"
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/deliveries?date=2026-05-02&status=FAILED"
```

---

## Jadwal

### GET /api/v1/schedule/today

Definisi reminder aktif untuk hari operasi ini.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
{
  "date": "2026-08-14",
  "reminders": [
    {
      "id": "pagi",
      "title": "Reminder Pagi",
      "time": "07:25",
      "days": [1, 2, 3, 4, 5],
      "isActive": true
    }
  ]
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/schedule/today
```

---

## Administrasi

Endpoint pengelolaan admin berikut memerlukan sesi cookie admin; API key tidak diterima. Endpoint operasional yang menerima API key diberi keterangan terpisah.

### GET /api/v1/audit-logs

Seratus entri audit terakhir.

**Autentikasi:** hanya sesi cookie

**Respons 200:**

```json
{
  "logs": [
    {
      "id": "clzzz",
      "actorAdminId": "claaa",
      "actorApiKeyId": null,
      "action": "reminder.update",
      "targetType": "ReminderDefinition",
      "targetId": "pagi",
      "metadata": {},
      "createdAt": "2026-05-02T10:00:00.000Z"
    }
  ]
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/audit-logs
```

---

### GET /api/v1/api-keys

Daftar API key aktif yang belum dicabut.

**Autentikasi:** hanya sesi cookie

**Respons 200:**

```json
{
  "keys": [
    {
      "id": "clbbb",
      "name": "CI integration",
      "keyPrefix": "nrk_abc",
      "scopes": ["read"],
      "createdAt": "2026-05-01T00:00:00.000Z"
    }
  ]
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/api-keys
```

---

### POST /api/v1/api-keys

Membuat API key; nilai lengkap hanya ditampilkan sekali dan harus disimpan secara aman.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib)

**Body permintaan:**

```json
{ "name": "CI integration", "scopes": ["read"] }
```

Field scopes opsional; default [read], nilai yang diterima read/write.

**Respons 201:**

```json
{
  "id": "clbbb",
  "name": "CI integration",
  "key": "nrk_<base64url>",
  "keyPrefix": "nrk_abc",
  "scopes": ["read"]
}
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/api-keys \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"name":"CI integration","scopes":["read"]}'
```

---

### POST /api/v1/api-keys/:id/revoke

Mencabut API key segera.

**Autentikasi:** sesi cookie (`X-CSRF-Token` wajib)

**Respons 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/api-keys/clbbb/revoke \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/overview

Ringkasan dashboard: tanggal, statistik, reminder aktif, delivery per status, kegagalan terbaru dan sinyal operasi berupa outreach block/depth antrean.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
{
  "date": "2026-05-02",
  "stats": {
    "totalUsers": 120,
    "activeUsers": 115,
    "onLeaveToday": 2,
    "completionSummary": [{ "reminderId": "pagi", "title": "Reminder Pagi", "count": 40 }]
  },
  "activeReminders": [
    { "id": "pagi", "title": "Reminder Pagi", "time": "07:25", "target": "all_active" }
  ],
  "inactiveReminderCount": 1,
  "totalReminders": 3,
  "deliveryCounts": {
    "QUEUED": 0,
    "SENT": 98,
    "FAILED": 3,
    "SKIPPED": 12,
    "EXPIRED": 2
  },
  "recentFailures": [
    {
      "id": "clxxx",
      "phone": "628120000099",
      "date": "2026-05-02",
      "reminderId": "pagi",
      "status": "FAILED",
      "lastError": "WhatsApp not connected",
      "skipReason": null,
      "updatedAt": "2026-05-02T00:26:00.000Z"
    }
  ],
  "ops": {
    "reachoutBlockedCount": 1,
    "reachoutRestrictedToday": 4,
    "outboundQueueDepth": 12,
    "queueCounts": { "waiting": 3, "active": 1, "delayed": 8, "failed": 0 }
  }
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/overview
```

---

### GET /api/v1/ops/reachout-blocks

Daftar nomor yang diblokir setelah ack 463 WhatsApp beserta TTL tersisa.

**Autentikasi:** sesi cookie (hanya admin)

**Respons 200:**

```json
{
  "blocks": [
    {
      "phone": "628120000099",
      "ttlMs": 3500000,
      "expiresAt": "2026-05-02T01:30:00.000Z"
    }
  ]
}
```

---

### DELETE /api/v1/ops/reachout-blocks/:phone

Menghapus reach-out block secara manual agar outreach dilanjutkan; menulis audit reachout_block_clear.

**Autentikasi:** sesi cookie (admin) + CSRF

```bash
curl -X DELETE -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  http://localhost:3000/api/v1/ops/reachout-blocks/628120000099
```

---

### GET /api/v1/analytics/completions

Analitik konfirmasi ringan untuk tanggal operasi.

**Autentikasi:** sesi cookie atau API key (`read`)

**Respons 200:**

```json
{
  "date": "2026-05-02",
  "sent": 98,
  "completed": 40,
  "completionRate": 0.408,
  "byReminder": [{ "reminderId": "pagi", "title": "Reminder Pagi", "completions": 40 }]
}
```

---

### Hari libur dan cuti

| Metode | Path | Autentikasi | Catatan |
| --- | --- | --- | --- |
| `GET` | `/api/v1/holidays?limit=30` | read | Libur mendatang dan jumlah nasional/manual |
| `POST` | `/api/v1/holidays` | admin + CSRF | Body: `{ date, name, isNational? }` |
| `DELETE` | `/api/v1/holidays/:date` | admin + CSRF | Hapus data operasional dari DB |
| `GET` | `/api/v1/leaves?take=50` | read | Cuti terbaru; ?phone= untuk satu pengguna |
| `POST` | `/api/v1/leaves` | admin + CSRF | Body: `{ phone, startDate, endDate, reason? }` |
| `POST` | `/api/v1/leaves/:id/cancel` | admin + CSRF | Mengubah status cuti menjadi cancelled |

DELETE reminder menonaktifkan isActive dan memberi softDeleted=true bila riwayat delivery ada; tanpa riwayat, menghapus dan memberi softDeleted=false.

---

### GET /api/v1/wa/qr

QR / pairing status sesi WhatsApp, untuk dashboard admin.

**Autentikasi:** sesi cookie **admin** — read-scoped API key sengaja **tidak**
boleh mengambil endpoint ini (vektor account-takeover: memindai QR =
menautkan perangkat ke akun WhatsApp).

**Respons** — status koneksi worker; saat worker tidak terjangkau semua
field berisi null/false:

```json
{
  "connected": false,
  "qr": "2@AbCd...",
  "dataUrl": "data:image/png;base64,...",
  "generatedAt": "2026-09-15T06:00:00.000Z",
  "pairing": {
    "enabled": true,
    "phone": "62812xxxx",
    "code": "ABCD-1234",
    "generatedAt": "2026-09-15T06:00:00.000Z"
  }
}
```

## Notifikasi

Pesan teks WhatsApp ad-hoc hanya untuk pengguna terdaftar. Delivery asinkron melalui BullMQ; worker memakai sesi WhatsApp terhubung.

**Panduan integrasi eksternal:** [notification-integration-guide.md](notification-integration-guide.md)

### POST /api/v1/notifications

Mengantrekan notifikasi.

**Autentikasi:** API key (`write`) atau sesi cookie + CSRF

**Body permintaan:**

```json
{
  "phone": "628120000001",
  "message": "Pengajuan Anda telah disetujui.",
  "idempotencyKey": "my-app:req-123:approved",
  "callbackUrl": "https://your-app.example/webhooks/whatsapp"
}
```

| Field | Wajib | Keterangan |
| --- | --- | --- |
| `phone` | ya | Nomor penerima (08…, 62…, atau +62…) |
| `message` | ya | Teks polos; maksimum NOTIFY_MESSAGE_MAX_LENGTH (default 4096) |
| `idempotencyKey` | tidak | Kunci dedup dalam scope API key; duplikat mengembalikan notifikasi existing. Sesi admin memakai scope null |
| `callbackUrl` | tidak | Callback HTTP(S) tervalidasi; fallback NOTIFY_DEFAULT_CALLBACK_URL jika dikonfigurasi |

**Respons 200:**

```json
{
  "ok": true,
  "notification": {
    "id": "clxxx",
    "phone": "628120000001",
    "message": "Pengajuan Anda telah disetujui.",
    "status": "QUEUED",
    "sentAt": null,
    "lastError": null,
    "idempotencyKey": "my-app:req-123:approved",
    "callbackUrl": "https://your-app.example/webhooks/whatsapp",
    "callbackStatus": null,
    "callbackAttempts": 0,
    "callbackedAt": null,
    "createdAt": "2026-06-20T04:00:00.000Z",
    "updatedAt": "2026-06-20T04:00:00.000Z"
  }
}
```

**Error:** `400 phone_message_wajib`, `message_too_long`, `invalid_phone`, `unknown_user`, `invalid_callback_url`, `unsafe_callback_url`; `503 enqueue_failed`, `callback_dns_unavailable`

`unsafe_callback_url`: callbackUrl menunjuk loopback/IP privat/link-local/metadata, host-nya tidak ada di DNS, atau memakai kredensial embedded — ditolak saat request (guard SSRF dijalankan ulang di worker sebelum pengiriman).

`callback_dns_unavailable`: DNS host callbackUrl tidak menjawab dalam 3 detik atau gagal sementara. Notifikasi tidak disimpan; ulangi request. Di worker, kegagalan DNS sementara dicatat `callbackStatus: failed` dan job webhook di-retry, bukan `blocked`.

```bash
curl -X POST http://localhost:3000/api/v1/notifications \
  -H "Authorization: Bearer nrk_<key>" \
  -H "Content-Type: application/json" \
  -d '{"phone":"628120000001","message":"Halo dari integrasi."}'
```

---

### GET /api/v1/notifications/:id

Membaca status notifikasi berdasarkan ID.

**Autentikasi:** API key (`read`) atau sesi cookie

**Respons 200:**

```json
{
  "notification": {
    "id": "clxxx",
    "status": "SENT",
    "sentAt": "2026-06-20T04:00:05.000Z",
    "...": "..."
  }
}
```

**Respons 404:** `not_found`

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/notifications/clxxx
```

---

### GET /api/v1/notifications

Daftar notifikasi dengan filter/pagination cursor.

**Autentikasi:** API key (`read`) atau sesi cookie

**Parameter query:**

| Parameter | Tipe | Keterangan |
| --- | --- | --- |
| `phone` | string | Filter nomor |
| `status` | string | `QUEUED`, `SENT`, `FAILED`, `EXPIRED` |
| `take` | integer | Ukuran halaman, maksimum 200 (default 50) |
| `cursor` | string | Cursor dari nextCursor sebelumnya |

**Respons 200:**

```json
{
  "items": [ { "id": "clxxx", "status": "SENT", "...": "..." } ],
  "nextCursor": "clyyy"
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/notifications?status=FAILED&take=20"
```

---

## Tim

Semua route berada di /api/v1. GET menerima read-scoped API key atau sesi cookie; mutasi menerima write-scoped API key atau sesi + CSRF.

| Metode | Path | Body / respons utama |
|---|---|---|
| GET | `/api/v1/teams` | `{teams:[...]}` |
| GET | `/api/v1/teams/:id` | `{team,members}`; 404 bila tidak ditemukan |
| GET | `/api/v1/teams/:id/members` | `{members:[...]}` |
| POST | `/api/v1/teams` | id/name; `{ok:true,team}` |
| PATCH | `/api/v1/teams/:id` | name; `{ok:true,team}` |
| DELETE | `/api/v1/teams/:id` | `{ok:true}` |
| POST | `/api/v1/teams/:id/members` | phones; tambah anggota, `{ok:true,...result}` |
| PUT | `/api/v1/teams/:id/members` | phones; ganti anggota, `{ok:true,...result}` |
| DELETE | `/api/v1/teams/:id/members/:phone` | `{ok:true}` |

ID 1–64 karakter harus diawali huruf kecil/angka, sisanya huruf kecil/angka/underscore/hyphen; field wajib yang kosong memberi missing_fields/name_required/phones_required. Nomor dinormalisasi dan hasil bulk mencatat nomor invalid/unknown/duplicate; detail respons mengikuti routes/teams.ts.

## Impor pengguna dan status operasi

`POST /api/v1/users/bulk` menerima `{"csv":"phone,name\\n<nomor>,<nama>"}`. Auth write atau sesi+CSRF; CSV kosong memberi 400 csv_required, >65536 karakter memberi 413 csv_too_large. Nomor dinormalisasi/dedup lalu upsert; respons `{ok:true,summary:{total,unique,inserted,updated,skipped,failed,skippedRows,errors}}`. Audit mencatat user_bulk_upsert. Jangan menyalin CSV pegawai ke contoh/dokumen/log.

`GET /api/v1/status` memakai read auth dan mem-proxy worker health dengan timeout 3 detik. Respons memuat whatsapp, reconnectAttempts, adminPhone, pairing.enabled/phone/code/generatedAt; worker tidak terjangkau memberi whatsapp=unreachable, counts nol dan pairing null/false. Payload bisa sensitif: jangan log/publikasikan pairing. Endpoint WhatsApp QR admin tersendiri mempunyai pembatasan yang berbeda.

## Webhook

Saat delivery mencapai state terminal SENT/FAILED/EXPIRED, worker POST ke callbackUrl:

**Header:**

```
Content-Type: application/json
X-Signature: sha256=<hmac_sha256_hex>
X-Notification-Id: <notification id>
```

**Contoh body:**

```json
{
  "id": "clxxx",
  "phone": "628120000001",
  "status": "SENT",
  "event": "notification.sent",
  "sentAt": "2026-06-20T04:00:05.000Z",
  "error": null,
  "timestamp": "2026-06-20T04:00:05.100Z"
}
```

Verifikasi X-Signature dengan NOTIFY_WEBHOOK_SECRET: HMAC-SHA256 atas raw JSON body. Contoh lengkap ada di [panduan integrasi](notification-integration-guide.md).

## References

[Database](database.md), [arsitektur](architecture.md), [operasional](operations.md), dan [integrasi notifikasi](notification-integration-guide.md). Source routes kanonik ada di `apps/api/src/domain/web/routes/`; auth/schema/mappers serta test menentukan kontrak.
