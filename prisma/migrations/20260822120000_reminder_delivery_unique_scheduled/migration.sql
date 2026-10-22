-- Audit B1b: DB-level backstop against duplicate scheduled initial deliveries.
-- The dispatch-log dedup (SentMessageLog) is the primary guard; this partial
-- unique index is the last line of defense for scheduler-driven rows.
-- Ad-hoc test sends use slot_time = 'test' and stay exempt (multiple test sends
-- per phone/reminder/day are intentional).

-- 1) Collapse any pre-existing duplicates (keep the newest row per triple).
DELETE FROM "reminder_deliveries" a
USING "reminder_deliveries" b
WHERE a.id < b.id
  AND a.kind = 'INITIAL'
  AND b.kind = 'INITIAL'
  AND a.slot_time <> 'test'
  AND b.slot_time <> 'test'
  AND a.phone = b.phone
  AND a.date = b.date
  AND a.reminder_id = b.reminder_id;

-- 2) Enforce uniqueness going forward. Prisma cannot express partial indexes,
--    so this lives only in SQL — see the model comment in schema.prisma.
CREATE UNIQUE INDEX "uq_reminder_deliveries_scheduled_initial"
  ON "reminder_deliveries" ("phone", "date", "reminder_id")
  WHERE "kind" = 'INITIAL' AND "slot_time" <> 'test';
