import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

// HTTP contract (#100): who may call each route. Expectations describe the wire,
// not the framework, so the same file must pass against the Start server.
const HEALTH_TOKEN = vi.hoisted(() => {
  process.env.MENARA_BASE_URL = ''; // an admin request reaches the sync route; it must not call Menara
  return (process.env.HEALTH_TOKEN = 'http-contract-health-token');
});

import { assertApiError, createCredentials, startWebApp, type Credentials, type WebApp } from './support/web-app';

type Route = readonly [method: string, path: string];

// IDs that do not exist: a request that passes the guard then changes nothing.
const NO_ID = 'http-contract-missing';
const NO_PHONE = '6280000000000';

/** Each answers for itself: none of these is the guard's `unauthorized`. */
const PUBLIC: [method: string, path: string, statusCode: number, body: object][] = [
  ['GET', '/api/v1/auth/sso/status', 200, { enabled: false }],
  ['POST', '/api/v1/auth/login', 400, { error: 'email_password_required' }],
  ['POST', '/api/v1/auth/refresh', 401, { error: 'no_refresh' }],
  ['POST', '/api/v1/auth/logout', 200, { ok: true }],
  ['GET', '/livez', 200, { status: 'live', role: 'all' }],
  ['GET', '/readyz', 200, { status: 'ready', role: 'all', checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' } }],
  ['GET', '/health', 200, { status: 'healthy', role: 'all' }],
];
const HEALTH: Route[] = [
  ['GET', '/metrics'],
  ['GET', '/wa/status'],
];
const READ: Route[] = [
  ['GET', '/api/v1/analytics/completions'],
  ['GET', '/api/v1/deliveries'],
  ['GET', '/api/v1/holidays'],
  ['GET', '/api/v1/leaves'],
  ['GET', '/api/v1/notifications'],
  ['GET', `/api/v1/notifications/${NO_ID}`],
  ['GET', '/api/v1/ops/queues'],
  ['GET', '/api/v1/overview'],
  ['GET', '/api/v1/reminders'],
  ['GET', `/api/v1/reminders/${NO_ID}`],
  ['GET', `/api/v1/reminders/${NO_ID}/participants`],
  ['GET', '/api/v1/schedule/today'],
  ['GET', '/api/v1/status'],
  ['GET', '/api/v1/users'],
  ['GET', '/api/v1/users/menara-anomalies'],
  ['GET', '/api/v1/users/menara-pending-invite-count'],
];
const WRITE: Route[] = [
  ['POST', '/api/v1/notifications'],
  ['POST', '/api/v1/notifications/batch'],
  ['POST', '/api/v1/reminders'],
  ['PATCH', `/api/v1/reminders/${NO_ID}`],
  ['DELETE', `/api/v1/reminders/${NO_ID}`],
  ['PATCH', `/api/v1/reminders/${NO_ID}/active`],
  ['POST', `/api/v1/reminders/${NO_ID}/participants`],
  ['DELETE', `/api/v1/reminders/${NO_ID}/participants/${NO_PHONE}`],
  ['POST', `/api/v1/reminders/${NO_ID}/test`],
  ['POST', '/api/v1/users'],
  ['PATCH', `/api/v1/users/${NO_PHONE}`],
  ['DELETE', `/api/v1/users/${NO_PHONE}`],
  ['POST', '/api/v1/users/bulk'],
];
const ADMIN_READ: Route[] = [
  ['GET', '/api/v1/api-keys'],
  ['GET', '/api/v1/audit-logs'],
  ['GET', '/api/v1/ops/reachout-blocks'],
  ['GET', '/api/v1/settings'],
  ['GET', '/api/v1/wa/bots'],
  ['GET', `/api/v1/wa/bots/${NO_ID}`],
  ['GET', `/api/v1/wa/bots/${NO_ID}/qr`],
  ['GET', '/api/v1/wa/qr'],
  ['GET', '/api/v1/wa/status'],
];
const ADMIN_WRITE: Route[] = [
  ['POST', '/api/v1/api-keys'],
  ['PATCH', `/api/v1/api-keys/${NO_ID}`],
  ['POST', `/api/v1/api-keys/${NO_ID}/revoke`],
  ['POST', `/api/v1/api-keys/${NO_ID}/rotate-webhook-secret`],
  ['POST', '/api/v1/holidays'],
  ['DELETE', '/api/v1/holidays/1999-01-01'],
  ['POST', '/api/v1/holidays/sync'],
  ['POST', '/api/v1/leaves'],
  ['POST', '/api/v1/leaves/0/cancel'],
  ['POST', '/api/v1/menara/sync'],
  ['DELETE', `/api/v1/ops/reachout-blocks/${NO_PHONE}`],
  ['PATCH', '/api/v1/settings'],
  ['POST', '/api/v1/users/bulk-action'],
  ['POST', `/api/v1/users/${NO_PHONE}/activation-invite`],
  ['POST', '/api/v1/wa/bots'],
  ['PATCH', `/api/v1/wa/bots/${NO_ID}`],
  ['POST', `/api/v1/wa/bots/${NO_ID}/reconnect`],
  ['PATCH', '/api/v1/wa/primary'],
];
const ME: Route = ['GET', '/api/v1/auth/me'];

let app: WebApp;
let who: Credentials;

beforeAll(async () => {
  app = await startWebApp();
  who = await createCredentials(app);
});

afterAll(async () => {
  await who?.remove();
  await app.close();
});

type Auth = { headers?: Record<string, string>; cookies?: Record<string, string> };

// `test.each` spreads a row into loosely typed arguments, so a row comes back as unknown[].
const call = (row: readonly unknown[], auth: Auth = {}) => {
  const [method, url] = row as Route;
  return app.inject({ method, url, ...auth });
};

const assertAllowed = (res: { statusCode: number; body: string }) =>
  assert.ok(![401, 403].includes(res.statusCode) && res.statusCode < 500, `${res.statusCode} ${res.body}`);

describe('without credentials', () => {
  test.each([...READ, ...WRITE, ...ADMIN_READ, ...ADMIN_WRITE, ME])('%s %s -> 401', async (...route) => {
    assertApiError(await call(route), 401, 'unauthorized');
  });

  test.each(PUBLIC)('%s %s needs none', async (method, url, statusCode, body) => {
    const res = await app.inject({ method, url });
    assert.equal(res.statusCode, statusCode, res.body);
    assert.deepEqual(res.json(), body);
  });
});

describe('API key scopes', () => {
  test.each(READ)('%s %s needs read', async (...route) => {
    assertApiError(await call(route, { headers: who.key.unscoped }), 403, 'forbidden');
    assertAllowed(await call(route, { headers: who.key.read }));
    assertAllowed(await call(route, { headers: who.key.write })); // write implies read
  });

  test.each(WRITE)('%s %s needs write, and no CSRF token', async (...route) => {
    assertApiError(await call(route, { headers: who.key.read }), 403, 'forbidden');
    assertAllowed(await call(route, { headers: who.key.write }));
  });

  test.each([...ADMIN_READ, ...ADMIN_WRITE])('%s %s refuses even a full-access key', async (...route) => {
    assertApiError(await call(route, { headers: who.key.all }), 403, 'forbidden');
  });
});

describe('admin session', () => {
  test.each([...READ, ...ADMIN_READ, ME])('%s %s needs no CSRF token', async (...route) => {
    assertAllowed(await call(route, { cookies: who.admin.cookies }));
  });

  test.each([...WRITE, ...ADMIN_WRITE])('%s %s needs the matching CSRF token', async (...route) => {
    const { cookies, headers } = who.admin.write;
    assertApiError(await call(route, { cookies }), 403, 'csrf_required');
    assertApiError(await call(route, { cookies, headers: { 'x-csrf-token': 'wrong' } }), 403, 'csrf_required');
    // Letting this one through would call the public holiday API.
    if (route[1] !== '/api/v1/holidays/sync') assertAllowed(await call(route, { cookies, headers }));
  });

  test('an altered access cookie -> 401 invalid_token', async () => {
    const cookies = { ...who.admin.cookies, web_access: `${who.admin.cookies.web_access}x` };
    assertApiError(await call(ME, { cookies }), 401, 'invalid_token');
  });
});

describe('presenting an API key', () => {
  const USERS: Route = ['GET', '/api/v1/users'];

  test('Authorization: Bearer works like X-Api-Key', async () => {
    assertAllowed(await call(USERS, { headers: { authorization: `Bearer ${who.key.read['x-api-key']}` } }));
  });

  test('Bearer wins when both headers are sent', async () => {
    const headers = { ...who.key.read, authorization: 'Bearer nrk_no_such_key_000000' };
    assertApiError(await call(USERS, { headers }), 401, 'invalid_api_key');
  });

  test('an unknown key -> 401 invalid_api_key, even next to a valid admin session', async () => {
    const headers = { 'x-api-key': 'nrk_no_such_key_000000' };
    assertApiError(await call(USERS, { headers, cookies: who.admin.cookies }), 401, 'invalid_api_key');
  });

  test('/auth/me identifies any valid key, whatever its scopes', async () => {
    const res = await call(ME, { headers: who.key.unscoped });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().kind, 'apiKey');
  });
});

describe('health token', () => {
  test.each(HEALTH)('%s %s needs the exact token', async (...route) => {
    for (const headers of [{}, { authorization: 'Bearer wrong' }, who.key.all]) {
      const res = await call(route, { headers: headers as Record<string, string> });
      // Not assertApiError: /wa/status does not carry the API's strict CSP.
      assert.equal(res.statusCode, 401);
      assert.deepEqual(res.json(), { error: 'unauthorized' });
    }
    assertAllowed(await call(route, { headers: { authorization: `Bearer ${HEALTH_TOKEN}` } }));
  });
});
