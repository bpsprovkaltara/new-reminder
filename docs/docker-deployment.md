# Docker Deployment (VPS)

Panduan ini menjalankan stack reminder dengan `docker compose`: PostgreSQL, Redis, **scheduler** (enqueue + HTTP), **worker** (Baileys + konsumer antrian), dan opsional **reminder-web** (Fastify + SPA statis). Volume session WhatsApp **hanya** dipasang pada worker.

---

## 1. Persiapan server

- Install Docker Engine + Docker Compose plugin (minimal Docker 24+).
- Buka port host sesuai mapping di `docker-compose.yml`:
  - `3000` → scheduler health endpoint
  - `3001` → worker health endpoint (dipetakan dari container port `3000`)
  - `3002` → **reminder-web** (dashboard + REST, container port `3000`)
- Untuk PostgreSQL eksternal, hapus service `postgres` dari compose dan override `DATABASE_URL` ke host eksternal.

---

## 2. Siapkan environment file

```bash
cp .env.example .env
```

Edit `.env` dan isi minimal:

| Variabel | Keterangan |
|----------|------------|
| `PRIMARY_ADMIN` | Nomor WhatsApp admin utama (format `628xxxx`) |
| `BOT_PHONE` | Nomor bot (opsional, tapi direkomendasikan) |
| `HEALTH_TOKEN` | Token untuk mengamankan endpoint health di produksi |
| `DATABASE_URL` | Diabaikan untuk container — di-override dari `docker-compose.yml` |
| `REDIS_URL` | Diabaikan untuk container — di-override ke `redis://redis:6379` |
| `WEB_JWT_ACCESS_SECRET` / `WEB_JWT_REFRESH_SECRET` | **Wajib** jika menjalankan `reminder-web` — masing-masing ≥32 karakter |
| `WEB_TRUST_PROXY` | `true` di compose untuk web (reverse proxy) |

> **Kredensial database compose:** `docker-compose.yml` menggunakan `postgresql://reminder:reminder@postgres:5432/new_reminder`. Variabel `DATABASE_URL` dan `REDIS_URL` di `.env` hanya berlaku saat menjalankan lokal tanpa Docker.

Variabel `REMINDER_ROLE` sudah diset per service di compose (`scheduler` / `worker` / `web`); tidak perlu di `.env`.

---

## 3. Build dan jalankan

```bash
docker compose up -d --build
```

Cek status semua service:

```bash
docker compose ps
```

Ikuti log secara real-time:

```bash
docker compose logs -f reminder-scheduler
docker compose logs -f reminder-worker
```

---

## 4. Pairing WhatsApp pertama kali

1. Buka log worker:
   ```bash
   docker compose logs -f reminder-worker
   ```
2. QR code muncul di log — scan dengan WhatsApp yang akan dipakai sebagai bot.
3. Session auth tersimpan di volume `baileys_auth` yang **hanya** dipasang pada worker.
4. Setelah scan berhasil, `/readyz` worker akan mengembalikan `200`.

---

## 5. Operasional harian

Restart layanan (mis. setelah update config):

```bash
docker compose restart reminder-scheduler reminder-worker reminder-web
```

Update versi aplikasi:

```bash
docker compose down
docker compose up -d --build
```

Stop seluruh stack:

```bash
docker compose down
```

Stop dan hapus semua data (termasuk volume):

```bash
docker compose down -v
```

---

## 6. Health check dan observability

| URL | Keterangan |
|-----|------------|
| `http://<server-ip>:3000/livez` | Scheduler — proses hidup (tanpa cek dependensi) |
| `http://<server-ip>:3000/readyz` | Scheduler — DB + Redis ready |
| `http://<server-ip>:3000/health` | Scheduler — ringkasan status |
| `http://<server-ip>:3000/metrics` | Scheduler — metrik Prometheus |
| `http://<server-ip>:3001/livez` | Worker — proses hidup |
| `http://<server-ip>:3001/readyz` | Worker — DB + Redis + WhatsApp ready |
| `http://<server-ip>:3001/health` | Worker — ringkasan status |
| `http://<server-ip>:3002/livez` | **reminder-web** — proses hidup |
| `http://<server-ip>:3002/readyz` | **reminder-web** — DB + Redis (tanpa WhatsApp) |
| `http://<server-ip>:3002/health` | **reminder-web** — ringkasan status |
| `http://<server-ip>:3002/metrics` | **reminder-web** — metrik Prometheus |
| `http://<server-ip>:3002/` | **reminder-web** — SPA dashboard (aset dibuild di image) |

> **Catatan:** `/readyz` pada worker dapat mengembalikan `503` sampai koneksi WhatsApp siap. `start_period` worker di compose diset ke `180s` untuk memberi waktu scan QR.

Healthcheck compose memakai `node` untuk memanggil `/readyz` di dalam container.

### Uji coba cepat tanpa worker (hanya web + DB + Redis)

Berguna untuk memverifikasi image dan dashboard tanpa scan QR:

```bash
cp .env.docker.example .env
docker compose up -d --build postgres redis reminder-web
docker compose ps
curl -sS "http://127.0.0.1:3002/livez"
curl -sS "http://127.0.0.1:3002/readyz"
```

Hentikan: `docker compose down`.

---

## 7. Backup & restore session WhatsApp

Volume penting: `baileys_auth` (hanya worker), `postgres_data`, `redis_data`.

**Backup session WhatsApp:**

```bash
docker run --rm \
  -v new-reminder_baileys_auth:/data \
  -v "$(pwd):/backup" \
  alpine sh -c "tar czf /backup/baileys_auth_backup.tar.gz -C /data ."
```

**Restore session WhatsApp:**

```bash
docker run --rm \
  -v new-reminder_baileys_auth:/data \
  -v "$(pwd):/backup" \
  alpine sh -c "tar xzf /backup/baileys_auth_backup.tar.gz -C /data"
```

> **Prefix volume:** Sesuaikan `new-reminder_` jika nama direktori project berbeda — Docker Compose menggunakan nama direktori sebagai prefix volume secara default. Cek dengan `docker volume ls`.

---

## 8. Troubleshooting

**Worker terus restart / tidak pernah ready:**
- Pastikan QR sudah di-scan. Cek log: `docker compose logs -f reminder-worker`.
- Cek apakah Redis dan Postgres healthy: `docker compose ps`.

**QR tidak muncul di log:**
- Pastikan `BAILEYS_PRINT_QR_IN_TERMINAL=true` di `.env`.
- Hapus volume auth lama jika session korup: `docker volume rm new-reminder_baileys_auth` lalu `docker compose up -d`.

**Database migration gagal saat startup:**
- Jalankan migrasi manual: `docker compose exec reminder-scheduler npx prisma migrate deploy`
- Atau dari luar container: `DATABASE_URL=... npx prisma migrate deploy`

**Port sudah dipakai:**
- Ubah port host di `docker-compose.yml`, mis. `"13000:3000"` untuk menghindari konflik.

---

## 9. Jalankan lokal tanpa Docker (split proses)

Pastikan Postgres dan Redis sudah berjalan lokal, lalu:

```bash
npm run start:scheduler
# di terminal terpisah:
npm run start:worker
```

Keduanya membutuhkan `DATABASE_URL` dan `REDIS_URL` yang sama di `.env`.
