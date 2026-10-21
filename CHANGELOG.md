# Changelog

## Unreleased

### Changed (perilaku)

- **Guard status final ReminderDelivery.** Hanya transisi `QUEUED` → `SENT` | `FAILED` | `SKIPPED` | `EXPIRED` yang diizinkan. Penulisan ke delivery berstatus final ditolak dan statusnya tidak berubah; sebelumnya update status menulis tanpa syarat sehingga retry/job ganda bisa menimpa `SENT`. Job reminder (termasuk retry BullMQ) yang menemukan delivery berstatus final berhenti tanpa mengirim. Worker kini mencatat hasil pengiriman lewat ReminderDelivery lifecycle module, yang juga satu-satunya tempat menghitung interval Fibonacci Follow-up (#9).

### Fixed

- Follow-up yang gagal di-enqueue kini di-rollback (row `FAILED`, klaim dispatch log dilepas, `nextRunAt` dikembalikan) sehingga dicoba lagi pada tick berikutnya, bukan macet seharian (#14).
