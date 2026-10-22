-- ReminderDelivery lifecycle (#11): a scheduled initial whose enqueue failed is rolled
-- back to a FAILED row and its dispatch claim is released so the next tick retries.
-- The original index also covered that FAILED row, so the retry hit P2002 and the
-- employee got no initial reminder that day. FAILED rows stay as audit trail but no
-- longer occupy the slot. Nothing is deleted.
DROP INDEX "uq_reminder_deliveries_scheduled_initial";

CREATE UNIQUE INDEX "uq_reminder_deliveries_scheduled_initial"
  ON "reminder_deliveries" ("phone", "date", "reminder_id")
  WHERE "kind" = 'INITIAL' AND "slot_time" <> 'test' AND "status" <> 'FAILED';
