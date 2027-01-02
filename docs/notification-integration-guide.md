# Multi-Application WhatsApp Notification Integration Guide

This guide is for engineering teams integrating internal BPS Provinsi Kalimantan Utara applications—**Menara**, **Kinara**, and **Suaraku**—with the `new-reminder` WhatsApp Notification Gateway.

Your application sends caller-rendered text via HTTPS REST; `new-reminder` handles employee resolution, wave-pooled anti-ban pacing, WhatsApp delivery, `Cold contact` onboarding footers, ack-463 suppression reconciliation, and per-application HMAC-signed webhooks.

---

## Summary

| Aspect | Details |
| --- | --- |
| Purpose | Send 1:1 transactional `Notification` messages to internal employees |
| Protocol | HTTPS REST (`REMINDER_ROLE=web`) |
| Authentication | Per-application `ApiKey` profile (`Authorization: Bearer nrk_...` or `X-Api-Key: nrk_...`) |
| Delivery | Async via Redis/BullMQ (`urgent` fast lane or `normal` 5-minute `Wave pool`) → Baileys worker |
| Recipients | Registered internal employees only, addressed by `menaraPegawaiId`, `nip`, or `phone` (with cooldown-guarded on-demand Menara incremental sync on local miss) |
| Content | Caller-rendered plain text with automatic `*[APP_LABEL · Topic]*` header (max `gateway.maxMessageLength`, default 4096) |
| Outcome confirmation | HMAC-SHA256 webhook callback signed with your application's dedicated `webhookSecret` and/or `GET /api/v1/notifications/:id` |

---

## Step 1 — Create an Application Profile & API Key

1. Log in to the `new-reminder` dashboard as an administrator.
2. Open **Pengaturan → Profil Aplikasi & API Keys**.
3. Click **Buat API Key** and fill in:
   - **Nama:** e.g. `Menara Prod`, `Kinara Prod`, or `Suaraku Prod`
   - **Kode aplikasi (`appCode`):** `menara`, `kinara`, or `suaraku`
   - **Label header (`appLabel`):** `MENARA`, `KINARA`, or `SUARAKU`
   - **Default Callback URL:** your HTTPS webhook endpoint (SSRF-validated)
   - **Pengirim WhatsApp (`botId`):** select the active WhatsApp bot assigned to this application (defaults to the current primary bot if omitted on creation; preserved on partial profile edits)
   - **Scopes:** `read` and `write`
   - Keep **Buat webhook secret khusus aplikasi** checked.
4. Save **both** one-time secrets immediately in your application's secret manager:
   - `NEW_REMINDER_API_KEY=nrk_...`
   - `NEW_REMINDER_WEBHOOK_SECRET=whsec_...`

To rotate a compromised or expiring webhook secret without touching other apps, use **Rotasi webhook secret** on your key row (`POST /api/v1/api-keys/:id/rotate-webhook-secret`).

---

## Step 2 — Standardized Thin Envelope

### Single notification — `POST /api/v1/notifications`

```http
POST /api/v1/notifications
Content-Type: application/json
Authorization: Bearer nrk_<key>
```

```json
{
  "recipient": { "menaraPegawaiId": "peg_0192abc" },
  "message": "Tiket KONS-2026-0042 telah dijawab oleh tim SDM. Silakan buka Menara untuk melihat balasan.",
  "topic": "Konsultasi SDM",
  "priority": "urgent",
  "idempotencyKey": "menara:konsultasi:KONS-2026-0042:replied",
  "callbackUrl": "https://menara.example.com/webhooks/new-reminder"
}
```

Rendered on WhatsApp as:

```text
*[MENARA · Konsultasi SDM]*
Tiket KONS-2026-0042 telah dijawab oleh tim SDM. Silakan buka Menara untuk melihat balasan.
```

*(If the employee is still a `Cold contact` who has not yet messaged the bot, the worker automatically appends the configured onboarding footer encouraging them to save the bot number and reply once.)*

### Recipient selectors & internal-only guard

Pass exactly one selector inside `recipient`:

- `{ "menaraPegawaiId": "<id>" }` — preferred canonical HR identifier
- `{ "nip": "<18-digit-nip>" }` — resolved via the synced `menara_pegawai` roster
- `{ "phone": "08... | 62... | +62..." }` — normalized to `628...`

*(Legacy top-level `"phone": "628..."` remains accepted on single `POST /api/v1/notifications` for zero-downtime backward compatibility.)*

When a target misses locally and Menara sync is configured, the gateway runs a **single-flight, 30-second-cooldown** incremental Menara sync once and re-checks before returning:

- `400 recipient_missing_phone` — employee exists in Menara but has no valid WhatsApp phone number.
- `400 unknown_user` — not a registered internal employee (external public numbers are always rejected).
- `409 bot_disabled` — the WhatsApp bot assigned to your API key is currently disabled by an administrator. New items are rejected before persistence or enqueueing; valid idempotent replays continue returning the existing notification record even after reassignment or disabling. Temporarily disconnected (active) bots are still accepted under the existing notification SLA deadline.
- Callers cannot override the sending bot through single or batch notification payloads; the sender is always resolved from the authenticated API key and uses that bot's per-bot contact verification for pacing and cold-contact activation prompts.

### Batch notifications — `POST /api/v1/notifications/batch`

Use the batch endpoint for multi-recipient events (up to 100 items per request). Batch items default to `priority: "normal"` (paced automatically across 5-minute `Wave pools`) and **require** a per-item `idempotencyKey`.

```json
{
  "topic": "Penugasan Baru",
  "priority": "normal",
  "items": [
    {
      "recipient": { "menaraPegawaiId": "peg_001" },
      "message": "Anda ditugaskan pada Survei Sosial Ekonomi 2026 (tenggat 25 Des).",
      "idempotencyKey": "kinara:assignment:901:assigned"
    },
    {
      "recipient": { "nip": "199105122014031002" },
      "message": "Anda ditugaskan pada Survei Sosial Ekonomi 2026 (tenggat 25 Des).",
      "idempotencyKey": "kinara:assignment:902:assigned"
    }
  ]
}
```

Response returns `{ ok: true, summary: { total, queued, deduplicated, failed }, results: [...] }`.

### Login codes and other secrets

Add `"sensitive": true` when nobody may read the text back later, such as a login code. The employee receives it as usual; the database, API responses and dashboard hold only `[isi pesan disembunyikan]`, and Redis drops the queued text once the job is sent, expired or failed. A server older than this option ignores the field and stores the text, so upgrade the server first.

---

## Step 3 — Idempotency Naming & Caller-Side Outbox Pattern

### Standard `idempotencyKey` convention

Use the deterministic 4-part format:

```text
{app}:{module}:{entityId}:{event}
```

Examples:
- `menara:konsultasi:KONS-2026-0042:created`
- `menara:konsultasi:KONS-2026-0042:replied`
- `kinara:assignment:901:assigned`
- `kinara:review:512:deadline_h1`
- `suaraku:ticket:SRK-882:resolved`

Idempotency keys are scoped strictly per `ApiKey` profile — applications can never collide with or read each other's notifications.

### Caller-side outbox / delivery audit table

Do not fire HTTP calls inside database transactions without recording intent. Store a local outbox/audit row in your own application database:

| Column | Purpose |
| --- | --- |
| `idempotency_key` (unique) | `{app}:{module}:{entityId}:{event}` |
| `recipient_ref` | `menaraPegawaiId` or `nip` |
| `gateway_notification_id` | Returned `notification.id` (used to match webhooks) |
| `status` | `PENDING` → `QUEUED` → `SENT` / `FAILED` / `EXPIRED` |
| `last_error` | Populated from webhook `error` (e.g. `reachout_restricted`, `sla_expired`) |
| `updated_at` | Last webhook or poll update |

---

## Step 4 — Application Integration Blueprints

### 1. Menara (HR Consultation Service — Confidentiality Standard)

> **CRITICAL PRIVACY RULE:** Menara HR consultations are confidential. WhatsApp message bodies sent through `new-reminder` **MUST contain only the ticket code, consultation status, and a link/instruction to open Menara**.
> - **NEVER** include the employee's consultation question body, HR reply content, or sensitive case details.
> - **NEVER** include the employee's `NIP` inside the WhatsApp message text (use `recipient: { menaraPegawaiId }` for addressing instead).

Example Menara payload:

```json
{
  "recipient": { "menaraPegawaiId": "peg_0192abc" },
  "topic": "Konsultasi SDM",
  "priority": "urgent",
  "idempotencyKey": "menara:konsultasi:KONS-2026-0042:replied",
  "message": "Status tiket konsultasi KONS-2026-0042: Dijawab. Silakan login ke Menara untuk membaca tanggapan."
}
```

### 2. Kinara (Assignments, Reviews & Deadlines)

- **Single urgent event** (e.g., direct review rejection or immediate approval): `POST /api/v1/notifications` with `priority: "urgent"` and `topic: "Review Kinerja"`.
- **Team-wide assignments or deadline reminders** (multiple employees): `POST /api/v1/notifications/batch` with `priority: "normal"` (default wave pool pacing) and `topic: "Penugasan Baru"` or `"Tenggat Kegiatan"`.
- Address recipients by `menaraPegawaiId` (shared with Menara) so phone changes in Menara are resolved automatically via on-demand incremental sync.

### 3. Suaraku (Zero-Downtime Migration to Per-App Profile)

Legacy Suaraku integrations using top-level `phone` and global `NOTIFY_WEBHOOK_SECRET` continue working with zero breaking changes. To migrate cleanly:

1. Create a dedicated `suaraku` profile in **Pengaturan → Profil Aplikasi & API Keys** (`appCode: "suaraku"`, `appLabel: "SUARAKU"`, `defaultCallbackUrl: "https://suaraku.example.com/webhooks/new-reminder"`).
2. Update Suaraku's webhook verifier to accept either the new `whsec_...` secret or the legacy global secret during cutover, then deploy the new `nrk_...` API key.
3. Migrate payloads from `{ "phone": "..." }` to `{ "recipient": { "menaraPegawaiId": "..." }, "topic": "Layanan Tiket", "idempotencyKey": "suaraku:ticket:{id}:{event}" }`.
4. Once all in-flight legacy notifications reach terminal status, revoke the old API key and remove the legacy webhook secret fallback from Suaraku.

---

## Step 5 — Receive & Verify Webhook Callbacks

When a notification reaches a terminal state (`SENT`, `FAILED` including async WhatsApp ack-463 post-send reconciliation, or `EXPIRED`), the worker sends:

```http
POST https://app.example.com/webhooks/new-reminder
Content-Type: application/json
X-Signature: sha256=<hmac_sha256_hex>
X-Notification-Id: clxyz123
```

```json
{
  "id": "clxyz123",
  "phone": "6281234567890",
  "status": "SENT",
  "event": "notification.sent",
  "sentAt": "2026-12-20T04:00:05.000Z",
  "error": null,
  "timestamp": "2026-12-20T04:00:05.100Z"
}
```

- **Signing key:** Your application profile's dedicated `webhookSecret` (`whsec_...`), falling back to global `NOTIFY_WEBHOOK_SECRET` only for legacy keys without a dedicated secret. With neither, a request that has a callback URL is refused with `409 callback_secret_missing`; ask an administrator to create the secret in **Pengaturan → Profil Aplikasi & API Keys**.
- **SSRF protection:** Callback URLs are validated at both HTTP intake and webhook worker delivery; public HTTPS hosts are required by default (loopback, RFC1918 private, link-local/metadata IPs, userinfo, and HTTP redirects are rejected unless `NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS=true` is explicitly set by the operator).
- **Retries:** Retried up to `gateway.webhookMaxAttempts` (default 5) with exponential backoff. Make your handler idempotent on `payload.id` + `payload.status`.

```javascript
const crypto = require('node:crypto');

function verifyWebhook(rawBody, signatureHeader, secret) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
  if (!signatureHeader || signatureHeader.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
}
```

---

## API Error Codes

| HTTP | `error` | Cause |
| --- | --- | --- |
| 400 | `phone_message_required` | Missing `recipient`/`phone` or empty `message` |
| 400 | `invalid_recipient` | Malformed `recipient` object or multiple selectors provided |
| 400 | `invalid_priority` | `priority` is not `urgent` or `normal` |
| 400 | `invalid_topic` | `topic` exceeds 80 characters |
| 400 | `message_too_long` | Exceeds `gateway.maxMessageLength` (default 4096) |
| 400 | `invalid_phone` | Phone number cannot be normalized to Indonesian `628...` |
| 400 | `unknown_user` | Not a registered internal employee (even after on-demand Menara sync) |
| 400 | `recipient_missing_phone` | Employee exists in Menara roster but has no valid WhatsApp phone |
| 400 | `idempotency_key_required` | Missing `idempotencyKey` on a `/notifications/batch` item |
| 400 | `invalid_callback_url` / `unsafe_callback_url` | Invalid URL or blocked by SSRF guard |
| 401 | `invalid_api_key` | API key invalid or revoked |
| 403 | `forbidden` | Insufficient API key scope |
| 409 | `callback_secret_missing` | The request has a callback URL but your application has no usable webhook secret |
| 503 | `enqueue_failed` / `callback_dns_unavailable` | Transient Redis or callback DNS error — safe to retry |

---

## Related References

- [API reference — Notifications](api.md#notifikasi)
- [ADR 0003 — Multi-application notification gateway and wave-pooled delivery](adr/0003-multi-app-notification-gateway-and-wave-pooling.md)
- [Operations](operations.md)
