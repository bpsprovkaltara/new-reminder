# API reference

Base URL for all `/api/v1/*` endpoints: `http://localhost:3000` (web role, `REMINDER_ROLE=web`).

Health endpoints are available on all roles at the same port.

## Contract conventions

All API request and response fields use `camelCase`. In particular, reminder
payloads use `messageTemplate`, `teamId`, `maxFollowups`, and `isActive`, while
user payloads use `reminderPagi`, `reminderSore`, `hariKerja`, `maxFollowups`,
and `isActive`. `hariKerja` is a numeric weekday array (`0` Sunday through `6`
Saturday). Database column names may remain snake_case internally; they are not
part of the API contract.

## Authentication

Two authentication methods are accepted for API endpoints:

### Cookie session (admin dashboard)

Login via `POST /api/v1/auth/login`. The server sets three cookies:

- `web_access` — HttpOnly JWT access token (15 min TTL)
- `web_refresh` — HttpOnly refresh token (7 day TTL)
- `web_csrf` — readable by JavaScript, value must be sent as `X-CSRF-Token` header on all mutating requests

**CSRF requirement**: all `POST`, `PATCH`, `DELETE` requests authenticated by cookie session must include:

```
X-CSRF-Token: <value of web_csrf cookie>
```

Requests missing this header will be rejected with `403 Forbidden`.

### API key

Include in every request as either:

```
Authorization: Bearer nrk_<base64url>
```

or:

```
X-Api-Key: nrk_<base64url>
```

API keys have scopes: `read` (GET endpoints) and `write` (all methods). API key auth does not require a CSRF token.

---

## Health

### GET /livez

Liveness probe. No auth required.

**Response 200:**

```json
{ "status": "live", "role": "all" }
```

```bash
curl http://localhost:3000/livez
```

---

### GET /readyz

Readiness probe. Checks DB and Redis connectivity. On `worker` and `all` roles, also checks WhatsApp connection. No auth required.

**Response 200:**

```json
{
  "status": "ready",
  "role": "worker",
  "checks": {
    "db": "ok",
    "redis": "ok",
    "whatsapp": "ok"
  }
}
```

**Response 503** (any check failed):

```json
{
  "status": "not_ready",
  "role": "worker",
  "checks": {
    "db": "ok",
    "redis": "ok",
    "whatsapp": "connecting"
  }
}
```

```bash
curl http://localhost:3000/readyz
```

---

### GET /health

Full health detail including scheduler state. Optionally protected by `HEALTH_TOKEN`.

**Auth:** `Authorization: Bearer <HEALTH_TOKEN>` (required only if `HEALTH_TOKEN` is set)

**Response 200:**

```json
{
  "status": "ok",
  "role": "all",
  "uptime": 3600,
  "scheduler": { "lastTick": "2026-05-02T06:00:00.000Z" },
  "checks": { "db": "ok", "redis": "ok", "whatsapp": "ok" }
}
```

```bash
curl -H "Authorization: Bearer <HEALTH_TOKEN>" http://localhost:3000/health
```

---

### GET /metrics

Prometheus text format. No auth required.

```bash
curl http://localhost:3000/metrics
```

---

## Auth

### POST /api/v1/auth/login

Rate-limited (default: 20 requests per 60 s per IP). Sets `web_access`, `web_refresh`, and `web_csrf` cookies.

**Request body:**

```json
{ "email": "admin@example.com", "password": "StrongPassword123!" }
```

**Response 200:**

```json
{ "ok": true }
```

**Response 401:** invalid credentials.

```bash
curl -c cookies.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"StrongPassword123!"}'
```

---

### POST /api/v1/auth/refresh

Rotates the refresh token using the `web_refresh` cookie. Issues new `web_access`, `web_refresh`, and `web_csrf` cookies.

**Auth:** `web_refresh` cookie (HttpOnly, set by login)

**Response 200:**

```json
{ "ok": true }
```

**Response 401:** token invalid, expired, or family revoked.

```bash
curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/api/v1/auth/refresh
```

---

### POST /api/v1/auth/logout

Revokes the current refresh token and clears all auth cookies.

**Auth:** cookie session
**CSRF:** `X-CSRF-Token` header required

**Response 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/auth/logout \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/auth/me

Returns the identity of the currently authenticated admin.

**Auth:** cookie session or API key

**Response 200:**

```json
{
  "id": "cuid_abc123",
  "email": "admin@example.com"
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/auth/me
```

---

## Reminders

### GET /api/v1/reminders

List all reminder definitions.

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
[
  {
    "id": "pagi",
    "title": "Reminder Pagi",
    "time": "07:25",
    "days": [1, 2, 3, 4, 5],
    "messageTemplate": "Selamat pagi {name}, jangan lupa absen!",
    "target": "all_active",
    "maxFollowups": 1,
    "isActive": true,
    "teamId": null
  }
]
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders
```

---

### GET /api/v1/reminders/:id

Single reminder definition including participants list.

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
{
  "id": "pagi",
  "title": "Reminder Pagi",
  "time": "07:25",
  "days": [1, 2, 3, 4, 5],
  "messageTemplate": "Selamat pagi {name}!",
  "target": "all_active",
  "maxFollowups": 1,
  "isActive": true,
  "participants": []
}
```

**Response 404:** reminder not found.

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/pagi
```

---

### POST /api/v1/reminders

Create or upsert a reminder definition.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body:**

```json
{
  "id": "sore",
  "title": "Reminder Sore",
  "time": "16:05",
  "days": [1, 2, 3, 4, 5],
  "messageTemplate": "Selamat sore {name}, jangan lupa absen pulang!",
  "target": "all_active",
  "maxFollowups": 2,
  "isActive": true
}
```

Fields `target`, `maxFollowups`, and `isActive` are optional (defaults: `all_active`, `1`, `true`).

**Response 200:** the created/updated definition (same shape as GET).

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"id":"sore","title":"Reminder Sore","time":"16:05","days":[1,2,3,4,5],"messageTemplate":"Selamat sore {name}!"}'
```

---

### PATCH /api/v1/reminders/:id

Partial update of a reminder definition.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body** (any subset):

```json
{ "isActive": false, "maxFollowups": 3 }
```

**Response 200:** updated definition.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

### PATCH /api/v1/reminders/:id/active

Toggle a reminder's active state.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body:**

```json
{ "isActive": true }
```

**Response 200:** updated definition.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore/active \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":true}'
```

---

### GET /api/v1/reminders/:id/participants

List phone numbers enrolled as custom participants for a reminder.

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
{ "phones": ["628120000001", "628120000002"] }
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/sore/participants
```

---

### POST /api/v1/reminders/:id/participants

Add phone numbers as custom participants.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body:**

```json
{ "phones": ["628120000001", "628120000002"] }
```

**Response 200:**

```json
{ "added": 2 }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/sore/participants \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phones":["628120000001"]}'
```

---

### DELETE /api/v1/reminders/:id/participants/:phone

Remove a single phone from a reminder's participant list.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Response 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X DELETE \
  http://localhost:3000/api/v1/reminders/sore/participants/628120000001 \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### POST /api/v1/reminders/:id/test

Enqueue an ad-hoc test reminder job for a specific phone number.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body:**

```json
{ "phone": "628120000001" }
```

**Response 200:**

```json
{ "jobId": "initial|628120000001|sore|2026-05-02" }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/pagi/test \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001"}'
```

---

## Users

### GET /api/v1/users

List users with optional search and pagination.

**Auth:** cookie session or API key (`read`)

**Query params:**


| Param  | Type    | Description                        |
| ------ | ------- | ---------------------------------- |
| `q`    | string  | Search by name or phone (optional) |
| `take` | integer | Page size, max 200 (default 50)    |
| `skip` | integer | Offset for pagination (default 0)  |


**Response 200:**

```json
[
  {
    "phone": "628120000001",
    "name": "Budi Santoso",
    "role": "user",
    "isActive": true,
    "reminderPagi": "07:25",
    "reminderSore": "16:05",
    "hariKerja": [1, 2, 3, 4, 5],
    "maxFollowups": 1
  }
]
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/users?q=budi&take=20"
```

---

### POST /api/v1/users

Create a new user.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body:**

```json
{
  "phone": "628120000001",
  "name": "Budi Santoso",
  "role": "user"
}
```

Field `role` is optional (default: `user`).

**Response 201:** created user object.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001","name":"Budi Santoso"}'
```

---

### PATCH /api/v1/users/:phone

Partially update a user.

**Auth:** cookie session (`X-CSRF-Token` required) or API key (`write`)

**Request body** (any subset):

```json
{
  "name": "Budi S.",
  "role": "admin",
  "reminderPagi": "07:30",
  "reminderSore": "16:00",
  "hariKerja": [1, 2, 3, 4, 5],
  "maxFollowups": 2,
  "isActive": false
}
```

**Response 200:** updated user object.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/users/628120000001 \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

## Deliveries

### GET /api/v1/deliveries

List delivery records with filters and cursor-based pagination.

**Auth:** cookie session or API key (`read`)

**Query params:**


| Param        | Type                | Description                                         |
| ------------ | ------------------- | --------------------------------------------------- |
| `date`       | string (YYYY-MM-DD) | Filter by exact date                                |
| `dateFrom`   | string (YYYY-MM-DD) | Start of date range                                 |
| `dateTo`     | string (YYYY-MM-DD) | End of date range                                   |
| `reminderId` | string              | Filter by reminder definition ID                    |
| `phone`      | string              | Filter by phone number                              |
| `status`     | string              | `QUEUED`, `SENT`, `FAILED`, `SKIPPED`, or `EXPIRED` |
| `take`       | integer             | Page size (default 50)                              |
| `cursor`     | string              | Cursor from previous response for next page         |


**Response 200:**

```json
{
  "items": [
    {
      "id": "clxxx",
      "phone": "628120000001",
      "date": "2026-05-02",
      "reminderId": "pagi",
      "kind": "INITIAL",
      "followupSeq": 0,
      "slotTime": "07:25",
      "status": "SENT",
      "sentAt": "2026-05-02T00:26:10.000Z",
      "createdAt": "2026-05-02T00:25:00.000Z"
    }
  ],
  "nextCursor": "clyyy"
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/deliveries?date=2026-05-02&status=FAILED"
```

---

## Schedule

### GET /api/v1/schedule/today

Returns today's active reminder definitions.

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
{
  "date": "2026-08-14",
  "reminders": [
    {
      "id": "pagi",
      "title": "Reminder Pagi",
      "time": "07:25",
      "days": [1, 2, 3, 4, 5],
      "isActive": true
    }
  ]
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/schedule/today
```

---

## Admin

The following endpoints require a **cookie session** (admin login). API key authentication is not accepted.

### GET /api/v1/audit-logs

Returns the last 100 audit log entries.

**Auth:** cookie session only

**Response 200:**

```json
{
  "logs": [
    {
      "id": "clzzz",
      "actorAdminId": "claaa",
      "actorApiKeyId": null,
      "action": "reminder.update",
      "targetType": "ReminderDefinition",
      "targetId": "pagi",
      "metadata": {},
      "createdAt": "2026-05-02T10:00:00.000Z"
    }
  ]
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/audit-logs
```

---

### GET /api/v1/api-keys

List active (non-revoked) API keys.

**Auth:** cookie session only

**Response 200:**

```json
{
  "keys": [
    {
      "id": "clbbb",
      "name": "CI integration",
      "keyPrefix": "nrk_abc",
      "scopes": ["read"],
      "createdAt": "2026-05-01T00:00:00.000Z"
    }
  ]
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/api-keys
```

---

### POST /api/v1/api-keys

Create a new API key. The full key is returned only once — store it immediately.

**Auth:** cookie session (`X-CSRF-Token` required)

**Request body:**

```json
{ "name": "CI integration", "scopes": ["read"] }
```

Field `scopes` is optional (default: `["read"]`). Valid values: `"read"`, `"write"`.

**Response 201:**

```json
{
  "id": "clbbb",
  "name": "CI integration",
  "key": "nrk_<base64url>",
  "keyPrefix": "nrk_abc",
  "scopes": ["read"]
}
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/api-keys \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"name":"CI integration","scopes":["read"]}'
```

---

### POST /api/v1/api-keys/:id/revoke

Revoke an API key immediately.

**Auth:** cookie session (`X-CSRF-Token` required)

**Response 200:**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/api-keys/clbbb/revoke \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/overview

Dashboard summary: date, statistics, active reminders, delivery counts by status, recent failures, and ops signals (reach-out blocks + outbound queue depth).

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
{
  "date": "2026-05-02",
  "stats": {
    "totalUsers": 120,
    "activeUsers": 115,
    "onLeaveToday": 2,
    "completionSummary": [{ "reminderId": "pagi", "title": "Reminder Pagi", "count": 40 }]
  },
  "activeReminders": [
    { "id": "pagi", "title": "Reminder Pagi", "time": "07:25", "target": "all_active" }
  ],
  "inactiveReminderCount": 1,
  "totalReminders": 3,
  "deliveryCounts": {
    "QUEUED": 0,
    "SENT": 98,
    "FAILED": 3,
    "SKIPPED": 12,
    "EXPIRED": 2
  },
  "recentFailures": [
    {
      "id": "clxxx",
      "phone": "628120000099",
      "date": "2026-05-02",
      "reminderId": "pagi",
      "status": "FAILED",
      "lastError": "WhatsApp not connected",
      "skipReason": null,
      "updatedAt": "2026-05-02T00:26:00.000Z"
    }
  ],
  "ops": {
    "reachoutBlockedCount": 1,
    "reachoutRestrictedToday": 4,
    "outboundQueueDepth": 12,
    "queueCounts": { "waiting": 3, "active": 1, "delayed": 8, "failed": 0 }
  }
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/overview
```

---

### GET /api/v1/ops/reachout-blocks

List phones currently blocked after WhatsApp Ack 463 (reach-out restriction), with remaining TTL.

**Auth:** cookie session (admin only)

**Response 200:**

```json
{
  "blocks": [
    {
      "phone": "628120000099",
      "ttlMs": 3500000,
      "expiresAt": "2026-05-02T01:30:00.000Z"
    }
  ]
}
```

---

### DELETE /api/v1/ops/reachout-blocks/:phone

Manually clear a reach-out block so outreach can resume. Writes admin audit `reachout_block_clear`.

**Auth:** cookie session (admin) + CSRF

```bash
curl -X DELETE -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  http://localhost:3000/api/v1/ops/reachout-blocks/628120000099
```

---

### GET /api/v1/analytics/completions

Light completion analytics for the current operations date.

**Auth:** cookie session or API key (`read`)

**Response 200:**

```json
{
  "date": "2026-05-02",
  "sent": 98,
  "completed": 40,
  "completionRate": 0.408,
  "byReminder": [{ "reminderId": "pagi", "title": "Reminder Pagi", "completions": 40 }]
}
```

---

### Holidays & leaves

| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `GET` | `/api/v1/holidays?limit=30` | read | Upcoming holidays + national/manual counts |
| `POST` | `/api/v1/holidays` | admin + CSRF | Body: `{ date, name, isNational? }` |
| `DELETE` | `/api/v1/holidays/:date` | admin + CSRF | Soft operational delete from DB |
| `GET` | `/api/v1/leaves?take=50` | read | Recent leaves; or `?phone=` for one user |
| `POST` | `/api/v1/leaves` | admin + CSRF | Body: `{ phone, startDate, endDate, reason? }` |
| `POST` | `/api/v1/leaves/:id/cancel` | admin + CSRF | Sets leave status to `cancelled` |

`DELETE /api/v1/reminders/:id` soft-deactivates the reminder (sets `isActive=false`, response `{ softDeleted: true }`) when delivery history exists; otherwise hard-deletes (`softDeleted: false`).

---

### GET /api/v1/wa/qr

QR / pairing status sesi WhatsApp, untuk dashboard admin.

**Auth:** cookie session **admin** — read-scoped API key sengaja **tidak**
boleh mengambil endpoint ini (vektor account-takeover: memindai QR =
menautkan perangkat ke akun WhatsApp).

**Response** — status koneksi worker; saat worker tidak terjangkau semua
field berisi null/false:

```json
{
  "connected": false,
  "qr": "2@AbCd...",
  "dataUrl": "data:image/png;base64,...",
  "generatedAt": "2026-09-15T06:00:00.000Z",
  "pairing": {
    "enabled": true,
    "phone": "62812xxxx",
    "code": "ABCD-1234",
    "generatedAt": "2026-09-15T06:00:00.000Z"
  }
}
```

## Notifications

Ad-hoc WhatsApp text messages to **registered users** only. Delivery is async via BullMQ; the worker role sends through the connected WhatsApp session.

**Integration guide (recommended for external apps):** [notification-integration-guide.md](notification-integration-guide.md)

### POST /api/v1/notifications

Enqueue a notification.

**Auth:** API key (`write`) or cookie session + CSRF

**Request body:**

```json
{
  "phone": "628120000001",
  "message": "Pengajuan Anda telah disetujui.",
  "idempotencyKey": "my-app:req-123:approved",
  "callbackUrl": "https://your-app.example/webhooks/whatsapp"
}
```

| Field | Required | Description |
| --- | --- | --- |
| `phone` | yes | Recipient phone (`08…`, `62…`, or `+62…`) |
| `message` | yes | Plain text (max `NOTIFY_MESSAGE_MAX_LENGTH`, default 4096) |
| `idempotencyKey` | no | Global unique key; duplicate returns existing notification |
| `callbackUrl` | no | HTTPS webhook; falls back to server `NOTIFY_DEFAULT_CALLBACK_URL` if set |

**Response 200:**

```json
{
  "ok": true,
  "notification": {
    "id": "clxxx",
    "phone": "628120000001",
    "message": "Pengajuan Anda telah disetujui.",
    "status": "QUEUED",
    "sentAt": null,
    "lastError": null,
    "idempotencyKey": "my-app:req-123:approved",
    "callbackUrl": "https://your-app.example/webhooks/whatsapp",
    "callbackStatus": null,
    "callbackAttempts": 0,
    "callbackedAt": null,
    "createdAt": "2026-06-20T04:00:00.000Z",
    "updatedAt": "2026-06-20T04:00:00.000Z"
  }
}
```

**Errors:** `400 phone_message_required`, `message_too_long`, `invalid_phone`, `unknown_user`, `invalid_callback_url`, `unsafe_callback_url`; `503 enqueue_failed`

`unsafe_callback_url`: callbackUrl menunjuk loopback/IP privat/link-local/metadata, gagal resolve DNS, atau memakai kredensial embedded — ditolak saat request (guard SSRF dijalankan ulang di worker sebelum pengiriman).

```bash
curl -X POST http://localhost:3000/api/v1/notifications \
  -H "Authorization: Bearer nrk_<key>" \
  -H "Content-Type: application/json" \
  -d '{"phone":"628120000001","message":"Halo dari integrasi."}'
```

---

### GET /api/v1/notifications/:id

Get notification status by ID.

**Auth:** API key (`read`) or cookie session

**Response 200:**

```json
{
  "notification": {
    "id": "clxxx",
    "status": "SENT",
    "sentAt": "2026-06-20T04:00:05.000Z",
    "...": "..."
  }
}
```

**Response 404:** `not_found`

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/notifications/clxxx
```

---

### GET /api/v1/notifications

List notifications with optional filters and cursor pagination.

**Auth:** API key (`read`) or cookie session

**Query params:**

| Param | Type | Description |
| --- | --- | --- |
| `phone` | string | Filter by phone |
| `status` | string | `QUEUED`, `SENT`, `FAILED`, `EXPIRED` |
| `take` | integer | Page size, max 200 (default 50) |
| `cursor` | string | Cursor from previous `nextCursor` |

**Response 200:**

```json
{
  "items": [ { "id": "clxxx", "status": "SENT", "...": "..." } ],
  "nextCursor": "clyyy"
}
```

```bash
curl -H "Authorization: Bearer nrk_<key>" \
  "http://localhost:3000/api/v1/notifications?status=FAILED&take=20"
```

---

### Webhook callback

When delivery reaches a terminal state (`SENT`, `FAILED`, `EXPIRED`), the worker POSTs to `callbackUrl`:

**Headers:**

```
Content-Type: application/json
X-Signature: sha256=<hmac_sha256_hex>
X-Notification-Id: <notification id>
```

**Body example:**

```json
{
  "id": "clxxx",
  "phone": "628120000001",
  "status": "SENT",
  "event": "notification.sent",
  "sentAt": "2026-06-20T04:00:05.000Z",
  "error": null,
  "timestamp": "2026-06-20T04:00:05.100Z"
}
```

Verify `X-Signature` with `NOTIFY_WEBHOOK_SECRET` (HMAC-SHA256 over the raw JSON body). See [notification-integration-guide.md](notification-integration-guide.md) for code examples.
