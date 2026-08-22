# Security

## Supported versions


| Version | Supported |
| ------- | --------- |
| 0.1.x   | Yes       |
| < 0.1.0 | No        |


## Reporting a vulnerability

Email: **[izzudin609@gmail.com](mailto:izzudin609@gmail.com)**

Please include:

- A description of the vulnerability and its potential impact.
- Steps to reproduce or a proof-of-concept.
- Any suggested mitigations.

You will receive an acknowledgement within 72 hours. Please do not open a public GitHub issue for security vulnerabilities.

## Security considerations

### Secrets management

**Generating secrets:**

```bash
# Generate a cryptographically strong JWT secret (≥32 bytes → 44 base64 chars)
openssl rand -base64 48

# Generate a HEALTH_TOKEN
openssl rand -hex 32
```

Set `WEB_JWT_ACCESS_SECRET` and `WEB_JWT_REFRESH_SECRET` to different values, each ≥32 characters in production. Short or reused secrets allow JWT forgery.

**Admin passwords** are hashed with argon2id (via the `argon2` package). Never store or log plaintext passwords. Use the bootstrap script to create the first admin:

```bash
npm run web:bootstrap-admin -- admin@example.com 'StrongPassword123!'
```

**API keys** are stored as SHA-256 hashes. The full key (`nrk_<base64url>`) is shown only once at creation time — there is no way to retrieve it afterward.

**Environment variables** must be loaded from `.env` or the deployment environment, never hardcoded. Do not commit `.env`, `*.env`, or any file containing a real secret to the repository. The `.gitignore` excludes `.env` and `.baileys_auth/`.

### Network exposure

- The health server (`/livez`, `/readyz`, `/health`, `/metrics`) binds to `HEALTH_BIND` (default `0.0.0.0`). In production, restrict with a firewall or set `HEALTH_BIND=127.0.0.1` if behind a reverse proxy.
- Protect `/health` in production with `HEALTH_TOKEN`. Requests must include `Authorization: Bearer <token>`.
- The web role should sit behind a TLS-terminating reverse proxy (nginx, Caddy). Set `WEB_COOKIE_SECURE=true` and `WEB_TRUST_PROXY=true` in that configuration.
- PostgreSQL and Redis ports (5432, 6379) must not be exposed to the public internet. In Docker Compose they are bound to the internal network by default.

### WhatsApp session protection

The Baileys auth directory (`BAILEYS_AUTH_DIR`, default `.baileys_auth`) contains session credentials that identify the bot's WhatsApp account. If this directory is leaked, an attacker can impersonate the bot.

- In Docker, the auth directory is mounted as persistent storage accessible only to the worker container. Production Coolify/single-server deploys should prefer a stable host bind mount such as `/opt/new-reminder/baileys_auth:/app/.baileys_auth`; named volumes are acceptable only when the Compose project/stack name is stable.
- Never commit `.baileys_auth/` — it is listed in `.gitignore`.
- Restrict filesystem permissions: the directory should be readable only by the user running the worker process. For the current Docker image, `chmod 700 /opt/new-reminder/baileys_auth` is sufficient; if the container is changed to run as `node`, set ownership to UID/GID `1000`.
- If the session is compromised, log out from WhatsApp linked devices and delete the auth directory to force a new QR scan.

### Rate limiting

**Inbound WhatsApp messages** are rate-limited to 10 messages per 60 seconds per phone number, tracked in the `rate_limit` table.

**Web login** is rate-limited to `WEB_LOGIN_RATE_MAX` (default 20) requests per `WEB_LOGIN_RATE_TIME_WINDOW_MS` (default 60 000 ms) per IP, enforced by `@fastify/rate-limit`. In production, lower `WEB_LOGIN_RATE_MAX` to reduce brute-force risk (suggested: 5–10).

### Known accepted risks (audit 2026-08-22)

- **DNS rebinding pada webhook callback (residual)**: `assertPublicHttpUrl()` me-resolve dan memvalidasi DNS terpisah dari `fetch()` worker, sehingga ada jendela TOCTOU: host yang dikendalikan penyerang bisa mengembalikan IP publik saat validasi lalu IP privat saat koneksi. Mitigasi penuh butuh pinning IP tervalidasi ke socket (undici custom dispatcher) — diundur sebagai pengembangan terpisah. Operator dengan kebutuhan ketat sebaiknya mengunci egress worker.
- **PII CSV incident**: dua file `database_pegawai*.csv` (nama + nomor HP pegawai) pernah ter-commit. Mereka telah di-untrack; jalankan `git filter-repo --invert-paths --path database_pegawai.csv --path database_pegawai_nomor_nama.csv --path graphify-out --path scratch --force` lalu force-push untuk membersihkan riwayat (lihat runbook), karena clone lama masih memuat datanya.

### Security headers

Respons API/health membawa CSP deny-all (`default-src 'none'; frame-ancestors 'none'`); seluruh respons (termasuk SPA) membawa `frame-ancestors 'none'`; HSTS dikirim saat mode secure (`NODE_ENV=production` atau `WEB_COOKIE_SECURE=true`). CSP penuh untuk aset SPA (script/style/font allowlist) masih berupa tindak lanjut terpisah — jangan memasang CSP ketat global tanpa audit aset dashboard.

**Outbound throttle** enforces a per-phone delay (`THROTTLE_MIN_MS` + random jitter) stored in Redis. This prevents the bot from sending messages too rapidly to a single number and triggering WhatsApp anti-spam measures.

### Logging redaction

Pino is configured to automatically redact the `body` and `*.body` fields from all log entries. This prevents message content (which may contain personal data or attendance information) from appearing in logs.

Never add logging statements that print raw WhatsApp message bodies, user phone numbers with PII, or auth tokens.

### CSRF protection

The web dashboard uses a double-submit cookie pattern:

- On login, three cookies are set: `web_access` (HttpOnly, JWT), `web_refresh` (HttpOnly), and `web_csrf` (readable by JavaScript).
- All state-mutating requests made by a cookie-authenticated admin session must include the header `X-CSRF-Token: <value of web_csrf cookie>`.
- The server rejects mutations that lack a matching CSRF token, preventing cross-site request forgery.
- API key authentication (`Authorization: Bearer` or `X-Api-Key`) does not require CSRF tokens, as API keys are not stored in cookies.

### Refresh token rotation

- Refresh tokens use a family-based rotation scheme.
- Each use of a refresh token issues a new token and invalidates the old one.
- If a previously used token in a family is presented again (replay attack), the entire family is immediately revoked, invalidating all sessions for that admin.
- Refresh tokens are stored as SHA-256 hashes (`token_hash`) in `admin_refresh_tokens`. The plaintext token is never persisted.
- Tokens expire after `WEB_REFRESH_TOKEN_TTL_SECONDS` (default 604 800 s = 7 days). In high-security environments, reduce this value.
