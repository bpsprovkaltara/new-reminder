# Pedoman Integrasi Notifikasi WhatsApp

Dokumen ini ditujukan untuk **tim pengembang aplikasi lain** yang ingin mengirim pesan WhatsApp ad-hoc melalui layanan `new-reminder`, tanpa perlu memiliki sesi WhatsApp sendiri.

Aplikasi Anda cukup memanggil REST API; pengiriman aktual dilakukan oleh worker `new-reminder` yang sudah terhubung ke WhatsApp.

---

## Ringkasan

| Aspek | Keterangan |
| --- | --- |
| Tujuan | Kirim pesan teks sekali jalan ke pegawai/user terdaftar |
| Protokol | HTTPS REST (`REMINDER_ROLE=web`) |
| Autentikasi | API key dengan scope `write` (kirim) dan `read` (cek status) |
| Pengiriman | Async via antrian Redis/BullMQ → worker Baileys |
| Penerima | Hanya nomor yang **sudah ada** di tabel `users` |
| Konten | Teks saja (maks. `NOTIFY_MESSAGE_MAX_LENGTH`, default 4096 karakter) |
| Konfirmasi hasil | Poll `GET /api/v1/notifications/:id` dan/atau webhook callback |

---

## Arsitektur singkat

```
Aplikasi Anda
    │  POST /api/v1/notifications (API key)
    ▼
new-reminder (web) ──► PostgreSQL (status QUEUED)
    │
    └──► Redis queue ──► new-reminder (worker) ──► WhatsApp
                              │
                              └──► POST callbackUrl (webhook, opsional)
```

**Penting:** proses `web` hanya menerima permintaan dan mengantrekan job. Proses `worker` (atau `all` di development) yang benar-benar mengirim pesan. Pastikan worker berjalan dan WhatsApp dalam status **connected**.

---

## Prasyarat

### Di sisi server `new-reminder`

1. **`REMINDER_ROLE=web`** berjalan dan dapat diakses aplikasi Anda (mis. `https://reminder.example.com`).
2. **`REMINDER_ROLE=worker`** (atau `all`) berjalan dengan sesi WhatsApp aktif.
3. **Redis** dan **PostgreSQL** tersedia (sama seperti reminder terjadwal).
4. Variabel env terkait notifikasi sudah di-set, terutama:
   - `NOTIFY_WEBHOOK_SECRET` — wajib jika Anda memakai webhook (untuk verifikasi tanda tangan).
   - `NOTIFY_DEFAULT_CALLBACK_URL` — opsional; dipakai bila request tidak menyertakan `callbackUrl`.
   - `NOTIFY_SLA_MINUTES` — default `15`; job yang tidak terkirim dalam window ini menjadi `EXPIRED`.

### Di sisi aplikasi Anda

1. **API key** dengan scope minimal `write` (untuk kirim) dan `read` (untuk cek status).
2. **Nomor penerima** sudah terdaftar sebagai user di `new-reminder` (admin dapat menambah via dashboard atau `POST /api/v1/users`).
3. **Endpoint webhook** (HTTPS direkomendasikan) jika ingin menerima callback otomatis.

---

## Langkah 1 — Dapatkan API key

1. Login ke dashboard `new-reminder` sebagai admin.
2. Buka **Settings → API keys**.
3. Buat key baru dengan scope **`read`** dan **`write`**.
4. Simpan string key (`nrk_...`) — **hanya ditampilkan sekali**.

Contoh header autentikasi:

```http
Authorization: Bearer nrk_<base64url>
```

Alternatif:

```http
X-Api-Key: nrk_<base64url>
```

API key **tidak** memerlukan header CSRF (berbeda dengan session cookie admin).

---

## Langkah 2 — Kirim notifikasi

### Permintaan

```http
POST /api/v1/notifications
Content-Type: application/json
Authorization: Bearer nrk_<key>
```

```json
{
  "phone": "6281234567890",
  "message": "Pengajuan cuti Anda telah disetujui.",
  "idempotencyKey": "cuti-app:req-8842:approved",
  "callbackUrl": "https://app.example.com/webhooks/new-reminder"
}
```

| Field | Wajib | Keterangan |
| --- | --- | --- |
| `phone` | ya | Nomor penerima (format di bawah) |
| `message` | ya | Isi pesan teks |
| `idempotencyKey` | tidak | Kunci unik **per API key Anda** (bukan global); permintaan ulang dengan key sama mengembalikan notifikasi yang sudah ada. Key milik aplikasi lain tidak pernah terlihat/bertabrakan dengan milik Anda |
| `callbackUrl` | tidak | URL webhook (`http`/`https`, tanpa kredensial di URL); jika kosong, dipakai `NOTIFY_DEFAULT_CALLBACK_URL` server (jika di-set). Host yang resolve ke alamat privat/loopback/link-local (mis. `127.0.0.1`, `169.254.169.254`, `10.x`, `192.168.x`) **ditolak** demi proteksi SSRF |

### Format nomor telepon

Nomor dinormalisasi ke format Indonesia `62xxxxxxxxxx`:

| Input | Hasil |
| --- | --- |
| `081234567890` | `6281234567890` |
| `6281234567890` | `6281234567890` |
| `+6281234567890` | `6281234567890` |

Nomor invalid → `400 invalid_phone`.  
Nomor valid tapi tidak terdaftar → `400 unknown_user`.

### Respons sukses (HTTP 200 setelah enqueue)

```json
{
  "ok": true,
  "notification": {
    "id": "clxyz123",
    "phone": "6281234567890",
    "message": "Pengajuan cuti Anda telah disetujui.",
    "status": "QUEUED",
    "lastError": null,
    "sentAt": null,
    "idempotencyKey": "cuti-app:req-8842:approved",
    "callbackUrl": "https://app.example.com/webhooks/new-reminder",
    "callbackStatus": null,
    "callbackAttempts": 0,
    "callbackedAt": null,
    "createdAt": "2026-06-20T04:00:00.000Z",
    "updatedAt": "2026-06-20T04:00:00.000Z"
  }
}
```

Simpan `notification.id` di database aplikasi Anda untuk pelacakan.

### Respons idempotensi (permintaan duplikat)

Jika `idempotencyKey` sudah pernah dipakai:

```json
{
  "ok": true,
  "deduplicated": true,
  "notification": { "...": "..." }
}
```

Tidak ada pesan WhatsApp baru yang dibuat.

---

## Langkah 3 — Pantau status

### Poll per ID

```http
GET /api/v1/notifications/{id}
Authorization: Bearer nrk_<key>
```

Scope: **`read`**

```json
{
  "notification": {
    "id": "clxyz123",
    "status": "SENT",
    "sentAt": "2026-06-20T04:00:05.000Z",
    "lastError": null,
    "...": "..."
  }
}
```

### List dengan filter

```http
GET /api/v1/notifications?phone=6281234567890&status=FAILED&take=50
Authorization: Bearer nrk_<key>
```

| Query | Keterangan |
| --- | --- |
| `phone` | Filter nomor |
| `status` | `QUEUED`, `SENT`, `FAILED`, `EXPIRED` |
| `take` | 1–200, default 50 |
| `cursor` | Pagination (dari `nextCursor` response sebelumnya) |

> **Isolasi data:** dengan API key, endpoint `GET /api/v1/notifications` dan `GET /api/v1/notifications/:id` hanya mengembalikan notifikasi yang **dibuat oleh API key Anda sendiri**. Notifikasi milik aplikasi/admin lain mengembalikan `404 not_found`.

### Siklus status

```
QUEUED ──► SENT          (pesan terkirim ke WhatsApp)
   │
   ├──► FAILED           (gagal kirim / enqueue / retry habis)
   │
   └──► EXPIRED           (melewati NOTIFY_SLA_MINUTES tanpa terkirim)
```

**Rekomendasi polling:** cek setiap 2–5 detik sampai status terminal (`SENT`, `FAILED`, `EXPIRED`), atau andalkan webhook saja.

---

## Langkah 4 — Terima webhook callback

Jika `callbackUrl` di-set (atau default server), worker `new-reminder` akan **POST** ke URL tersebut saat status terminal.

### Permintaan server ke aplikasi Anda

```http
POST https://app.example.com/webhooks/new-reminder
Content-Type: application/json
X-Signature: sha256=<hmac_hex>
X-Notification-Id: clxyz123
```

Body (contoh sukses):

```json
{
  "id": "clxyz123",
  "phone": "6281234567890",
  "status": "SENT",
  "event": "notification.sent",
  "sentAt": "2026-06-20T04:00:05.000Z",
  "error": null,
  "timestamp": "2026-06-20T04:00:05.100Z"
}
```

Body (contoh gagal):

```json
{
  "id": "clxyz123",
  "phone": "6281234567890",
  "status": "FAILED",
  "event": "notification.failed",
  "sentAt": null,
  "error": "WhatsApp not ready",
  "timestamp": "2026-06-20T04:00:10.000Z"
}
```

| Field `event` | Arti |
| --- | --- |
| `notification.sent` | Pesan berhasil dikirim |
| `notification.failed` | Pengiriman gagal |
| `notification.expired` | Job melewati SLA |

### Verifikasi tanda tangan (wajib)

Secret: nilai `NOTIFY_WEBHOOK_SECRET` yang sama di server `new-reminder` dan di aplikasi Anda (simpan sebagai env var, jangan hardcode).

Algoritma:

1. Baca **raw body** request (string UTF-8 persis seperti diterima).
2. Hitung `HMAC-SHA256(secret, rawBody)` → hex lowercase.
3. Bandingkan dengan header `X-Signature` format `sha256=<hex>`.

**Node.js (Express):**

```javascript
const crypto = require('node:crypto');

function verifyWebhook(rawBody, signatureHeader, secret) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
  if (!signatureHeader || signatureHeader.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
}

// Pastikan middleware membaca raw body untuk route webhook
app.post('/webhooks/new-reminder', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['x-signature'];
  if (!verifyWebhook(req.body.toString('utf8'), sig, process.env.NEW_REMINDER_WEBHOOK_SECRET)) {
    return res.status(401).send('invalid signature');
  }
  const payload = JSON.parse(req.body.toString('utf8'));
  // idempotent: update status di DB aplikasi berdasarkan payload.id
  res.status(200).json({ ok: true });
});
```

**Python (Flask):**

```python
import hmac
import hashlib

def verify_webhook(raw_body: bytes, signature_header: str, secret: str) -> bool:
    digest = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    expected = f"sha256={digest}"
    return hmac.compare_digest(expected, signature_header or "")

@app.post("/webhooks/new-reminder")
def webhook():
    raw = request.get_data()
    if not verify_webhook(raw, request.headers.get("X-Signature", ""), os.environ["NEW_REMINDER_WEBHOOK_SECRET"]):
        return {"error": "invalid signature"}, 401
    payload = request.get_json()
    # proses payload["id"], payload["status"], ...
    return {"ok": True}, 200
```

### Retry webhook

Server mencoba ulang webhook hingga `NOTIFY_WEBHOOK_MAX_ATTEMPTS` (default 5) dengan backoff eksponensial. Endpoint Anda harus:

- Merespons **HTTP 2xx** jika payload diterima dan diproses (atau di-queue internal).
- **Idempotent** — callback yang sama bisa datang lebih dari sekali; gunakan `id` notifikasi sebagai kunci deduplikasi.

---

## Kode error API

| HTTP | `error` | Penyebab |
| --- | --- | --- |
| 400 | `phone_message_required` | `phone` atau `message` kosong |
| 400 | `message_too_long` | Melebihi `NOTIFY_MESSAGE_MAX_LENGTH` |
| 400 | `invalid_phone` | Format nomor tidak valid |
| 400 | `unknown_user` | Nomor belum terdaftar di `users` |
| 400 | `invalid_callback_url` | `callbackUrl` bukan http(s) valid, memuat kredensial, atau host resolve ke alamat privat/internal (proteksi SSRF) |
| 401 | `invalid_api_key` | API key salah atau dicabut |
| 403 | `forbidden` | Scope API key tidak cukup |
| 404 | `not_found` | ID notifikasi tidak ada |
| 503 | `enqueue_failed` | Gagal menulis ke antrian Redis (cek koneksi Redis) |
| 503 | `callback_dns_unavailable` | DNS host `callbackUrl` timeout (3 detik) atau gagal sementara; notifikasi tidak disimpan, ulangi request |

---

## Praktik terbaik

1. **Selalu kirim `idempotencyKey`** — format disarankan: `{app}:{entity-id}:{action}` agar retry HTTP aman.
2. **Jangan kirim ke nomor sembarangan** — hanya user yang sudah didaftarkan admin; sinkronkan daftar user jika aplikasi Anda punya master data pegawai.
3. **Verifikasi webhook sebelum memproses** — tolak request tanpa signature valid.
4. **Tangani status terminal** — jangan anggap `QUEUED` = terkirim; tunggu `SENT` atau webhook.
5. **Batasi panjang pesan** — WhatsApp praktis ~4096 karakter; hindari HTML/markdown kecuali penerima memahami format teks biasa.
6. **Throttle di sisi Anda** — worker sudah membatasi interval antar pesan ke nomor yang sama; hindari burst ribuan request sekaligus.
7. **Simpan mapping `idempotencyKey` ↔ `notification.id`** di aplikasi Anda untuk audit dan support.

---

## Contoh alur lengkap (curl)

```bash
BASE=https://reminder.example.com
KEY=nrk_your_api_key_here

# 1. Kirim
curl -sS -X POST "$BASE/api/v1/notifications" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "6281234567890",
    "message": "Dokumen Anda siap diunduh.",
    "idempotencyKey": "docs:file-99:ready",
    "callbackUrl": "https://app.example.com/webhooks/new-reminder"
  }'

# 2. Poll status (ganti ID)
curl -sS "$BASE/api/v1/notifications/clxyz123" \
  -H "Authorization: Bearer $KEY"
```

---

## Troubleshooting

| Gejala | Kemungkinan penyebab | Tindakan |
| --- | --- | --- |
| Status tetap `QUEUED` lama | Worker mati atau WhatsApp disconnect | Cek `GET /api/v1/status` di dashboard; pastikan worker hidup |
| `FAILED` + `WhatsApp not ready` | Sesi WhatsApp putus | Re-pair worker; lihat runbook deployment |
| `EXPIRED` | Antrian penuh / worker down > SLA | Perbaiki worker; kirim ulang dengan `idempotencyKey` baru |
| `unknown_user` | Pegawai belum di-import | `POST /api/v1/users` atau bulk CSV via admin |
| Webhook tidak sampai | URL salah / firewall / TLS | Test endpoint manual; cek log worker |
| Webhook gagal verifikasi | Secret tidak sama / body ter-parse ulang | Gunakan raw body; samakan `NOTIFY_WEBHOOK_SECRET` |
| `enqueue_failed` | Redis down | Perbaiki `REDIS_URL` / layanan Redis |

---

## Referensi terkait

- [API reference — Notifications](api.md#notifikasi) — detail endpoint
- [Operations](operations.md) — menjalankan role `web`/`worker`, insiden WhatsApp disconnect

Untuk pertanyaan operasional (menambah user, status WhatsApp), hubungi admin `new-reminder` di organisasi Anda.
