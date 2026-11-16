# ADR 0002 — Pin Baileys rc14 and gate the official-channel decision

**Date:** 2026-11-16
**Status:** Accepted

## Context

`@whiskeysockets/baileys` is still a release candidate. The manifest allowed `^7.0.0-rc.9` while `bun.lock` already resolved `7.0.0-rc14`. Regenerating the lock could move the client without a review. rc14 also pulls `whatsapp-rust-bridge@0.5.4`, which this repo patches.

A later move to WhatsApp Cloud API needs a cost decision first. That decision is not an implementation task.

## Decision

1. Depend on `@whiskeysockets/baileys` at exactly `7.0.0-rc14`. Upgrade only through a pull request that refreshes this ADR's consequences and runs the existing WhatsApp unit tests on a staging session.
2. Do not start a Cloud API adapter until an operator records, in a follow-up ADR:
   - monthly volume from `reminders_sent_total` and `reminder_deliveries` (initial plus follow-up plus broadcast);
   - the share of those sends that fall inside 24 hours of the user's last inbound message (follow-up does not, because it is sent when the user has not replied);
   - the WABA field `service_pricing_policy` (`PAID_EXEMPT` or `REGULAR`).

`process.exit` is not the response to a spent reconnect budget. Role `all` would stop the web process and the scheduler with the socket.

## Consequences

**Positive:** a lock refresh cannot silently change the WhatsApp client. The official-channel cost is a recorded decision, not a guess in code.

**Negative:** security fixes above rc14 wait for an explicit upgrade. Staying on an unofficial client remains a Terms of Service risk; this ADR does not accept that risk as permanent.

## Pricing notes for the follow-up ADR (not a decision)

Read 2026-11-16 from the public pricing index at `https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing` (search extract; the page body was not re-fetched in full):

- From 1 October 2026 through 31 December 2027, service messages stay free beyond the monthly free tier only for organizations Meta marks eligible (government departments and agencies, inter-governmental organizations, and listed community non-profits).
- Eligibility is `service_pricing_policy=PAID_EXEMPT` on the WABA, or webhook pricing `subtype=paid_exempt`. `REGULAR` means published service rates apply after the free tier.
- A review process for organizations Meta has not already marked eligible was described as not yet open.

BPS Kaltara eligibility is **not** established by this ADR. Indonesia list rates cited by secondary guides (about Rp 356.65 utility/service and Rp 586.33 marketing, card dated 1 October 2026) are not copied here as a budget. Confirm them on Meta's own rate card before any spend estimate.

Volume was not measured in this change. There is no production database on this machine. The operator query is:

```sql
SELECT status, COUNT(*)
FROM reminder_deliveries
WHERE created_at >= date_trunc('month', NOW())
GROUP BY status;
```
