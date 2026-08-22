# Dokumentasi new-reminder

Indeks seluruh dokumentasi mendalam. `AGENTS.md` di root merujuk ke sini, bukan
ke masing-masing file. Dokumen baru wajib terdaftar di halaman ini.

## Arsitektur dan data

- [architecture.md](architecture.md) — struktur sistem dan batas layer.
- [technical-architecture.md](technical-architecture.md) — detail teknis komponen dan alur proses.
- [database.md](database.md) — skema, relasi, dan aturan migrasi.
- [api.md](api.md) — referensi endpoint.

## Integrasi

- [notification-integration-guide.md](notification-integration-guide.md) — kontrak integrasi notifikasi WhatsApp untuk sistem pemanggil.
- [data-migration.md](data-migration.md) — prosedur migrasi data.

## Operasional

- [development.md](development.md) — menyiapkan lingkungan dan alur kerja harian.
- [deployment.md](deployment.md) — prosedur rilis.
- [docker-deployment.md](docker-deployment.md) — deployment berbasis Docker di VPS.
- [runbook.md](runbook.md) — penanganan insiden dan tugas operasional rutin.

## Keputusan arsitektur

- [decisions/](decisions/) — ADR bernomor. Keputusan yang mengubah batas
  arsitektur, kontrak, atau model data ditulis di sini, bukan di dokumen lain.
- [superpowers/specs/](superpowers/specs/) — arsip spec desain fitur.
