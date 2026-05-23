# Docker Deployment (VPS)

Panduan ini menjalankan stack reminder dengan `docker compose`: **scheduler** (enqueue + HTTP), **worker** (Baileys + konsumer antrian), dan **reminder-web** (Fastify + SPA statis). PostgreSQL dan Redis memakai instance bersama di repo `infrastructure` (`storage_internal`). Volume session WhatsApp **hanya** dipasang pada worker.

---

## 1. Persiapan server

- Install Docker Engine + Docker Compose plugin (minimal Docker 24+).
- Buka port host sesuai mapping di `docker-compose.yml`:
  - `3000` → scheduler health endpoint
  - `3001` → worker health endpoint (dipetakan dari container port `3000`)
  - `3002` → **reminder-web** (dashboard + REST, container port `3000`)
- Postgres/Redis eksternal lain: set `DATABASE_URL` / `REDIS_URL` di `.env` (lihat `docker-compose.coolify.yml` untuk pola serupa).

---

## 2. Shared storage (infrastructure)

```bash
docker network create storage_internal   # sekali saja
cd ../infrastructure
cp storage/postgres/.env.example storage/postgres/.env   # jika belum
cp storage/redis/.env.example storage/redis/.env
# Samakan REDIS_PASSWORD di storage/redis/.env dengan REDIS_URL di app
make up-storage
```

Database `new_reminder` dan role `new_reminder` dibuat lewat `POSTGRES_MULTIPLE_DATABASES` / `POSTGRES_APP_USERS` di `storage/postgres/.env`. Jika volume Postgres sudah ada sebelumnya, buat manual: `make postgres-psql` → `CREATE DATABASE new_reminder;` (+ role jika perlu).

---

## 3. Siapkan environment file

```bash
cp .env.docker.example .env
```

Edit `.env` dan isi minimal:

| Variabel | Keterangan |
|----------|------------|
| `PRIMARY_ADMIN` | Nomor WhatsApp admin utama (format `628xxxx`) |
| `BOT_PHONE` | Nomor bot (opsional, tapi direkomendasikan) |
| `HEALTH_TOKEN` | Token untuk mengamankan endpoint health di produksi |
| `DATABASE_URL` | `postgresql://new_reminder:reminder@postgres:5432/new_reminder` (host `postgres` = shared di Docker) |
| `REDIS_URL` | `redis://:<password>@redis:6379/2` — password sama dengan `storage/redis/.env`; DB index `2` khusus app ini |
| `WEB_JWT_ACCESS_SECRET` / `WEB_JWT_REFRESH_SECRET` | **Wajib** jika menjalankan `reminder-web` — masing-masing ≥32 karakter |
| `WEB_TRUST_PROXY` | `true` di compose untuk web (reverse proxy) |

Variabel `REMINDER_ROLE` sudah diset per service di compose (`scheduler` / `worker` / `web`); tidak perlu di `.env`.

---

## 4. Build dan jalankan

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
   Jika memakai pairing code, set `BAILEYS_PAIRING_CODE=true` dan `BAILEYS_PAIRING_PHONE=628...`, lalu masukkan field `pairingCode` dari log di WhatsApp **Linked Devices → Link with phone number**.
3. Session auth tersimpan di volume `baileys_auth` yang **hanya** dipasang pada worker.
4. Setelah scan berhasil, `/readyz` worker akan mengembalikan `200`.

---

## 5. Persistensi session WhatsApp

Path auth Baileys di container adalah `/app/.baileys_auth` saat `BAILEYS_AUTH_DIR=.baileys_auth`. Path ini wajib dipasang ke storage persisten. Jika storage berubah atau terhapus setiap redeploy, worker akan meminta QR/pairing code lagi.

Compose default sudah memakai named volume:

```yaml
services:
  reminder-worker:
    volumes:
      - baileys_auth:/app/.baileys_auth

volumes:
  baileys_auth:
```

Checklist deployment:

- Jangan gunakan `docker compose down -v` untuk update rutin. Flag `-v` menghapus volume auth.
- Jangan mengganti nama project/stack Compose tanpa restore volume lama. Nama volume biasanya memakai prefix project, misalnya `new-reminder_baileys_auth`.
- Pastikan volume hanya dipasang di `reminder-worker`, bukan scheduler atau web.
- Backup volume sebelum migrasi server.

Jika CI/CD sering membuat nama stack baru, gunakan external volume yang namanya tetap:

```bash
docker volume create new_reminder_baileys_auth
```

```yaml
services:
  reminder-worker:
    volumes:
      - new_reminder_baileys_auth:/app/.baileys_auth

volumes:
  new_reminder_baileys_auth:
    external: true
```

Untuk single server, bind mount host juga bisa dipakai:

```yaml
services:
  reminder-worker:
    volumes:
      - /opt/new-reminder/baileys_auth:/app/.baileys_auth
```

Siapkan direktori host:

```bash
sudo mkdir -p /opt/new-reminder/baileys_auth
sudo chown -R 1000:1000 /opt/new-reminder/baileys_auth
sudo chmod 700 /opt/new-reminder/baileys_auth
```

---

## 6. Operasional harian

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

Perintah `down -v` juga menghapus session WhatsApp. Gunakan hanya jika memang ingin login ulang.

---

## 7. Health check dan observability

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

## 8. Backup & restore session WhatsApp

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

## 9. Troubleshooting

**Worker terus restart / tidak pernah ready:**
- Pastikan QR sudah di-scan. Cek log: `docker compose logs -f reminder-worker`.
- Cek apakah Redis dan Postgres healthy: `docker compose ps`.

**QR tidak muncul di log:**
- Pastikan `BAILEYS_PRINT_QR_IN_TERMINAL=true` di `.env`.
- Jika memakai pairing code, set `BAILEYS_PAIRING_CODE=true` dan `BAILEYS_PAIRING_PHONE=628...`; lalu cek field `pairingCode` di log worker.
- Hapus volume auth lama jika session korup: `docker volume rm new-reminder_baileys_auth` lalu `docker compose up -d`.

**Database migration gagal saat startup:**
- Jalankan migrasi manual: `docker compose exec reminder-scheduler npx prisma migrate deploy`
- Atau dari luar container: `DATABASE_URL=... npx prisma migrate deploy`

**Port sudah dipakai:**
- Ubah port host di `docker-compose.yml`, mis. `"13000:3000"` untuk menghindari konflik.

---

## 10. Coolify (PostgreSQL & Redis terpisah)

Gunakan [`docker-compose.coolify.yml`](../docker-compose.coolify.yml) bila Postgres dan Redis **bukan** service di `docker-compose.yml`, melainkan resource terpisah di Coolify (atau host lain) dalam **project / jaringan Docker yang sama** sehingga hostname di connection string bisa dijangkau dari container `reminder-scheduler`, `reminder-worker`, dan `reminder-web`.

### 10.1. Resource di Coolify

1. Dalam satu project, buat **PostgreSQL** dan **Redis** (resource bawaan Coolify).
2. Buat resource **Docker Compose** → arahkan ke repo ini.
3. Set **Compose file** ke `docker-compose.coolify.yml` (bukan `docker-compose.yml` default).

### 10.2. Environment & `.env`

- Isi **DATABASE_URL** dan **REDIS_URL** dengan connection string **internal** dari dashboard Coolify (host biasanya nama service Postgres/Redis di jaringan project, bukan `postgres` / `redis` dari compose lama).
- Variabel lain mengikuti `.env.example` (`PRIMARY_ADMIN`, `WEB_JWT_*`, `HEALTH_TOKEN`, `WEB_COOKIE_SECURE=true` di belakang HTTPS, `BAILEYS_PRINT_QR_IN_TERMINAL=true`, dll.).
- `docker-compose.coolify.yml` memetakan variabel penting secara eksplisit dengan `${VAR}` sehingga nilai dari UI/secret Coolify ikut masuk ke container tanpa bergantung pada `env_file: .env`.
- Untuk uji lokal di luar Coolify, Anda tetap bisa menyimpan nilai yang sama di `.env`; Docker Compose akan membaca `.env` di direktori kerja untuk substitusi `${VAR}`.
- Pastikan **ketiga** service aplikasi memakai **URL yang sama** ke satu Postgres dan satu Redis (satu database logic untuk scheduler, worker, dan web).

### 10.3. Jaringan & urutan start

- Resource Compose harus **terhubung** ke jaringan yang sama dengan Postgres/Redis (di Coolify biasanya otomatis dalam satu project; jika tidak, ikuti dokumentasi Coolify untuk “linked database” / network bersama).
- Tidak ada `depends_on` ke Postgres/Redis: deploy dulu DB + Redis, lalu stack aplikasi; `restart: unless-stopped` membantu jika aplikasi start sedikit lebih dulu dari DB.
- `reminder-scheduler` dan `reminder-worker` sengaja hanya `expose` port `3000` secara internal. Publish ke internet cukup untuk `reminder-web` lewat ingress/domain Coolify.

### 10.4. Migrasi & admin web

```bash
docker compose -f docker-compose.coolify.yml exec reminder-scheduler npx prisma migrate deploy
docker compose -f docker-compose.coolify.yml exec reminder-web \
  node dist/src/scripts/bootstrap-web-admin.js admin@example.com 'StrongPassword123!'
```

Sesuaikan perintah jika Coolify menjalankan compose dari path lain (gunakan UI **Execute Command** pada container yang setara). Di Coolify, domain publik biasanya diarahkan hanya ke service `reminder-web` pada port container `3000`.

### 10.5. Volume & backup

- Volume **`baileys_auth`** tetap hanya pada worker — backup/restore session WhatsApp sama seperti [§ 8](#8-backup--restore-session-whatsapp); ganti prefix volume jika nama project/stack Coolify berbeda (`docker volume ls`).
- Data Postgres/Redis dikelola Coolify — backup lewat fitur backup resource Coolify, bukan volume `postgres_data` / `redis_data` dari compose default.

### 10.6. Uji lokal (opsional)

Dengan Postgres & Redis sudah jalan dan `DATABASE_URL` / `REDIS_URL` di `.env` mengarah ke mereka:

```bash
docker compose -f docker-compose.coolify.yml up -d --build
docker compose -f docker-compose.coolify.yml ps
```

---

## 11. Jalankan lokal tanpa Docker (split proses)

Pastikan Postgres dan Redis sudah berjalan lokal, lalu:

```bash
npm run start:scheduler
# di terminal terpisah:
npm run start:worker
```

Keduanya membutuhkan `DATABASE_URL` dan `REDIS_URL` yang sama di `.env`.
