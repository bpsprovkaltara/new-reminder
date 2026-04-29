# Docker Deployment (VPS, External PostgreSQL)

Panduan ini menjalankan aplikasi reminder dalam 1 container Docker dengan `docker compose`, memakai PostgreSQL eksternal melalui `DATABASE_URL`.

## 1) Persiapan server

- Install Docker Engine + Docker Compose plugin.
- Pastikan firewall VPS membuka port `3000` (atau ubah mapping sesuai kebutuhan).
- Pastikan host PostgreSQL bisa diakses dari VPS.

## 2) Siapkan environment file

Di root project:

```bash
cp .env.docker.example .env.docker
```

Lalu edit `.env.docker` dan isi minimal:

- `DATABASE_URL`
- `PRIMARY_ADMIN`
- `BOT_PHONE` (opsional tapi direkomendasikan)

## 3) Build dan jalankan

```bash
docker compose up -d --build
```

Cek status:

```bash
docker compose ps
docker compose logs -f reminder-app
```

## 4) Pairing WhatsApp pertama kali

- Saat startup awal, QR akan muncul di log container.
- Scan QR dari WhatsApp device.
- Session auth disimpan di volume `baileys_auth`, jadi tidak perlu scan ulang setiap restart/deploy.

## 5) Operasional harian

Restart service:

```bash
docker compose restart reminder-app
```

Update versi app:

```bash
docker compose down
docker compose up -d --build
```

Stop service:

```bash
docker compose down
```

## 6) Healthcheck dan observability

- Health endpoint: `http://<server-ip>:3000/health`
- Metrics endpoint: `http://<server-ip>:3000/metrics`
- Compose healthcheck memakai endpoint internal container `http://127.0.0.1:3000/health`.

Catatan: endpoint `/health` bisa `503` saat WhatsApp belum ready/reconnect, sehingga `start_period` sudah dibuat lebih panjang.

## 7) Backup data session WhatsApp

Volume penting:

- `baileys_auth`

Contoh backup sederhana:

```bash
docker run --rm \
  -v new-reminder_baileys_auth:/data \
  -v "$(pwd):/backup" \
  alpine sh -c "tar czf /backup/baileys_auth_backup.tar.gz -C /data ."
```

Sesuaikan nama volume jika prefix project compose berbeda.