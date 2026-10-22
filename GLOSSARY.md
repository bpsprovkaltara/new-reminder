# Glossary

Istilah domain new-reminder. Nama di kode yang berbeda dicatat sebagai alias.

**Follow-up**: pesan reminder lanjutan yang dikirim ulang ke pegawai yang belum merespons, dengan jeda Fibonacci (`defaults.FIBONACCI_INTERVALS`) sampai ada balasan, absensi tercatat, cuti, atau batas tercapai.
_Alias di kode_: auto-resend (`AutoResendState`). Penghentian lewat `stopFollowups` di ReminderDelivery lifecycle module. Nama tabel/model Prisma tetap; jangan dimigrasi demi istilah.

**Test ad-hoc**: reminder awal yang dikirim manual lewat `#remindertest` atau test di dashboard. Tidak memakai dedup reminder terjadwal (slot `test`), boleh diulang, tidak memblokir reminder terjadwal hari itu, dan tidak memulai Follow-up.
_Alias di kode_: `mode: 'adhoc'` di `dispatchInitial`.

**ReminderDelivery**: satu percobaan kirim reminder (awal atau follow-up) ke satu nomor, dengan status `QUEUED` → `SENT` | `FAILED` | `SKIPPED` | `EXPIRED`. Status selain `QUEUED` bersifat final: tidak boleh ditimpa lagi.

**ReminderDelivery lifecycle module**: satu module (`apps/api/src/domain/modules/reminder-delivery/`) yang memiliki dispatch awal dan Follow-up: claim, pembuatan row, enqueue beserta rollback-nya, interval Fibonacci, transisi status, dan penghentian Follow-up.
