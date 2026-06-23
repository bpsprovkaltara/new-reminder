-- Scope notification idempotency keys to the creating principal (SSRF/IDOR hardening).
-- Replaces the global unique on idempotency_key with a composite unique on
-- (created_by_api_key_id, idempotency_key) so one caller's key cannot collide with
-- or resolve to another caller's notification.
DROP INDEX IF EXISTS "notifications_idempotency_key_key";

CREATE UNIQUE INDEX "uq_notifications_actor_idem"
  ON "notifications" ("created_by_api_key_id", "idempotency_key");
