# new-reminder API

## Summary

The `/api/v1/*` endpoints default to `http://localhost:3000` in the `web` and `all` roles. Set `PORT` to change the port.

Every role exposes health endpoints on its own port.

Request and response fields use `camelCase`. Reminder payloads use `messageTemplate`, `maxFollowups`, and `isActive`. User payloads use `reminderPagi`, `reminderSore`, `hariKerja`, `maxFollowups`, and `isActive`. `hariKerja` is an array of weekdays from `0` (Sunday) to `6` (Saturday). Internal database column names can use `snake_case`.

## Authentication

The API supports cookie sessions and API keys.

### Cookie session (admin dashboard)

Password login and successful Accounts callbacks set the same three session cookies.

- `web_access` holds an HttpOnly access JWT with a default TTL of 15 minutes.
- `web_refresh` holds a rotating, random HttpOnly token stored as a hash, with a default TTL of 7 days.
- `web_csrf` is readable by JavaScript. Send its value in the `X-CSRF-Token` header for mutations.

For `POST`, `PUT`, `PATCH`, and `DELETE` requests authenticated by a cookie session, send the CSRF token in the following header.

```
X-CSRF-Token: <value of web_csrf cookie>
```

A missing or mismatched header returns 403.

### API key

Example bearer header for sending an API key with each request.

```
Authorization: Bearer nrk_<base64url>
```

The dedicated API key header also works.

```
X-Api-Key: nrk_<base64url>
```

API keys use the `read` scope for GET requests and `write` for mutations. API key authentication does not require CSRF.

---

## Health and observability

### GET /livez

Unauthenticated liveness probe.

**200 response**

```json
{ "status": "live", "role": "all" }
```

```bash
curl http://localhost:3000/livez
```

---

### GET /readyz

Unauthenticated readiness probe for PostgreSQL and Redis. Readiness does not depend on the WhatsApp connection in any role.

**200 response**

```json
{
  "status": "ready",
  "role": "worker",
  "checks": {
    "db": "ok",
    "redis": "ok",
    "whatsapp": "skipped_web"
  }
}
```

**503 response when PostgreSQL or Redis is unavailable**

```json
{ "status": "not_ready", "role": "worker" }
```

```bash
curl http://localhost:3000/readyz
```

---

### GET /health

Reports PostgreSQL and Redis health without authentication. Returns 503 with `status: "unhealthy"` if either check fails.

**200 response**

```json
{ "status": "healthy", "role": "all" }
```

```bash
curl http://localhost:3000/health
```

---

### GET /metrics

Returns Prometheus text with a valid `Authorization: Bearer <HEALTH_TOKEN>` header. Returns 401 if the token is unset, missing, or invalid.

```bash
curl -H "Authorization: Bearer <HEALTH_TOKEN>" http://localhost:3000/metrics
```

---

<a id="sesi-admin"></a>
## Admin sessions

### GET /api/v1/auth/sso/status

Public endpoint that returns `{ "enabled": true | false }` with
`Cache-Control: no-store` so the dashboard login page knows whether to show
the SSO-first flow or the local password form.

### GET /auth/sso/start

With Accounts enabled, a document request to `/login` without a session starts
one silent check. The `sso_probe` cookie suppresses further checks for 60
seconds. The parameters `local=1`, `logged_out=1`, `error` and `sso_error`
also suppress the check. With SSO disabled, start redirects to `/login?local=1`.

Pass an internal `next` path (default `/dashboard`). Only `mode=silent` sends
`prompt=none`. The default mode is `redirect`. For `mode=tab`, send a random
`rid` of 8–128 letters, digits, underscores or hyphens. The callback returns
the tab to `/auth/sso/complete` with `rid`, `next` and an optional `error`.

### GET /api/v1/auth/sso/callback

Accounts returns an authorization code and state. The server verifies the
transaction, PKCE and the signed ID token. Only `menara_id` can select an
active, linked admin with an eligible employee record. The session lasts at
most 12 hours including refreshes. An encrypted HttpOnly cookie holds the
logout hint. A silent check without an Accounts session returns to login
without an error. Failures return `no_access`, `sso_denied` or
`sso_unavailable` in `sso_error` on login or `error` in tab mode.

### GET /auth/sso/logout

Use a same-origin document navigation. The server revokes the refresh
family and clears the cookies. For an Accounts session with a valid hint
it redirects through Accounts end-session. Otherwise it returns directly
to `/login?logged_out=1`. Other applications keep their own sessions.

Every cookie request, read or write, checks the admin again: a disabled admin, or a linked admin whose Menara employee is deleted or no longer `AKTIF` or `CUTI`, gets `401`.

### POST /api/v1/auth/login

The default limit is 20 requests per 60 seconds per IP. Login sets the `web_access`, `web_refresh`, and `web_csrf` cookies. When `ACCOUNTS_SSO_ENABLED=true`, a successful local login records `emergency_local_login` in `admin_audit_logs` instead of `login`.

**Request body**

```json
{ "email": "admin@example.com", "password": "StrongPassword123!" }
```

**200 response**

```json
{ "ok": true }
```

**401 response** for invalid credentials.

```bash
curl -c cookies.txt -X POST http://localhost:3000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"StrongPassword123!"}'
```

---

### POST /api/v1/auth/refresh

Rotates the refresh token from `web_refresh` and issues all three cookies again.

Requires the HttpOnly `web_refresh` cookie set at login.

**200 response**

```json
{ "ok": true }
```

**401 response** if the token is invalid or expired, or the token family was revoked.

```bash
curl -b cookies.txt -c cookies.txt -X POST http://localhost:3000/api/v1/auth/refresh
```

---

### POST /api/v1/auth/logout

Revokes the active refresh token and clears authentication cookies.

Requires a cookie session and the `X-CSRF-Token` header.

**200 response**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/auth/logout \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/auth/me

Returns the authenticated admin's identity.

Requires a cookie session or an API key.

**200 response**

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

## Reminder

### GET /api/v1/reminders

Lists reminder definitions.

Requires a cookie session or an API key with `read` scope.

**200 response**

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
  }
]
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders
```

---

### GET /api/v1/reminders/:id

Returns one reminder definition and its participants.

Requires a cookie session or an API key with `read` scope.

**200 response**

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

**404 response** if the reminder does not exist.

> **Personal reminder privacy:** Reminders with `scope: "personal"` are masked across all Web Admin endpoints (`/api/v1/reminders`, `/api/v1/reminders/:id`, `/api/v1/overview`, `/api/v1/schedule/today`, `/api/v1/analytics/completions`). `title`, `messageTemplate`, `followupTemplate`, and `confirmedTemplate` are redacted; responses expose only `ownerPhone`, `ownerName`, schedule metadata, active/auto-paused status (`autoPausedAt`, `unansweredStreak`), and aggregate `deliverySummary` counts. `PATCH /api/v1/reminders/:id` and `POST /api/v1/reminders/:id/test` return `403` (`personal_reminder_readonly`) for personal reminders. `DELETE /api/v1/reminders/:id` is allowed for personal reminders (audited; no WhatsApp notice to the owner). A reminder with `deletedAt` set is omitted from listings and returns `404 not_found` on get, update, toggle, and participant endpoints.

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/pagi
```

---

### POST /api/v1/reminders

Creates or upserts a reminder definition.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body**

```json
{
  "id": "laporan_bulanan",
  "title": "Laporan Bulanan",
  "time": "14:00",
  "scheduleType": "monthly",
  "monthlyDayRule": "last_workday",
  "days": [1, 2, 3, 4, 5],
  "messageTemplate": "Halo *{name}*, mohon selesaikan *{title}*.",
  "followupTemplate": null,
  "confirmedTemplate": null,
  "ackMode": "any_reply",
  "ackKeywords": null,
  "followupStrategy": "progressive",
  "followupIntervalMinutes": null,
  "followupIntervals": [5, 8, 13, 21],
  "target": "all_active",
  "maxFollowups": 2,
  "respectHolidays": true,
  "respectWorkingDays": true,
  "respectMute": true,
  "isActive": true
}
```

Schedule types: `weekly` (default, uses `days` 0–6), `once` (requires `onceDate` `YYYY-MM-DD`, auto-deactivates after dispatch), and `monthly` (requires `monthlyDayRule`: `'1'`..`'31'`, `'first_workday'`, or `'last_workday'`). Setting `ackMode` or `followupStrategy` to `null` inherits the global defaults in `/api/v1/settings`. `ackMode: "none"` forces zero follow-ups and creates no pending reply context. The `target`, `maxFollowups`, `respectHolidays`, `respectWorkingDays`, `respectMute`, and `isActive` fields default to `all_active`, `1`, `true`, `true`, `true`, and `true` respectively.

**200 response** `{ "ok": true, "id": "sore", "revived": false }`. `revived: true` means the id belonged to a soft-deleted reminder: the definition is live again with the posted fields, its delivery history stays attached, and its old participants, pending reply context and follow-up state are cleared (ADR 0007). The `reminder_upsert` audit then carries `metadata.revived: true`.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"id":"sore","title":"Reminder Sore","time":"16:05","days":[1,2,3,4,5],"messageTemplate":"Selamat sore {name}!"}'
```

---

### PATCH /api/v1/reminders/:id

Updates a subset of the reminder definition fields.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body** can include a subset of these fields.

```json
{ "isActive": false, "maxFollowups": 3 }
```

**200 response** with the updated definition.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

### PATCH /api/v1/reminders/:id/active

Changes whether a reminder is active.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body**

```json
{ "isActive": true }
```

**200 response** with the updated definition.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/reminders/sore/active \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":true}'
```

`PATCH .../active` with `isActive: false` is **Nonaktifkan** (pause). The reminder stays in listings with `deletedAt` unset.

---

### DELETE /api/v1/reminders/:id

Deletes a reminder definition, including Absen Pagi/Sore and any employee's Personal reminder. There are no system reminders.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope. Personal-reminder deletes are audited and send no WhatsApp notice to the owner.

- **With delivery history:** sets `deletedAt` and `isActive=false`, writes `reminder_soft_delete`, stops active Follow-ups, and returns `softDeleted=true` plus `deliveryCount`. The row is omitted from listings and treated as not found on get, update, toggle, and participant endpoints. History rows remain.
- **Without delivery history:** hard-deletes the definition and returns `softDeleted=false`.

Nonaktifkan does not set `deletedAt`. Use this endpoint to remove a reminder, paused or active.

**200 response**

```json
{ "ok": true, "softDeleted": true, "deliveryCount": 3 }
```

```bash
curl -b cookies.txt -X DELETE http://localhost:3000/api/v1/reminders/absen_pagi \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/reminders/:id/participants

Lists the reminder's custom participants by phone number.

Requires a cookie session or an API key with `read` scope.

**200 response**

```json
{ "phones": ["628120000001", "628120000002"] }
```

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/reminders/sore/participants
```

---

### POST /api/v1/reminders/:id/participants

Adds custom participants by phone number.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body**

```json
{ "phones": ["628120000001", "628120000002"] }
```

**200 response**

```json
{ "ok": true }
```

An unregistered phone returns `400 { "error": "unknown_user", "phone": "..." }` and adds nobody.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/sore/participants \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phones":["628120000001"]}'
```

---

### DELETE /api/v1/reminders/:id/participants/:phone

Removes one number from a reminder's participants.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**200 response**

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

Queues an ad hoc test reminder for one number. The test bypasses scheduled reminder deduplication and can be repeated. The number remains eligible for its scheduled reminder that day.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body**

```json
{ "phone": "628120000001" }
```

**200 response**

```json
{ "ok": true, "deliveryId": "clx..." }
```

Errors include `400 phone_required`, `400 unknown_user`, `404 not_found`, and `503 dispatch_failed`. If dispatch fails, any delivery record already created is marked `FAILED` and the request can be retried. Each successful test creates a `reminder_test` admin audit entry.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/reminders/pagi/test \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001"}'
```

---

<a id="pengguna"></a>
## Users

### GET /api/v1/users

Lists users with optional search and pagination.

Requires a cookie session or an API key with `read` scope.

**Query parameters**


| Parameter | Type | Description |
| ------ | ------- | ---------------------------------- |
| `q` | string | Search by name or phone number (optional) |
| `take` | integer | Page size, up to 200 (default 50) |
| `skip` | integer | Pagination offset (default 0) |
| `trust` | string | `cold` or `verified`; any other value is ignored (optional) |
| `menara` | string | `linked` returns only users with `menaraPegawaiId` set; any other value is ignored (optional) |
| `active` | string | `true` returns only active users; any other value is ignored (optional) |


**200 response**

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

Creates a user.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body**

```json
{
  "phone": "628120000001",
  "name": "Budi Santoso",
  "role": "user"
}
```

`role` is optional. It defaults to the existing role or `user` for a new number. Only an admin session can set `role`. Requests that set it using an API key return `403 forbidden`.

**200 response**: `{ "ok": true, "phone": "628120000001" }`, with the phone in its canonical form.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/users \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"phone":"628120000001","name":"Budi Santoso"}'
```

---

### PATCH /api/v1/users/:phone

Updates a subset of user fields.

Requires a cookie session with `X-CSRF-Token` or an API key with `write` scope.

**Request body** can include a subset of these fields.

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

Only an admin session can set `role`. Requests that set it using an API key return `403 forbidden`.

**200 response**: `{ "ok": true }`.

```bash
curl -b cookies.txt -X PATCH http://localhost:3000/api/v1/users/628120000001 \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"isActive":false}'
```

---

### POST /api/v1/users/bulk-action

Applies one action to up to 100 unique phone numbers. Admin cookie session only (API keys receive `403 forbidden`). Mutations require CSRF (`X-CSRF-Token`) and the existing write rate limit.

**Request body**

```json
{
  "action": "activate",
  "phones": ["628120000001", "628120000002"]
}
```

`action` is `activate`, `deactivate`, `invite`, or `delete`. `phones` must contain 1–100 unique non-empty strings. Numbers are normalized the same way as the single-user routes. The schema rejects an empty list, more than 100 numbers, or an unknown action.

Each number is processed independently. Rules match the corresponding single-user route:

- `activate` / `deactivate` follow the same `isActive` rules as `PATCH /api/v1/users/:phone`.
- `invite` follows the same preconditions as `POST /api/v1/users/:phone/activation-invite` (active and not Verified). The invite is enqueued on the existing activation-invite queue (`enqueueActivationInvite`); it is never sent directly, so Redis per-number throttling and the global outbound gate still apply.
- `delete` follows the same guards as `DELETE /api/v1/users/:phone` (no hard-delete of Menara-linked users, ADR 0004) and also skips admins.

Skip reasons:

| Reason | When |
| ------ | ---- |
| `not_found` | No user exists for the number |
| `admin` | `deactivate` or `delete` skipped an admin |
| `already_in_state` | The user already has the target `isActive` value |
| `user_inactive` | `invite` skipped an inactive user |
| `already_verified` | `invite` skipped a Verified contact |
| `menara_linked` | `delete` skipped a Menara-linked user |
| `missing_phone` | `activate` skipped a user whose number went to someone else and who has no new one in Menara (`PATCH` answers 409) |

**200 response**

```json
{
  "succeeded": ["628120000001"],
  "skipped": [{ "phone": "628120000002", "reason": "already_in_state" }]
}
```

Each succeeded user writes one admin audit row with metadata `{ "bulk": true, "action": "<action>" }`. Audit actions: `user_patch` (`activate` / `deactivate`), `user_activation_invite` (`invite`), `user_delete` (`delete`). Skipped users are not audited.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/users/bulk-action \
  -H "Content-Type: application/json" \
  -H "X-CSRF-Token: <csrf-value>" \
  -d '{"action":"deactivate","phones":["628120000001"]}'
```

---

<a id="pengiriman"></a>
## Deliveries

### GET /api/v1/deliveries

Lists deliveries with filters and cursor pagination.

Requires a cookie session or an API key with `read` scope.

**Query parameters**


| Parameter | Type | Description |
| ------------ | ------------------- | --------------------------------------------------- |
| `date` | string (YYYY-MM-DD) | Filter by exact date |
| `dateFrom` | string (YYYY-MM-DD) | Start of the date range |
| `dateTo` | string (YYYY-MM-DD) | End of the date range |
| `reminderId` | string | Filter by reminder ID |
| `phone` | string | Filter by phone number |
| `status` | string | `QUEUED`, `SENT`, `FAILED`, `SKIPPED`, or `EXPIRED` |
| `take` | integer | Page size (default 50) |
| `cursor` | string | Cursor from the previous response for the next page |


**200 response**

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

<a id="jadwal"></a>
## Schedule

### GET /api/v1/schedule/today

Lists active reminder definitions for the current operating day.

Requires a cookie session or an API key with `read` scope.

**200 response**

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

<a id="administrasi"></a>
## Administration

Management endpoints require an admin cookie session. Operational endpoints that accept API keys identify the supported scope.

### GET /api/v1/audit-logs

Returns the last 100 audit entries.

Requires a cookie session.

**200 response**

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

Lists active API key application profiles. Never returns raw keys or webhook signing secrets.

Requires a cookie session.

**200 response**

```json
{
  "keys": [
    {
      "id": "clbbb",
      "name": "Menara Prod",
      "keyPrefix": "nrk_abc12345",
      "scopes": ["read", "write"],
      "appCode": "menara",
      "appLabel": "MENARA",
      "defaultCallbackUrl": "https://menara.example.com/webhooks/new-reminder",
      "hasWebhookSecret": true,
      "webhookSecretUpdatedAt": "2026-12-20T00:00:00.000Z",
      "createdAt": "2026-12-20T00:00:00.000Z"
    }
  ]
}
```

```bash
curl -b cookies.txt http://localhost:3000/api/v1/api-keys
```

---

### POST /api/v1/api-keys

Creates an API key (optionally configured as a per-application profile). The response shows the full API key (`key`) and per-app `webhookSecret` **once**. Store both securely.

Requires a cookie session and `X-CSRF-Token`.

**Request body**

```json
{
  "name": "Menara Prod",
  "scopes": ["read", "write"],
  "appCode": "menara",
  "appLabel": "MENARA",
  "defaultCallbackUrl": "https://menara.example.com/webhooks/new-reminder",
  "botId": "bot_default",
  "generateWebhookSecret": true
}
```

- `scopes` accepts `read` and `write` and defaults to `["read", "write"]`.
- `appCode` (optional, lowercase slug e.g. `menara`, `kinara`, `suaraku`) isolates the application profile; when provided, `appLabel` defaults to `appCode.toUpperCase()` and a dedicated `whsec_...` `webhookSecret` is generated automatically (unless `generateWebhookSecret: false`).
- `defaultCallbackUrl` (optional) is SSRF-validated on save (`400 invalid_callback_url` / `400 unsafe_callback_url` / `503 callback_dns_unavailable`).
- `botId` (optional) assigns an active WhatsApp sender bot to this API key; if omitted on creation, the current primary bot is bound once. List responses return `botId` and `botName` without exposing secrets.

**200 response**

```json
{
  "id": "clbbb",
  "name": "Menara Prod",
  "key": "nrk_<base64url>",
  "keyPrefix": "nrk_abc12345",
  "scopes": ["read", "write"],
  "appCode": "menara",
  "appLabel": "MENARA",
  "defaultCallbackUrl": "https://menara.example.com/webhooks/new-reminder",
  "hasWebhookSecret": true,
  "webhookSecret": "whsec_<base64url>",
  "webhookSecretUpdatedAt": "2026-12-20T00:00:00.000Z",
  "createdAt": "2026-12-20T00:00:00.000Z"
}
```

---

### PATCH /api/v1/api-keys/:id

Updates profile metadata (`name`, `scopes`, `appCode`, `appLabel`, `defaultCallbackUrl`, `botId`) on an active API key. Omitting `botId` preserves the existing assigned sender bot. SSRF-validates `defaultCallbackUrl` when non-empty. Writes an `api_key_update` audit entry.

Requires a cookie session and `X-CSRF-Token`.

**200 response**

```json
{ "ok": true, "key": { "id": "clbbb", "appCode": "menara", "appLabel": "MENARA", "...": "..." } }
```

---

### POST /api/v1/api-keys/:id/rotate-webhook-secret

Generates and stores a new encrypted per-application `webhookSecret` (`whsec_...`), revealed once in the response. Writes an `api_key_rotate_webhook_secret` audit entry. Subsequent terminal webhooks for notifications created by this key immediately sign with the new secret.

Requires a cookie session and `X-CSRF-Token`.

**200 response**

```json
{
  "ok": true,
  "id": "clbbb",
  "webhookSecret": "whsec_<base64url>",
  "webhookSecretUpdatedAt": "2026-12-20T01:00:00.000Z"
}
```

---

### POST /api/v1/api-keys/:id/revoke

Revokes the API key immediately.

Requires a cookie session and `X-CSRF-Token`.

**200 response**

```json
{ "ok": true }
```

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/v1/api-keys/clbbb/revoke \
  -H "X-CSRF-Token: <csrf-value>"
```

---

### GET /api/v1/overview

Returns the dashboard date, statistics, active reminders, deliveries by status, recent failures, outreach blocks, and queue depth.

Requires a cookie session or an API key with `read` scope.

**200 response**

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

`deliveryCounts` lists only the statuses that have at least one delivery today; treat a missing status as `0`.

```bash
curl -b cookies.txt http://localhost:3000/api/v1/overview
```

---

### GET /api/v1/ops/reachout-blocks

Lists numbers blocked after WhatsApp acknowledgement 463 and their remaining TTL.

Requires an admin cookie session.

**200 response**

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

Manually clears an outreach block so outreach can resume. Records the `reachout_block_clear` audit event.

Requires an admin cookie session with CSRF protection.

```bash
curl -X DELETE -b cookies.txt -H "X-CSRF-Token: $CSRF" \
  http://localhost:3000/api/v1/ops/reachout-blocks/628120000099
```

---

### GET /api/v1/analytics/completions

Returns lightweight confirmation analytics for the operating date.

Requires a cookie session or an API key with `read` scope.

**200 response**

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

<a id="hari-libur-dan-cuti"></a>
### Holidays and leave

| Method | Path | Authentication | Description |
| --- | --- | --- | --- |
| `GET` | `/api/v1/holidays?limit=30` or `?year=YYYY` | read | Upcoming holidays (default) or every holiday of one year, past dates included; always with national and manual totals. A malformed `year` returns `400 validation_error` |
| `POST` | `/api/v1/holidays` | admin + CSRF | Body `{ date, name, isNational? }` |
| `DELETE` | `/api/v1/holidays/:date` | admin + CSRF | Delete the operational record from the database |
| `GET` | `/api/v1/leaves?take=50` | read | Recent mute windows / leave entries (includes `source`: `self_service` \| `menara_sync` \| `admin`). Filter by user with `?phone=` |
| `POST` | `/api/v1/leaves` | admin + CSRF | Body `{ phone, startDate, endDate, reason? }` — creates an `admin` mute window and stops active follow-ups for that period |
| `POST` | `/api/v1/leaves/:id/cancel` | admin + CSRF | Set the mute window / leave status to `cancelled` |

---

### GET /api/v1/wa/bots

Returns all registered WhatsApp sender accounts and `primaryBotId` with administrative state (`enabled` / `adminState`) reported separately from live connectivity (`connectionState` / `isReady`).

Requires an admin cookie session (`adminRead`); responds with `Cache-Control: no-store`. Never exposes credentials, session IDs, QR codes, or pairing codes.

### POST /api/v1/wa/bots

Registers a new WhatsApp bot account (`{ name }`) in `pending_pairing` status without sending any activation invitations. Requires an admin cookie session with `X-CSRF-Token` (`adminWrite`) and writes a `whatsapp_bot_create` audit entry.

### GET /api/v1/wa/bots/:id

Returns one WhatsApp bot summary (`{ bot }`). Requires an admin cookie session (`adminRead`); returns `404` (`bot_not_found`) if unknown.

### PATCH /api/v1/wa/bots/:id

Renames a WhatsApp bot (`{ name }`, 1–80 characters) and/or toggles administrative availability (`{ enabled: boolean }`). Disabling a bot stops new scheduled sends and rejects new API key notifications (`409 bot_disabled`) for that bot without stalling other bots. Requires an admin cookie session with `X-CSRF-Token` (`adminWrite`) and records redacted audit entries (`whatsapp_bot_rename`, `whatsapp_bot_enable`, `whatsapp_bot_disable`).

### GET /api/v1/wa/bots/:id/qr

Returns the selected bot's QR code (`qr`, `dataUrl`) and pairing status (`botId`, `connected`, `pairing`). Requires an admin cookie session (`adminRead`) with `Cache-Control: no-store`.

### POST /api/v1/wa/bots/:id/reconnect

Triggers an administrative reconnect for the selected bot in the worker (proxied via `WORKER_HEALTH_URL` in split mode). Requires `adminWrite` and records a `whatsapp_bot_reconnect` audit entry.

### PATCH /api/v1/wa/primary

Switches the singleton `primaryBotId` (`{ botId }`) to another paired `active` bot for future system messages (health reports and unkeyed notifications). Already-queued jobs keep their original sender. Requires `adminWrite`, responds with `Cache-Control: no-store`, and records a `whatsapp_bot_set_primary` audit entry.

---

### GET /api/v1/wa/qr

Returns the WhatsApp QR code and pairing status for the admin dashboard.

Requires an admin cookie session. Only admins can access the QR code because scanning it links a device to the WhatsApp account.

The response contains the worker connection status. If the worker is unreachable, every field is null or false.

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

<a id="notifikasi"></a>
## Notifications

Ad hoc WhatsApp text messages are available only for registered users. BullMQ queues delivery and the worker sends through its connected WhatsApp session.

[External integration guide](notification-integration-guide.md)

### POST /api/v1/notifications

Queues a single transactional notification to a registered internal employee.

Requires an API key with `write` scope or a cookie session with CSRF protection.

**Request body (standardized thin envelope)**

```json
{
  "recipient": { "menaraPegawaiId": "peg_123" },
  "message": "Tiket KONS-2026-001 telah dijawab. Silakan buka Menara.",
  "topic": "Konsultasi SDM",
  "priority": "urgent",
  "idempotencyKey": "menara:konsultasi:KONS-2026-001:replied",
  "callbackUrl": "https://menara.example.com/webhooks/new-reminder"
}
```

| Field | Required | Description |
| --- | --- | --- |
| `recipient` | Yes (or legacy `phone`) | Mutually exclusive selector: `{ "menaraPegawaiId": "..." }`, `{ "nip": "..." }`, or `{ "phone": "..." }`. Legacy top-level `phone` remains supported for backward compatibility. On local cache miss when Menara sync is configured, the gateway runs a single-flight, 30-second-cooldown incremental Menara sync once before rejecting |
| `message` | Yes | Caller-rendered plain text, limited by `gateway.maxMessageLength` (default 4096) |
| `topic` | No | Optional short label (max 80 chars). Combined with the API key profile's `appLabel` into `*[APP_LABEL · topic]*` (or `*[APP_LABEL]*` when omitted) |
| `priority` | No | Outbound lane: `urgent` (zero wave delay, high BullMQ priority) or `normal` (default; routed through 5-minute Wave pools). Invalid values return `400 invalid_priority` |
| `idempotencyKey` | No | Deduplicates within the API key scope (`{app}:{module}:{entityId}:{event}` recommended). A duplicate returns the existing notification with `deduplicated: true` |
| `callbackUrl` | No | Validated HTTP(S) callback override. Defaults to the API key profile's `defaultCallbackUrl`, then `NOTIFY_DEFAULT_CALLBACK_URL` |
| `sensitive` | No | `true` for a text nobody may read back, such as a login code (default `false`). WhatsApp shows it as sent, but the database, API responses and dashboard hold only `[isi pesan disembunyikan]`, and Redis drops the queued text once the job is sent, expired or failed. The batch endpoint also accepts it at the top level, for items that do not name their own |

**200 response**

```json
{
  "ok": true,
  "notification": {
    "id": "clxxx",
    "phone": "628120000001",
    "message": "*[MENARA · Konsultasi SDM]*\nTiket KONS-2026-001 telah dijawab. Silakan buka Menara.",
    "topic": "Konsultasi SDM",
    "status": "QUEUED",
    "sentAt": null,
    "lastError": null,
    "idempotencyKey": "menara:konsultasi:KONS-2026-001:replied",
    "callbackUrl": "https://menara.example.com/webhooks/new-reminder",
    "callbackStatus": null,
    "callbackAttempts": 0,
    "callbackedAt": null,
    "createdAt": "2026-12-20T04:00:00.000Z",
    "updatedAt": "2026-12-20T04:00:00.000Z"
  }
}
```

**Errors:** `400 phone_message_required`, `invalid_recipient`, `invalid_priority`, `invalid_topic`, `message_too_long`, `invalid_phone`, `unknown_user`, `recipient_missing_phone`, `invalid_callback_url`, `unsafe_callback_url`; `409 callback_secret_missing`, `bot_disabled`, `bot_pending_pairing`, `sender_not_found`; `503 enqueue_failed`, `callback_dns_unavailable`.

`409 bot_disabled` is returned for new notifications when the API key's assigned WhatsApp bot is disabled (checked after idempotency deduplication, before persistence or enqueueing; in batch requests, affected items fail individually with `error: "bot_disabled"` while valid replays remain deduplicated). Temporarily disconnected active bots are accepted under the existing notification SLA deadline.

`409 callback_secret_missing` is returned for a new notification that has a callback URL (its own, the application's `defaultCallbackUrl`, or the server default) when neither the API key's `webhookSecret` nor `NOTIFY_WEBHOOK_SECRET` can sign it. Nothing is stored. Messages without a callback and idempotent replays are unaffected; in a batch only the affected items fail. Create the secret with the rotate action on the API key, then retry.

`unsafe_callback_url` indicates a loopback, private, link-local, or metadata IP, a hostname missing from DNS, or embedded credentials. The request rejects it, and the worker repeats the SSRF checks before delivery.

`callback_dns_unavailable` indicates the callback host failed DNS resolution temporarily or took more than 3 seconds. Retry the request because no notification was stored. If temporary DNS failure occurs in the worker, it records `callbackStatus: failed` and retries the webhook job.

---

### POST /api/v1/notifications/batch

Queues up to 100 transactional notifications in one request, defaulting to the `normal` 5-minute `Wave pool` lane. Every item **must** provide a per-application `idempotencyKey`.

Requires an API key with `write` scope or a cookie session with CSRF protection.

**Request body**

```json
{
  "topic": "Penugasan Baru",
  "priority": "normal",
  "items": [
    {
      "recipient": { "menaraPegawaiId": "peg_123" },
      "message": "Anda ditugaskan pada kegiatan Sensus Ekonomi.",
      "idempotencyKey": "kinara:assignment:441:assigned"
    },
    {
      "recipient": { "nip": "199001012015031001" },
      "message": "Anda ditugaskan pada kegiatan Sensus Ekonomi.",
      "idempotencyKey": "kinara:assignment:442:assigned"
    }
  ]
}
```

**200 response**

```json
{
  "ok": true,
  "summary": { "total": 2, "queued": 2, "deduplicated": 0, "failed": 0 },
  "results": [
    { "index": 0, "ok": true, "deduplicated": false, "notification": { "id": "clx1", "status": "QUEUED" } },
    { "index": 1, "ok": true, "deduplicated": false, "notification": { "id": "clx2", "status": "QUEUED" } }
  ]
}
```

Per-item failures (such as `idempotency_key_required`, `unknown_user`, `recipient_missing_phone`, `unsafe_callback_url`) are returned in `results[i]` without aborting valid sibling items.

---

### GET /api/v1/notifications/:id

Reads a notification's status by ID.

Requires an API key with `read` scope or a cookie session.

**200 response**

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

**404 response** with `not_found`.

```bash
curl -H "Authorization: Bearer nrk_<key>" http://localhost:3000/api/v1/notifications/clxxx
```

---

### GET /api/v1/notifications

Lists notifications with filters and cursor pagination.

Requires an API key with `read` scope or a cookie session.

**Query parameters**

| Parameter | Type | Description |
| --- | --- | --- |
| `phone` | string | Filter by phone number |
| `status` | string | `QUEUED`, `SENT`, `FAILED`, `EXPIRED` |
| `take` | integer | Page size, up to 200 (default 50) |
| `cursor` | string | `nextCursor` from the previous response |

**200 response**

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

<a id="impor-pengguna-dan-status-operasi"></a>
## User import and operational status

`POST /api/v1/users/bulk` accepts `{"csv":"phone,name\\n<nomor>,<nama>"}`. It requires an API key with `write` scope or a cookie session with CSRF protection. An empty CSV returns `400 csv_required` and a CSV longer than 65,536 characters returns `413 csv_too_large`. The API normalizes and deduplicates numbers before upserting and returns `{ok:true,summary:{total,unique,inserted,updated,skipped,failed,skippedRows,errors}}`. The audit action is `user_bulk_upsert`. Keep employee CSV data out of examples, documentation, and logs.

`GET /api/v1/status` accepts an API key with `read` scope or a cookie session. It maps the pairing-free WhatsApp session snapshot (`GET /wa/status` on the worker, or in-process when `REMINDER_ROLE=all`) with a 3-second timeout. `whatsapp` is `connected` when the session is open, `disconnected` when the worker responds but the session is closed, and `unreachable` on fetch failure or timeout. The response shape still includes `reconnectAttempts`, `adminPhone`, and `pairing.enabled`, `pairing.phone`, `pairing.code`, and `pairing.generatedAt`; those extra fields stay at their defaults because the snapshot does not expose them. Pairing codes stay on the admin-only QR endpoint. Keep pairing data out of logs and publications. The separate WhatsApp QR endpoint requires an admin cookie session.

---

## Live operational settings

Admin cookie session only (API keys receive `403 forbidden`). Mutations require CSRF (`X-CSRF-Token`) and write an `admin_audit_logs` entry (`settings_update`) with redacted secret values.

### GET /api/v1/settings

Returns the typed operational settings map, write-only secret metadata (`configured`, redacted `hint`), and read-only server status indicators (`status.menaraSyncConfigured`). Infrastructure secrets (`DATABASE_URL`, `REDIS_URL`, JWT secrets, `MENARA_API_KEY`, Baileys session state) are never exposed.

### PATCH /api/v1/settings

Accepts `{"settings": { ... }}` with registered operational keys (`botHealth.reportMode`, `botHealth.reportTime`, `botHealth.reportIntervalHours`, `botHealth.minOutageMinutes`, `botHealth.failureAlertCooldownMinutes`, `botHealth.alertWebhookUrl`, `externalSync.holidaySyncEnabled`, `externalSync.holidaySyncTime`, `externalSync.holidayApiUrl`, `externalSync.menaraAuthorityEnabled`, `externalSync.menaraSyncIntervalMinutes`, `trustGate.vcardDisplayName`, `trustGate.vcardOrg`, `trustGate.coldContactFooter`, `gateway.notificationSlaMinutes`, `gateway.maxMessageLength`, `gateway.webhookMaxAttempts`, `antiBan.waveCapacity`, `antiBan.globalMinDelayMs`, `antiBan.globalMaxDelayMs`, `antiBan.perPhoneMinMs`, `antiBan.perPhoneJitterMs`, `antiBan.perPhoneTrustedMinMs`, `antiBan.perPhoneTrustedJitterMs`, `antiBan.blastMaxRecipients`, `antiBan.blastSkipColdContacts`, `antiBan.reachoutBlockTtlHours`, `schedules.muteApprovalPolicy`, `schedules.maxSelfServiceMuteDays`, `schedules.reminderSlaMinutes`, `schedules.defaultAckMode`, `schedules.defaultAckKeywords`, `schedules.defaultFollowupStrategy`, `schedules.defaultFollowupIntervalMinutes`, `schedules.defaultFollowupIntervals`, `schedules.defaultMaxFollowups`, `schedules.defaultFollowupTemplate`, `schedules.defaultConfirmedTemplate`). Unknown keys (including infrastructure secret names) return `400 unknown_setting`; invalid values (including `antiBan.globalMaxDelayMs < antiBan.globalMinDelayMs`) or SSRF-blocked webhook URLs return `400 invalid_setting`. Saved changes persist in PostgreSQL (`settings` with `ops.` prefix) and invalidate cached snapshots across `web`, `scheduler`, and `worker` via Redis within seconds.

### GET /api/v1/users/menara-pending-invite-count

Requires a cookie session or an API key with `read` scope. Returns `{ count }` — the number of Menara-linked, active users whose `contactTrust` is not `verified`. The body contains no PII. After Menara sync, admins use this count (and `GET /api/v1/users?menara=linked&active=true&trust=cold`) to select Cold contacts and send activation invites through `POST /api/v1/users/bulk-action` (`invite`). Sync never enqueues invites.

### GET /api/v1/users/menara-anomalies

Returns active, non-deleted `menara_pegawai` roster anomalies (`missingPhone` and `phoneConflict`) alongside total counts (`{ anomalies, counts: { missingPhone, phoneConflict } }`). Supports optional `?reason=missingPhone|phoneConflict`.

### POST /api/v1/menara/sync

Admin cookie session + CSRF. Triggers an immediate Menara incremental sync (falling back to a full snapshot if no cursor is stored yet), writes a `menara_sync` audit entry, and returns `{ ok: true, summary }`. The body `{ "mode": "snapshot" }` asks for a full snapshot. Returns `400 menara_not_configured` when Menara credentials are not configured, and `502 { "error": "menara_sync_failed", "code": "..." }` when Menara cannot be read.

### POST /api/v1/users/:phone/activation-invite

Admin cookie session + CSRF. Enqueues a one-time onboarding greeting and official bot `vCard` for an active `Cold contact` (`user_activation_invite` audit log). Returns `409 already_verified` if the user is already a `Verified contact`, or `400 user_inactive` if inactive.

> **Menara identity locks & normalization:** `POST /api/v1/users` and `POST /api/v1/users/bulk` normalize Indonesian phone numbers to canonical `628...` (`400 invalid_phone` on invalid input). For users with `menaraPegawaiId`, `PATCH /api/v1/users/:phone` rejects `name`/`phone` mutations (`409 menara_managed_field`) and `DELETE /api/v1/users/:phone` rejects hard-deletion (`409 menara_user_delete_forbidden`) in favor of `isActive: false`. `GET /api/v1/users` includes `contactTrust`, `verifiedAt`, and `menaraPegawaiId` and supports `?trust=cold|verified`, `?menara=linked`, and `?active=true`.

### POST /api/v1/holidays/sync

Triggers a manual national holiday sync immediately (admin cookie session + CSRF) and writes a `holiday_sync` audit entry. Returns `{ ok, years, count, ... }`.

## Webhook

When delivery reaches `SENT`, `FAILED`, or `EXPIRED`, the worker sends a POST to `callbackUrl`.

**Header:**

```
Content-Type: application/json
X-Signature: sha256=<hmac_sha256_hex>
X-Notification-Id: <notification id>
```

**Example body**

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

Verify `X-Signature` by computing the HMAC-SHA256 of the raw JSON body with the owning `ApiKey` profile's `webhookSecret` (legacy API keys without a dedicated secret fall back to `NOTIFY_WEBHOOK_SECRET`). The [integration guide](notification-integration-guide.md) includes complete examples for Menara, Kinara, and Suaraku.

## References

Routes live in `apps/web/src/routes/api/`. Authentication, schemas, mappers, and tests define the contract. [Database](database.md), [architecture](architecture.md), [operations](operations.md), and [notification integration](notification-integration-guide.md).
