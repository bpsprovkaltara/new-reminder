# WhatsApp Notification Integration Guide

This document is for **teams building other applications** that need to send ad-hoc WhatsApp messages through the `new-reminder` service, without running their own WhatsApp session.

Your application only calls the REST API; actual delivery is handled by the `new-reminder` worker that is already connected to WhatsApp.

---

## Summary

| Aspect | Details |
| --- | --- |
| Purpose | Send one-off text messages to registered employees/users |
| Protocol | HTTPS REST (`REMINDER_ROLE=web`) |
| Authentication | API key with `write` scope (send) and `read` scope (check status) |
| Delivery | Async via Redis/BullMQ queue → Baileys worker |
| Recipients | Phone numbers that **already exist** in the `users` table only |
| Content | Text only (max `NOTIFY_MESSAGE_MAX_LENGTH`, default 4096 characters) |
| Outcome confirmation | Poll `GET /api/v1/notifications/:id` and/or webhook callback |

---

## Architecture overview

```
Aplikasi Anda
    │  POST /api/v1/notifications (API key)
    ▼
new-reminder (web) ──► PostgreSQL (status QUEUED)
    │
    └──► Redis queue ──► new-reminder (worker) ──► WhatsApp
                              │
                              └──► POST callbackUrl (webhook, opsional)
```

**Important:** the `web` process only accepts requests and enqueues jobs. The `worker` process (or `all` in development) is what actually sends messages. Ensure the worker is running and WhatsApp is **connected**.

---

## Prerequisites

### On the `new-reminder` server

1. **`REMINDER_ROLE=web`** is running and reachable from your application (e.g. `https://reminder.example.com`).
2. **`REMINDER_ROLE=worker`** (or `all`) is running with an active WhatsApp session.
3. **Redis** and **PostgreSQL** are available (same as for scheduled reminders).
4. Notification-related env vars are set, especially:
   - `NOTIFY_WEBHOOK_SECRET` — required if you use webhooks (for signature verification).
   - `NOTIFY_DEFAULT_CALLBACK_URL` — optional; used when the request does not include `callbackUrl`.
   - `NOTIFY_SLA_MINUTES` — default `15`; jobs not delivered within this window become `EXPIRED`.

### On your application side

1. An **API key** with at least `write` scope (send) and `read` scope (check status).
2. **Recipient numbers** are already registered as users in `new-reminder` (admins can add them via the dashboard or `POST /api/v1/users`).
3. A **webhook endpoint** (HTTPS recommended) if you want automatic callbacks.

---

## Step 1 — Obtain an API key

1. Log in to the `new-reminder` dashboard as an admin.
2. Open **Settings → API keys**.
3. Create a new key with **`read`** and **`write`** scopes.
4. Save the key string (`nrk_...`) — **it is shown only once**.

Example authentication header:

```http
Authorization: Bearer nrk_<base64url>
```

Alternative:

```http
X-Api-Key: nrk_<base64url>
```

API keys do **not** require a CSRF header (unlike admin session cookies).

---

## Step 2 — Send a notification

### Request

```http
POST /api/v1/notifications
Content-Type: application/json
Authorization: Bearer nrk_<key>
```

```json
{
  "phone": "6281234567890",
  "message": "Pengajuan cuti Anda telah disetujui.",
  "idempotencyKey": "cuti-app:req-8842:approved",
  "callbackUrl": "https://app.example.com/webhooks/new-reminder"
}
```

| Field | Required | Description |
| --- | --- | --- |
| `phone` | yes | Recipient number (format below) |
| `message` | yes | Text message body |
| `idempotencyKey` | no | Unique key **per your API key** (not global); a repeat request with the same key returns the existing notification. Keys from other applications never collide with or expose yours |
| `callbackUrl` | no | Webhook URL (`http`/`https`, no credentials in the URL); if empty, the server’s `NOTIFY_DEFAULT_CALLBACK_URL` is used (when set). Hosts that resolve to private/loopback/link-local addresses (e.g. `127.0.0.1`, `169.254.169.254`, `10.x`, `192.168.x`) are **rejected** for SSRF protection |

### Phone number format

Numbers are normalized to Indonesian `62xxxxxxxxxx` format:

| Input | Result |
| --- | --- |
| `081234567890` | `6281234567890` |
| `6281234567890` | `6281234567890` |
| `+6281234567890` | `6281234567890` |

Invalid number → `400 invalid_phone`.
Valid number but not registered → `400 unknown_user`.

### Success response (HTTP 200 after enqueue)

```json
{
  "ok": true,
  "notification": {
    "id": "clxyz123",
    "phone": "6281234567890",
    "message": "Pengajuan cuti Anda telah disetujui.",
    "status": "QUEUED",
    "lastError": null,
    "sentAt": null,
    "idempotencyKey": "cuti-app:req-8842:approved",
    "callbackUrl": "https://app.example.com/webhooks/new-reminder",
    "callbackStatus": null,
    "callbackAttempts": 0,
    "callbackedAt": null,
    "createdAt": "2026-06-20T04:00:00.000Z",
    "updatedAt": "2026-06-20T04:00:00.000Z"
  }
}
```

Store `notification.id` in your application database for tracking.

### Idempotency response (duplicate request)

If `idempotencyKey` was already used:

```json
{
  "ok": true,
  "deduplicated": true,
  "notification": { "...": "..." }
}
```

No new WhatsApp message is created.

---

## Step 3 — Monitor status

### Poll by ID

```http
GET /api/v1/notifications/{id}
Authorization: Bearer nrk_<key>
```

Scope: **`read`**

```json
{
  "notification": {
    "id": "clxyz123",
    "status": "SENT",
    "sentAt": "2026-06-20T04:00:05.000Z",
    "lastError": null,
    "...": "..."
  }
}
```

### List with filters

```http
GET /api/v1/notifications?phone=6281234567890&status=FAILED&take=50
Authorization: Bearer nrk_<key>
```

| Query | Description |
| --- | --- |
| `phone` | Filter by number |
| `status` | `QUEUED`, `SENT`, `FAILED`, `EXPIRED` |
| `take` | 1–200, default 50 |
| `cursor` | Pagination (from previous response’s `nextCursor`) |

> **Data isolation:** with an API key, `GET /api/v1/notifications` and `GET /api/v1/notifications/:id` only return notifications **created by your API key**. Notifications owned by other applications or admins return `404 not_found`.

### Status lifecycle

```
QUEUED ──► SENT          (message sent to WhatsApp)
   │
   ├──► FAILED           (send or enqueue failed, or retries exhausted)
   │
   └──► EXPIRED           (NOTIFY_SLA_MINUTES elapsed before the send)
```

**Polling recommendation:** poll every 2–5 seconds until a terminal status (`SENT`, `FAILED`, `EXPIRED`), or rely on webhooks only.

---

## Step 4 — Receive webhook callbacks

If `callbackUrl` is set (or the server default), the `new-reminder` worker will **POST** to that URL when the status becomes terminal.

### Request from server to your application

```http
POST https://app.example.com/webhooks/new-reminder
Content-Type: application/json
X-Signature: sha256=<hmac_hex>
X-Notification-Id: clxyz123
```

Body (success example):

```json
{
  "id": "clxyz123",
  "phone": "6281234567890",
  "status": "SENT",
  "event": "notification.sent",
  "sentAt": "2026-06-20T04:00:05.000Z",
  "error": null,
  "timestamp": "2026-06-20T04:00:05.100Z"
}
```

Body (failure example):

```json
{
  "id": "clxyz123",
  "phone": "6281234567890",
  "status": "FAILED",
  "event": "notification.failed",
  "sentAt": null,
  "error": "WhatsApp not ready",
  "timestamp": "2026-06-20T04:00:10.000Z"
}
```

| `event` field | Meaning |
| --- | --- |
| `notification.sent` | Message delivered successfully |
| `notification.failed` | Delivery failed |
| `notification.expired` | Job exceeded SLA |

### Signature verification (required)

Secret: the same `NOTIFY_WEBHOOK_SECRET` value on the `new-reminder` server and in your application (store as an env var; do not hardcode).

Algorithm:

1. Read the request **raw body** (UTF-8 string exactly as received).
2. Compute `HMAC-SHA256(secret, rawBody)` → lowercase hex.
3. Compare with the `X-Signature` header in the form `sha256=<hex>`.

**Node.js (Express):**

```javascript
const crypto = require('node:crypto');

function verifyWebhook(rawBody, signatureHeader, secret) {
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')}`;
  if (!signatureHeader || signatureHeader.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
}

// Configure middleware to read the raw body for the webhook route.
app.post('/webhooks/new-reminder', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['x-signature'];
  if (!verifyWebhook(req.body.toString('utf8'), sig, process.env.NEW_REMINDER_WEBHOOK_SECRET)) {
    return res.status(401).send('invalid signature');
  }
  const payload = JSON.parse(req.body.toString('utf8'));
  // idempotent: update status di DB aplikasi berdasarkan payload.id
  res.status(200).json({ ok: true });
});
```

**Python (Flask):**

```python
import hmac
import hashlib

def verify_webhook(raw_body: bytes, signature_header: str, secret: str) -> bool:
    digest = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    expected = f"sha256={digest}"
    return hmac.compare_digest(expected, signature_header or "")

@app.post("/webhooks/new-reminder")
def webhook():
    raw = request.get_data()
    if not verify_webhook(raw, request.headers.get("X-Signature", ""), os.environ["NEW_REMINDER_WEBHOOK_SECRET"]):
        return {"error": "invalid signature"}, 401
    payload = request.get_json()
    # proses payload["id"], payload["status"], ...
    return {"ok": True}, 200
```

### Webhook retries

The server retries webhooks up to `NOTIFY_WEBHOOK_MAX_ATTEMPTS` (default 5) with exponential backoff. Your endpoint must:

- Respond with **HTTP 2xx** when the payload is accepted and processed (or queued internally).
- Be **idempotent** — the same callback may arrive more than once; use the notification `id` as the deduplication key.

---

## API error codes

| HTTP | `error` | Cause |
| --- | --- | --- |
| 400 | `phone_message_required` | `phone` or `message` is empty |
| 400 | `message_too_long` | Exceeds `NOTIFY_MESSAGE_MAX_LENGTH` |
| 400 | `invalid_phone` | Invalid number format |
| 400 | `unknown_user` | Number not registered in `users` |
| 400 | `invalid_callback_url` | `callbackUrl` is not a valid http(s) URL, contains credentials, or host resolves to a private/internal address (SSRF protection) |
| 401 | `invalid_api_key` | API key incorrect or revoked |
| 403 | `forbidden` | API key scope insufficient |
| 404 | `not_found` | Notification ID does not exist |
| 503 | `enqueue_failed` | Failed to write to Redis queue (check Redis connectivity) |
| 503 | `callback_dns_unavailable` | DNS for `callbackUrl` host timed out (3 seconds) or failed temporarily; notification is not stored, retry the request |

---

## Best practices

1. **Always send `idempotencyKey`** — suggested format: `{app}:{entity-id}:{action}` so HTTP retries are safe.
2. **Do not send to arbitrary numbers** — only users registered by an admin; sync the user list if your application is the source of truth for employee data.
3. **Verify the webhook before processing** — reject requests without a valid signature.
4. **Handle terminal statuses** — do not treat `QUEUED` as delivered; wait for `SENT` or the webhook.
5. **Limit message length** — WhatsApp practically supports ~4096 characters; avoid HTML/markdown unless recipients expect plain text.
6. **Throttle on your side** — the worker already limits spacing between messages to the same number; avoid bursting thousands of requests at once.
7. **Store the mapping `idempotencyKey` ↔ `notification.id`** in your application for audit and support.

---

## Full flow example (curl)

```bash
BASE=https://reminder.example.com
KEY=nrk_your_api_key_here

# 1. Kirim
curl -sS -X POST "$BASE/api/v1/notifications" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "phone": "6281234567890",
    "message": "Dokumen Anda siap diunduh.",
    "idempotencyKey": "docs:file-99:ready",
    "callbackUrl": "https://app.example.com/webhooks/new-reminder"
  }'

# 2. Poll status (ganti ID)
curl -sS "$BASE/api/v1/notifications/clxyz123" \
  -H "Authorization: Bearer $KEY"
```

---

## Troubleshooting

| Symptom | Likely cause | Action |
| --- | --- | --- |
| Status stays `QUEUED` for a long time | Worker down or WhatsApp disconnected | Check `GET /api/v1/status` in the dashboard; ensure the worker is running |
| `FAILED` + `WhatsApp not ready` | WhatsApp session disconnected | Re-pair the worker; see the deployment runbook |
| `EXPIRED` | Queue backlog / worker down beyond SLA | Fix the worker; resend with a new `idempotencyKey` |
| `unknown_user` | Employee not imported yet | `POST /api/v1/users` or bulk CSV via admin |
| Webhook never arrives | Wrong URL / firewall / TLS | Test the endpoint manually; check worker logs |
| Webhook verification fails | Secret mismatch / body re-parsed | Use raw body; align `NOTIFY_WEBHOOK_SECRET` |
| `enqueue_failed` | Redis down | Fix `REDIS_URL` / Redis service |

---

## Related references

- [API reference — Notifications](api.md#notifikasi) — endpoint details
- [Operations](operations.md) — running `web`/`worker` roles, WhatsApp disconnect incidents

For operational questions (adding users, WhatsApp status), contact the `new-reminder` admin in your organization.
