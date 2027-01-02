# Changelog

## Unreleased

### Changed

- **Gerak pembuka halaman depan dan login.** Navigasi memudar dan judul, keterangan serta tombol halaman depan naik bergiliran saat halaman dibuka. Di halaman masuk, gambar ponsel mendarat, lalu judul, tombol SSO dan tautan akses admin darurat (atau formulir lokal) naik bergiliran; tulisan "Memuat opsi masuk…" hanya muncul bila pemuatan lebih dari 0,4 detik. Hanya CSS, dan mati bila pengguna meminta gerak dikurangi.

### Changed (API notifikasi)

- **Callback tanpa secret kini ditolak di awal (#59).** Notifikasi baru yang memakai callback (`callbackUrl`, atau callback bawaan aplikasi atau server) dijawab `409 callback_secret_missing` bila API key belum punya webhook secret dan `NOTIFY_WEBHOOK_SECRET` kosong. Sebelumnya pesan diterima, tetapi callback-nya hilang tanpa kabar. Buat secret lewat Pengaturan → Profil Aplikasi & API Keys. Notifikasi tanpa callback tidak berubah.

### Security

- **Akses pengelola dasbor kini diperiksa ulang di setiap request.** Pengelola bisa ditautkan ke pegawai Menara lewat `web:bootstrap-admin -- <email> --menara-id <id>`, tanpa kata sandi lokal. Pengelola yang dinonaktifkan, atau yang pegawainya terhapus atau tidak lagi `AKTIF`/`CUTI`, langsung ditolak. Sesi SSO berakhir paling lama 12 jam sejak login. `ACCOUNTS_ALLOW_PASSWORD_LOGIN=emergency_only` menolak login kata sandi bagi pengelola yang tertaut. Sesi yang sudah ada tetap berlaku. Ada migrasi database.

- **Opsi `sensitive` pada `POST /api/v1/notifications` dan `/batch` untuk kode masuk.** Pegawai menerima pesannya seperti biasa, tetapi database, respons API, dan dasbor hanya menyimpan `[isi pesan disembunyikan]`, dan Redis menghapus teksnya begitu job terkirim, kedaluwarsa, atau gagal. Tanpa opsi ini tidak ada yang berubah; tidak ada perubahan skema database.

### Removed

- **Fastify dihapus; dasbor dan API kini sepenuhnya di TanStack Start** (ADR 0008). Tidak ada perubahan skema database, sehingga kembali ke versi lama cukup dengan memasang image sebelumnya. Path API yang rusak (mis. `%zz`) kini dijawab `400 {"error":"bad_request"}` tanpa kode internal Fastify.

### Added

- **Beberapa nomor WhatsApp pengirim (bot) dalam satu layanan** (ADR 0009). Admin memasang dan memberi nama bot di Pengaturan, lalu memilih pengirim untuk tiap reminder organisasi, API key, dan `#broadcast`; pegawai memilih bot untuk pengingat pribadi. Balasan dan follow-up tetap di chat asalnya, dan gangguan satu bot tidak menghentikan bot lain. Pegawai harus menyapa tiap bot sekali sebelum menerima pengingat darinya. Akun yang sudah ada otomatis menjadi bot utama tanpa dipasang ulang. Notifikasi baru lewat API key yang botnya dinonaktifkan dijawab `409 bot_disabled`. Ada migrasi database.

- **Landing page publik di `/` dan tampilan baru halaman login.** Dashboard pindah dari `/` ke `/dashboard`; admin yang masih punya sesi langsung diarahkan ke sana saat membuka `/`. Login yang gagal kini menampilkan pesan yang bisa dibaca, bukan kode error API.

### Changed (perilaku)

- **Bagian-bagian halaman depan kini berganti dengan halus saat digulir.** Tiap kartu datang sebagai gelembung pesan lalu membuka, titik hari di kalender tumbuh menjadi pengingat, dan "siap" muncul setelah "Sudah beres?". Geraknya mengikuti guliran. Pengunjung yang meminta gerak dikurangi, dan peramban yang belum mendukungnya, melihat halaman yang sama tanpa gerak.
- **Tabel daftar dasbor mengikuti susunan yang sama dengan Menara dan Suaraku.** Status tetap berupa chip; pilihan lain (tanggal, reminder, tahun, sumber, target) pindah ke tombol Filter dan yang aktif bisa dihapus satu per satu. Pencarian nomor di Riwayat Pengiriman dikirim dengan Enter, tanpa tombol Terapkan, dan tetap memerlukan nomor lengkap. Saat hasil kosong, kepala kolom tetap terlihat.
- **Tombol buka/tutup sidebar dan penanda menu aktif kini berwarna amber**, bukan biru muda, sama seperti Kinara, Menara, dan Suaraku.
- **Keluar kini ada di menu akun di kaki sidebar**, sama seperti aplikasi BPS Kaltara lainnya, sehingga butuh dua klik. Pilihan sidebar lebar atau ciut sekarang diingat di peramban.

- **Logo baru dengan nama aplikasi.** "new reminders" ditulis dua baris dengan satu titik oranye yang menutup "new" sekaligus menjadi titik huruf i. Tampil di halaman depan, login, dan sidebar dasbor, yang sebelumnya bertuliskan "Reminder Ops". Ikon n tetap dipakai di sidebar terlipat dan favicon.

- **Endpoint `notifications` kini dilayani TanStack Start, sehingga tidak ada lagi API di Fastify.** Path, status, JSON, idempotensi, jalur prioritas, dan callback bertanda tangan tidak berubah; Menara, Kinara, dan Suaraku tidak perlu menyesuaikan apa pun. Hanya request yang tidak sah yang dijawab lain: pemanggil tanpa izin selalu dijawab `401` atau `403`, juga bila isi request-nya salah (sebelumnya bisa `400 validation_error`); body `text/plain` kini `415` (sebelumnya `400`); dan `GET /notifications/batch` atau `GET /notifications/` tanpa login kini `404` (sebelumnya `401`). `bun run dev:web` tidak lagi meneruskan request ke port API.

- **Endpoint `reminders`, `users`, dan `menara` kini dilayani TanStack Start.** Path, status, dan JSON tidak berubah, kecuali untuk request yang tidak sah atau janggal: pemanggil tanpa izin selalu dijawab `401` atau `403`, juga bila isi request-nya salah; body `text/plain` kini `415` (sebelumnya `400`); body pada endpoint yang tidak memakainya diabaikan, juga bila rusak atau kosong; query yang ditulis dua kali memakai nilai terakhir; path yang berakhir dengan `%20` selalu `404`, sehingga ID reminder yang berakhir dengan spasi tidak bisa dibuka; field opsional tidak lagi menerima nilai yang dibungkus daftar (mis. `"followupIntervalMinutes": ["15"]`); `phones` peserta yang berupa teks dijawab `phones_required` (sebelumnya `unknown_user`); dan nomor telepon hanya di-decode sekali.

- **Endpoint pengiriman, analitik, hari libur, cuti, pengaturan, audit, overview, antrean, status WhatsApp, dan API key kini dilayani TanStack Start.** Path, status, dan JSON tidak berubah, kecuali untuk request yang tidak sah: pemanggil tanpa izin kini selalu dijawab `401` atau `403`, juga bila isi request-nya salah (sebelumnya bisa `400 validation_error`), dan body pada endpoint yang tidak memakainya diabaikan. Tiga request janggal juga dijawab lain: body `text/plain` kini `415` (sebelumnya `400`), `year` atau `limit` ganda pada `GET /holidays` memakai nilai terakhir (sebelumnya `400`), dan `DELETE /ops/reachout-blocks/%20` kini `404` (sebelumnya `400`).

- **Endpoint `/api/v1/auth/*` dan health kini dilayani TanStack Start lewat `Bun.serve`.** Path, status, dan JSON tidak berubah. Server role `web` dan `all` kini memuat `apps/web/dist/server`, jadi jalankan `bun run build:web` sebelum `bun run start`. Login dengan email atau password yang bukan teks kini dijawab `400 email_password_required`, sebelumnya `500`. Role `scheduler` dan `worker` membalas path tak dikenal dengan `404 {"error":"not_found"}`.

- **Kode domain menjadi paket `@new-reminder/domain` di `packages/domain`, dan `apps/api` berganti nama menjadi `apps/server`.** Bun menjalankan TypeScript langsung di semua role, sehingga `build:api` dan `apps/api/dist` dihapus. Perintah di container memakai path baru, misalnya `bun packages/domain/src/scripts/bootstrap-web-admin.ts`.

- **Dashboard memakai TanStack Start stabil (1.170.3) tanpa Nitro.** Hasil build pindah dari `apps/web/.output/public` ke `apps/web/dist/client`. Bila `WEB_DASHBOARD_STATIC_DIR` diisi dengan lokasi lama, perbarui atau kosongkan. Test runner naik ke Vitest 5.

- **Dashboard kini memakai motion standar BPS.** Konten halaman fade dan naik sedikit saat pindah menu (sidebar dan topbar diam), kartu login muncul dengan transisi yang sama, dan bagian form yang muncul karena pilihan, pesan error, baris tabel baru, grid KPI, serta bar aksi massal pengguna kini muncul dengan fade 200ms. Paket `tw-animate-css` ditambahkan ke `apps/web`; animasi overlay (sheet, dialog, popover, select, tooltip, toast) aktif setelah token BPS yang mengimpornya disinkronkan. Mengikuti `prefers-reduced-motion`. CI E2E mengunggah rekaman video `motion-recording`.

- **Salinan komponen UI diselaraskan dengan registry BPS terkini dan kini dijaga `ui:check` (bagian dari `bun run check`).** Warna success/warning/danger lebih gelap, label form dan breadcrumb sedikit lebih kecil, dan dialog konfirmasi memberi label yang lebih jelas bagi pembaca layar.

- **Pairing lewat impor sesi WhatsApp Web untuk akun yang dipaksa passkey.** `scripts/wa-relink.sh` (dijalankan di komputer yang bisa menyelesaikan passkey, mis. Mac) memeriksa host, membuka Chrome dengan profil sementara untuk login manual, lalu mengalirkan kunci linked device lewat SSH ke `bun run wa:import-browser -- -` tanpa file di disk. Capture divalidasi selagi Chrome masih terbuka. Import menolak bila proses bot masih memegang sesi (owner key Redis `whatsapp:owner:<session>` yang kini ditulis worker), mencadangkan baris lama ke `<session>.bak-<timestamp>`, memverifikasi koneksi, dan memulihkan cadangan otomatis bila WhatsApp menolak. Ekstraksi diporting dari PR Baileys #2676 yang belum di-merge. Lihat `docs/operations.md`, termasuk alert operator via Telegram lewat `ALERT_WEBHOOK_URL`.

- **QR WhatsApp kedaluwarsa tidak lagi ditampilkan.** QR dihapus saat socket penerbitnya tertutup, sehingga dashboard menampilkan "Menunggu QR" alih-alih QR yang sudah tidak berlaku. Saat bot belum dipasangkan dan satu putaran QR habis (`timedOut`), reconnect berikutnya memakai jeda dasar 15 detik, tidak lagi backoff yang terus memanjang hingga 5 menit atau cooldown 15 menit.

- **Fitur Teams dihapus.** Endpoint `/api/v1/teams` dihentikan dan respons reminder tidak lagi memuat data tim. Migrasi mengubah reminder dengan target `team` menjadi `custom` nonaktif. Tinjau peserta sebelum mengaktifkan kembali reminder tersebut.

- **Error kirim WhatsApp dengan status code yang jelas tidak-bisa-di-retry berhenti lebih cepat.** `sendMessage` kini mengklasifikasi error sinkron (401 → `auth`, 463 → `restriction`, 475 terbukti capping → `capping`) dan berhenti tanpa menghabiskan sisa percobaan retry; error tanpa status code (timeout, socket putus) tetap retry seperti sebelumnya — ini tidak mengubah rekonsiliasi ack 463 asinkron di `session.ts`. Metrik `messages_failed_total{stage="send_<class>"}` baru untuk kasus ini.
- **`GET /api/v1/ops/queues` baru.** Mengembalikan kesehatan tiga antrean (`reminder-outbound`, `notification-outbound`, `notification-webhook`: jumlah waiting/active/delayed/failed/paused, usia job waiting tertua), ringkasan status notifikasi hari ini, dan 20 kegagalan notifikasi terbaru. Baca Redis yang gagal dilaporkan `status: 'unknown'`, tidak pernah nol diam-diam.
- **`notification_webhook_latency_seconds` (histogram, label `result`) baru** untuk waktu tempuh satu percobaan callback webhook.

- **Reconnect WhatsApp yang habis tidak lagi berhenti diam-diam.** Setelah 8 percobaan, worker mengirim alert `reconnect_exhausted` ke `ALERT_WEBHOOK_URL` dan menjadwalkan jeda ~15 menit (plus jitter hingga 1 menit), lalu mencoba lagi. Proses tidak di-`exit`: role `all` akan ikut mematikan web dan scheduler. Logout 401 tetap jalur re-link, bukan retry.
- **Alert operator lewat `ALERT_WEBHOOK_URL` punya timeout 5 detik, satu retry, dan cooldown Redis per `kind`.** Payload menambah field `kind` (`logged_out`, `reconnect_exhausted`, `pairing_wait`, `reachout_restricted`) di samping `text` dan `source`. QR yang menunggu lebih dari 5 menit dan ack 463 mengirim alert agregat tanpa nomor. `postLogoutAlert` tetap ada dan memakai jalur yang sama.
- **`@whiskeysockets/baileys` dipin persis ke `7.0.0-rc14`.** Range `^7.0.0-rc.9` dihapus supaya regenerasi lock tidak meloncat RC diam-diam. Naik versi hanya lewat PR. Lihat ADR 0002.
- **Guard status final ReminderDelivery.** Hanya transisi `QUEUED` → `SENT` | `FAILED` | `SKIPPED` | `EXPIRED` yang diizinkan. Penulisan ke delivery berstatus final ditolak dan statusnya tidak berubah; sebelumnya update status menulis tanpa syarat sehingga retry/job ganda bisa menimpa `SENT`. Job reminder (termasuk retry BullMQ) yang menemukan delivery berstatus final berhenti tanpa mengirim. Worker kini mencatat hasil pengiriman lewat ReminderDelivery lifecycle module, yang juga satu-satunya tempat menghitung interval Fibonacci Follow-up (#9).
- **`WEB_TRUST_PROXY` kini daftar alamat proxy yang dipercaya, default `loopback,uniquelocal`.** Sebelumnya default `true` mempercayai semua hop, sehingga klien bisa memalsukan IP lewat entri kiri `X-Forwarded-For` dan melewati rate limit login. Hop count juga tidak aman (klien yang menembak origin langsung tetap bisa memalsukan IP) dan ditolak fastify ≥5.12, jadi angka kini menggagalkan start. `true`/kosong berarti proxy di jaringan privat (Traefik Coolify); `false`/`0` mematikan; selain itu daftar IP/CIDR dipisah koma. Bila ada CDN di depan Coolify, tambahkan CIDR CDN-nya.
- **`POST /api/v1/notifications`: DNS callback yang gagal sementara → `503 callback_dns_unavailable`** (sebelumnya `400 unsafe_callback_url`). Lookup DNS guard SSRF dibatasi 3 detik. Host yang tidak ada tetap `400 unsafe_callback_url`. Worker webhook kini me-retry kegagalan DNS sementara (`callbackStatus: failed`), bukan mencatatnya `blocked`.
- **`#remindertest` dan `POST /api/v1/reminders/:id/test` kini dispatch ad-hoc.** Sebelumnya `#remindertest` memakai jalur reminder terjadwal: test sebelum jam slot mengklaim dedup reminder hari itu sehingga reminder sungguhan tidak terkirim, dan test kedua dibalas "Pastikan koneksi WhatsApp siap" padahal yang terjadi benturan dedup. Kini test boleh diulang dan tidak memblokir reminder terjadwal. Test ad-hoc hanya mengirim pesan awal, **tanpa Follow-up**: rantai Follow-up test dulu memakai state dan key yang sama dengan reminder sungguhan, sehingga Follow-up reminder sungguhan hari itu terlewat. Balasan `#remindertest` menjadi "masuk antrean kirim" (pesan dikirim worker, bukan saat itu juga). Rute dashboard membalas `503 dispatch_failed` bila enqueue gagal, bukan 500 dengan row `QUEUED` yatim (#12).
- **API key tidak lagi bisa mengubah `role` user.** `POST /api/v1/users` dan `PATCH /api/v1/users/:phone` dengan field `role` dari API key dibalas `403 forbidden`; hanya sesi admin dashboard yang boleh. `POST /users` tanpa `role` kini mempertahankan role user yang sudah ada (sebelumnya diturunkan ke `user`).
- **Registrasi WhatsApp terkena rate limit biasa** dan nama dibatasi maksimal 80 karakter.
- **Env angka yang tidak valid (mis. `THROTTLE_MIN_MS=3s`) kini menggagalkan start** dengan pesan nama variabel (sebelumnya diam-diam memakai default); `DATABASE_URL` kosong juga gagal saat start.
- **`unhandledRejection`/`uncaughtException` kini dicatat lalu memicu shutdown rapi (exit 1).** Sebelumnya proses mati tanpa menutup koneksi.
- **Pesan dari LID yang belum ter-resolve diabaikan.** Sebelumnya, bila hanya ada satu user aktif, pesan itu dianggap dari user tersebut (bisa admin), sehingga orang asing bisa menjalankan perintah admin.

- **Komponen design system kini salinan shadcn registry BPS, bukan paket `@bpsprovkaltara/design-system`.** Install, CI, dan build Docker tidak lagi butuh token GitHub Packages; Build Variable `GITHUB_TOKEN` di Coolify boleh dihapus setelah deploy hijau. Komponen naik dari paket 4.6.0 ke isi registry saat ini (4.8.1 + perbaikan): `DatePicker` lebarnya ikut parent dan tombol hapusnya `<button>` terpisah, `TablePagination` nonaktif tidak bisa difokus, `lucide-react` naik ke 1.x.

### Security

- **Log tidak lagi memuat isi sesi enkripsi WhatsApp.** `libsignal` mencetak seluruh objek sesi, termasuk kunci privat, setiap kali sesi ditutup, dibuka, atau dihapus. Dependensi itu kini di-patch sehingga hanya teks kejadiannya yang tercetak. Perlakukan log lama sebagai rahasia.
- fastify ≥5.12.5, @fastify/static ≥10.1.2, fast-uri dan brace-expansion dipatch: menutup advisory auth bypass, path traversal, X-Forwarded spoofing (trustProxy hop-count), SSRF parser URI, dan DoS glob.

### Fixed

- **Judul grup menu "Pemantauan" dan "Operasional" kini tampil di sidebar.** Sebelumnya dikirim dengan nama properti yang tidak dibaca sidebar, sehingga kedua grup hanya terpisah jarak.
- **Kirim ulang setelah `503 enqueue_failed` kini benar-benar mengirim.** Sebelumnya `idempotencyKey` tetap terpakai oleh notifikasi yang gagal masuk antrean, sehingga percobaan ulang hanya menerima baris `FAILED` itu kembali dan pesannya tidak pernah terkirim.
- `POST /reminders/:id/participants` memvalidasi semua nomor sebelum menulis; nomor tak dikenal tidak lagi menyisakan participant sebagian tanpa audit.
- QR/pairing code di dashboard kembali tampil: worker melayani `/wa/qr` (dilindungi `HEALTH_TOKEN`), dan role `all` membacanya langsung.
- Label `route` metrik `web_http_requests` kini template route (mis. `/api/v1/users/:phone`), bukan URL mentah berisi nomor HP. Request tanpa route tercatat `unmatched`.
- Error web dan field `jobId`/`pnJid`/`from` kini lewat redaksi pino.
- Worker restart tidak lagi menghapus konteks balasan semua user (balasan "1" setelah deploy kini tercatat).
- Shutdown berurutan dan dibatasi 8 detik: HTTP → scheduler (menunggu tick yang sedang jalan) → worker BullMQ (menunggu job aktif selagi WhatsApp tersambung) → WhatsApp → Redis → DB; langkah yang gagal tidak lagi menghentikan langkah berikutnya.
- `#adduser` dan `POST /api/v1/users/bulk` pada nomor admin tidak lagi menurunkannya menjadi `user`.
- Persetujuan/penolakan izin via WhatsApp kini atomik; dua admin yang menekan tombol bersamaan tidak lagi memproses izin dua kali.
- Pairing code WhatsApp tidak lagi ditulis ke log (juga ditambahkan ke daftar redaksi pino). Pairing code yang pernah masuk log lama sebaiknya dianggap bocor.
- Perintah admin WhatsApp yang mengubah data (`#adduser`, `#removeuser`, `#broadcast`, `#setdefault`, `#libur`, `#syncholiday`, `#reminderadd`, `#reminderedit`, `#reminderon`/`#reminderoff`, persetujuan izin) kini dicatat di audit log dengan aksi `wa_*` dan `metadata.actorPhone`.
- Follow-up yang gagal di-enqueue kini di-rollback (row `FAILED`, klaim dispatch log dilepas, `nextRunAt` dikembalikan) sehingga dicoba lagi pada tick berikutnya, bukan macet seharian (#14).
- Reminder awal terjadwal yang gagal di-enqueue kini dicoba lagi pada tick berikutnya; unique index slot tidak lagi mencakup row `FAILED` (#11).
