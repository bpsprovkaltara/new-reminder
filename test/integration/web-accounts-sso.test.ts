import assert from 'node:assert/strict';
import { afterAll, beforeAll, beforeEach, test, vi } from 'vitest';
import { buildWebApp, createCredentials, startWebApp, type WebApp } from './support/web-app';
import { randomUUID } from 'node:crypto';
import { env } from '../../src/config/env';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { signAccess } from '../../src/web/auth';
import { getPrisma } from '../../src/infra/prisma';
import type { InjectResponse } from '../support/http-client';
import { fakeAccounts } from './support/fake-accounts';

let app: WebApp;
const accounts = fakeAccounts();
const prisma = getPrisma();
const id = randomUUID();
const email = id + '@example.test';
const original = { ...env };
beforeEach(() => {
  Object.assign(env, accounts.config);
  return () => { Object.assign(env, original); vi.useRealTimers(); };
});
beforeAll(async () => {
  app = await startWebApp();
  await prisma.menaraPegawai.create({ data: { id, nip: id, namaLengkap: 'Test', status: 'CUTI' } });
  await prisma.adminUser.create({ data: { id, email, menaraPegawaiId: id } });
});
afterAll(async () => {
  await accounts.stop();
  await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: id } });
  await prisma.adminUser.delete({ where: { id } });
  await prisma.menaraPegawai.delete({ where: { id } });
  await app.close();
});

test('SSO is off by default and never probes Accounts', async () => {
  Object.assign(env, original);
  assert.equal((await app.inject({ url: '/login' })).statusCode, 200);
  const start = await app.inject({ url: '/auth/sso/start' });
  assert.equal(start.statusCode, 302);
  assert.equal(start.headers.location, '/login?local=1');
});

function cookiesOf(response: InjectResponse): Record<string, string> {
  return Object.fromEntries([response.headers['set-cookie'] ?? []].flat().map((line) =>
    line.split(';')[0]!.split('=')));
}

async function begin(params = '') {
  const response = await app.inject({ url: '/auth/sso/start' + params });
  assert.equal(response.statusCode, 302);
  const authorize = new URL(String(response.headers.location));
  assert.equal(authorize.origin + authorize.pathname, accounts.config.ACCOUNTS_URL + '/api/auth/oauth2/authorize');
  const query = authorize.searchParams;
  assert.equal(query.get('client_id'), 'new-reminder');
  assert.equal(query.get('redirect_uri'), accounts.config.WEB_PUBLIC_URL + '/api/v1/auth/sso/callback');
  assert.equal(query.get('response_type'), 'code');
  assert.equal(query.get('scope'), 'openid profile email');
  assert.equal(query.get('code_challenge_method'), 'S256');
  for (const key of ['state', 'nonce', 'code_challenge']) assert.ok(query.get(key));
  return { query, cookies: cookiesOf(response), response };
}

test('a verified manager on leave gets the regular admin cookies and CSRF protection', async () => {
  const { query, cookies, response } = await begin('?next=%2Fschedule%3Fx%3D1');
  assert.equal(query.has('prompt'), false);
  assert.match(String(response.headers['set-cookie']), /__Secure-sso_ctx_\S+.*Max-Age=3600.*HttpOnly.*Secure.*SameSite=Lax/i);
  const result = await app.inject({ url: accounts.approve(query, { menara_id: id }), cookies });
  assert.equal(result.headers.location, '/schedule?x=1');
  assert.match(String(result.headers['set-cookie']), /__Secure-sso_hint=.*HttpOnly.*Secure.*SameSite=Lax/i);
  assert.ok(await prisma.adminAuditLog.findFirst({ where: { actorAdminId: id, action: 'sso_login' } }));
  const session = cookiesOf(result);
  assert.ok(session.web_access && session.web_refresh && session.web_csrf);
  assert.ok(accounts.tokens.length > 0);
  assert.ok(!JSON.stringify(result).includes(accounts.tokens.at(-1)!));
  const me = await app.inject({ url: '/api/v1/auth/me', cookies: session });
  assert.deepEqual(me.json(), { kind: 'admin', id, email });
  const write = { method: 'PATCH', url: '/api/v1/settings', payload: { settings: {} }, cookies: session };
  assert.equal((await app.inject(write)).statusCode, 403);
  assert.equal((await app.inject({ ...write, headers: { 'x-csrf-token': session.web_csrf } })).statusCode, 200);
});
test('a silent document navigation signs in or stops cleanly for 60 seconds, even on a late response', async () => {
  const page = await app.inject({ url: '/login?redirect=%2Faudit' });
  assert.equal(page.headers.location, '/auth/sso/start?mode=silent&next=%2Faudit');
  const { query, cookies, response } = await begin('?mode=silent&next=%2Faudit');
  assert.equal(query.get('prompt'), 'none');
  assert.equal(cookies.sso_probe, '1');
  assert.match(String(response.headers['set-cookie']), /sso_probe=1.*Max-Age=60/);
  const url = '/api/v1/auth/sso/callback?error=login_required&state=' + query.get('state');
  const stopped = await app.inject({ url, cookies });
  assert.equal(stopped.headers.location, '/login?next=%2Faudit');
  assert.match(String(stopped.headers['set-cookie']), /sso_probe=1.*Max-Age=60/);
  assert.equal((await app.inject({ url: '/login?next=%2Faudit', cookies: cookiesOf(stopped) })).statusCode, 200);
  assert.match(String((await app.inject({ url })).headers.location), /sso_error=sso_denied/);
  const active = await begin('?mode=silent&next=%2Faudit');
  const success = await app.inject({ url: accounts.approve(active.query, { menara_id: id }), cookies: active.cookies });
  assert.equal(success.headers.location, '/audit');
  assert.equal(cookiesOf(success).sso_probe, '');
  assert.equal((await app.inject({ url: '/login', cookies: cookiesOf(success) })).headers.location, '/dashboard');
});

test('prefetch, errors, local login and logout do not start a probe', async () => {
  for (const param of ['logged_out=1', 'local=1', 'sso_error=no_access', 'error=denied']) {
    assert.equal((await app.inject({ url: '/login?' + param })).statusCode, 200);
  }
  for (const headers of [{ 'sec-purpose': 'prefetch' }, { 'sec-fetch-dest': 'empty' }, { rsc: '1' }]) {
    assert.equal((await app.inject({ url: '/login', headers })).statusCode, 200);
    assert.equal((await app.inject({ url: '/auth/sso/start', headers })).statusCode, 204);
  }
});

test('an employee cannot use an admin email or sub, or omit menara_id', async () => {
  const employee = randomUUID();
  await prisma.menaraPegawai.create({ data: { id: employee, nip: employee, namaLengkap: 'Test', status: 'AKTIF' } });
  for (const menara_id of [undefined, '', ' ', 123, employee]) {
    const { query, cookies } = await begin('?mode=silent&next=/audit');
    const url = accounts.approve(query, { menara_id, email, sub: id });
    const result = await app.inject({ url, cookies });
    assert.equal(result.headers.location, '/login?sso_error=no_access&next=%2Faudit');
    assert.equal(cookiesOf(result).web_access, undefined);
    assert.equal((await app.inject({ url: String(result.headers.location) })).statusCode, 200);
  }
  assert.equal(await prisma.adminUser.count({ where: { menaraPegawaiId: employee } }), 0);
  await prisma.menaraPegawai.delete({ where: { id: employee } });
});

test('two tabs keep separate proof cookies and a 25-minute login still completes', async () => {
  const first = await begin('?mode=tab&rid=original1&next=/schedule');
  const second = await begin('?mode=silent&next=/audit');
  assert.notEqual(first.query.get('state'), second.query.get('state'));
  const cookies = { ...first.cookies, ...second.cookies };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.now() + 25 * 60_000);
  const finish = (query: URLSearchParams) => app.inject({ url: accounts.approve(query, { menara_id: id }), cookies });
  const done = await finish(first.query);
  assert.equal(done.headers.location, '/auth/sso/complete?rid=original1&next=%2Fschedule');
  assert.ok(cookiesOf(done).web_access);
  assert.equal((await finish(second.query)).headers.location, '/audit');
});

test('only four abandoned transactions survive and a displaced flow gets exactly one fresh attempt', async () => {
  const first = await begin('?mode=tab&rid=original1&next=/audit');
  const cookies = first.cookies;
  const oldest = Object.keys(cookies)[0]!;
  for (let i = 0; i < 4; i++) {
    const result = await app.inject({ url: '/auth/sso/start', cookies });
    for (const [key, value] of Object.entries(cookiesOf(result))) {
      if (value) cookies[key] = value;
      else delete cookies[key];
    }
  }
  assert.equal(Object.keys(cookies).length, 4);
  assert.ok(!cookies[oldest]);
  const retry = await app.inject({ url: accounts.approve(first.query, { menara_id: id }), cookies });
  const authorize = new URL(String(retry.headers.location));
  assert.equal(authorize.pathname, '/api/auth/oauth2/authorize');
  assert.notEqual(authorize.searchParams.get('state'), first.query.get('state'));
  assert.equal(cookiesOf(retry).web_access, undefined);
  const failed = await app.inject({ url: accounts.approve(authorize.searchParams, { menara_id: id }) });
  assert.equal(failed.headers.location, '/auth/sso/complete?rid=original1&next=%2Faudit&error=sso_denied');
  assert.equal(cookiesOf(failed).web_access, undefined);
});

test('a wrong state, including one with the right cookie suffix, never exchanges a code', async () => {
  const { query, cookies } = await begin();
  const count = accounts.tokens.length;
  const url = accounts.approve(query, { menara_id: id }).replace('state=', 'state=wrong');
  const result = await app.inject({ url, cookies });
  assert.equal(result.headers.location, '/login?sso_error=sso_denied');
  assert.equal(accounts.tokens.length, count);
  assert.equal(cookiesOf(result).web_access, undefined);
});

test('a code for another verifier cannot open a session', async () => {
  const first = await begin();
  const second = await begin();
  const url = accounts.approve(first.query, { menara_id: id })
    .replace(first.query.get('state')!, second.query.get('state')!);
  const result = await app.inject({ url, cookies: second.cookies });
  assert.equal(cookiesOf(result).web_access, undefined);
  assert.equal(new URL(String(result.headers.location)).pathname, '/api/auth/oauth2/authorize');
});

test('the RP rejects malformed claims and signatures even after retry', async () => {
  for (const bad of [
    { iss: 'https://elsewhere.test' }, { aud: 'another' }, { nonce: 'wrong' }, { exp: 1 },
    { exp: undefined }, { azp: 'another' }, { aud: ['new-reminder', 'another'] }, { badSignature: true },
  ]) {
    let { query, cookies } = await begin('?next=/audit');
    for (let i = 0; i < 2; i++) {
      const result = await app.inject({ url: accounts.approve(query, { menara_id: id, ...bad }), cookies });
      cookies = cookiesOf(result);
      assert.equal(cookies.web_access, undefined);
      if (!String(result.headers.location).startsWith('http')) {
        assert.equal(result.headers.location, '/login?sso_error=sso_denied&next=%2Faudit');
        break;
      }
      assert.equal(i, 0);
      query = new URL(String(result.headers.location)).searchParams;
    }
  }
});

test('redirects stay internal even after path normalization', async () => {
  for (const next of ['//other.test', '/\\other.test', '/.//other.test', '/login', '/a/../auth/sso/start', 'https://other.test']) {
    const { query, cookies } = await begin('?next=' + encodeURIComponent(next));
    const result = await app.inject({ url: accounts.approve(query, { menara_id: id }), cookies });
    assert.equal(result.headers.location, '/dashboard');
  }
});


async function signIn() {
  const { query, cookies } = await begin();
  const result = await app.inject({ url: accounts.approve(query, { menara_id: id }), cookies });
  assert.equal(result.headers.location, '/dashboard');
  return cookiesOf(result);
}

const logout = (cookies: Record<string, string>, site = 'same-origin') =>
  app.inject({ url: '/auth/sso/logout', cookies, headers: { 'sec-fetch-site': site } });
const refresh = (cookies: Record<string, string>) =>
  app.inject({ url: '/api/v1/auth/refresh', method: 'POST', cookies });
const me = (cookies: Record<string, string>) => app.inject({ url: '/api/v1/auth/me', cookies });

test('logout after rotation clears cookies, revokes this family only and returns through Accounts', async () => {
  const other = await signIn();
  const session = await signIn();
  const token = accounts.tokens.at(-1);
  assert.ok(token);
  const hint = '__Secure-sso_hint';
  assert.ok(session[hint] && !session[hint].includes(token));
  assert.equal((await logout(session, 'cross-site')).headers['set-cookie'], undefined);
  assert.equal((await me(session)).statusCode, 200);
  const rotated = await refresh(session);
  assert.equal(rotated.statusCode, 200);
  const latest = { ...session, ...cookiesOf(rotated) };
  const result = await logout(latest);
  assert.equal(result.statusCode, 302);
  const url = new URL(String(result.headers.location));
  assert.equal(url.origin + url.pathname, accounts.config.ACCOUNTS_URL + '/api/auth/oauth2/end-session');
  assert.equal(url.searchParams.get('id_token_hint'), token);
  assert.equal(url.searchParams.get('post_logout_redirect_uri'), accounts.config.WEB_PUBLIC_URL + '/login?logged_out=1');
  for (const name of [hint, 'web_access', 'web_refresh', 'web_csrf']) assert.equal(cookiesOf(result)[name], '');
  assert.equal((await me(latest)).statusCode, 401);
  assert.equal((await refresh(latest)).statusCode, 401);
  assert.equal((await me(other)).statusCode, 200);
});

test('logout still ends the Accounts session after the local family was revoked', async () => {
  const session = await signIn();
  await prisma.adminUser.update({ where: { id }, data: { isActive: false } });
  try {
    assert.equal((await me(session)).statusCode, 401);
    assert.match(String((await logout(session)).headers.location), /\/oauth2\/end-session\?/);
  } finally {
    await prisma.adminUser.update({ where: { id }, data: { isActive: true } });
  }
});

test('absent, altered or unrelated logout hints only end the local session', async () => {
  const another = await signIn();
  for (const value of ['', 'invalid', another['__Secure-sso_hint']!]) {
    const cookies = { ...await signIn(), '__Secure-sso_hint': value };
    const result = await logout(cookies);
    assert.equal(result.headers.location, '/login?logged_out=1');
    assert.equal((await refresh(cookies)).statusCode, 401);
  }
});

test('an access check that finds an inactive admin permanently revokes that family', async () => {
  const session = await signIn();
  await prisma.adminUser.update({ where: { id }, data: { isActive: false } });
  try {
    assert.equal((await me(session)).statusCode, 401);
  } finally {
    await prisma.adminUser.update({ where: { id }, data: { isActive: true } });
  }
  assert.equal((await me(session)).statusCode, 401);
  assert.equal((await refresh(session)).statusCode, 401);
});

test('the first enabled web boot retires old sessions once, preserving API keys and subsequent logins', async () => {
  Object.assign(env, original);
  const credentials = await createCredentials(app);
  const old = credentials.admin.cookies;
  const legacy = { web_access: signAccess(credentials.admin.id, 'legacy@example.test') };
  try {
    assert.equal((await me(old)).statusCode, 200);
    assert.equal((await me(legacy)).statusCode, 200);
    Object.assign(env, accounts.config);
    const enabled = await buildWebApp();
    assert.equal((await enabled.inject({ url: '/api/v1/auth/me', cookies: old })).statusCode, 401);
    assert.equal((await refresh(old)).statusCode, 401);
    const next = await signIn();
    const restarted = await buildWebApp();
    for (const headers of [credentials.key.read, { authorization: 'Bearer ' + credentials.key.read['x-api-key'] }]) {
      const res = await restarted.inject({ url: '/api/v1/auth/me', cookies: next, headers });
      assert.equal(res.json().kind, 'apiKey');
    }
    assert.equal((await me(next)).statusCode, 200);
    assert.equal((await refresh(next)).statusCode, 200);
    Object.assign(env, original);
    assert.equal((await me(old)).statusCode, 401);
    assert.equal((await me(legacy)).statusCode, 401);
  } finally {
    await credentials.remove();
    await prisma.adminAuditLog.deleteMany({ where: { id: 'accounts-sso-cutover' } });
  }
});

test.each(['openid-configuration', 'token', 'jwks'])('a stalled %s stops within five seconds', async (path) => {
  const start = await begin('?next=/audit');
  accounts.faults.hang = path;
  try {
    const before = performance.now();
    const result = await app.inject(path === 'openid-configuration'
      ? { url: '/auth/sso/start?next=/audit' }
      : { url: accounts.approve(start.query, { menara_id: id }), cookies: start.cookies });
    assert.ok(performance.now() - before < 5000);
    assert.equal(result.headers.location, '/login?sso_error=sso_unavailable&next=%2Faudit');
    assert.equal(cookiesOf(result).web_access, undefined);
  } finally {
    accounts.faults.hang = '';
  }
});

test('tab errors preserve the caller and destination', async () => {
  const start = '?mode=tab&rid=original1&next=/audit';
  const expected = '/auth/sso/complete?rid=original1&next=%2Faudit&error=';
  const first = await begin(start);
  const denied = await app.inject({
    url: '/api/v1/auth/sso/callback?error=access_denied&state=' + first.query.get('state'), cookies: first.cookies,
  });
  assert.equal(denied.headers.location, expected + 'sso_denied');
  const other = await begin(start);
  const refused = await app.inject({ url: accounts.approve(other.query, {}), cookies: other.cookies });
  assert.equal(refused.headers.location, expected + 'no_access');
  accounts.faults.unavailable = 'openid-configuration';
  try {
    const unavailable = await app.inject({ url: '/auth/sso/start' + start });
    assert.equal(unavailable.headers.location, expected + 'sso_unavailable');
  } finally {
    accounts.faults.unavailable = '';
  }
});

test('login recognizes a valid refresh after access expiry without restarting the 12-hour clock', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const start = Date.now();
  vi.setSystemTime(start);
  const cookies = await signIn();
  vi.setSystemTime(start + 719 * 60_000);
  assert.equal((await app.inject({ url: '/login?next=/audit', cookies })).headers.location, '/audit');
  const rotation = await refresh(cookies);
  assert.equal(rotation.statusCode, 200);
  const latest = { ...cookies, ...cookiesOf(rotation) };
  assert.equal((await me(latest)).statusCode, 200);
  vi.setSystemTime(start + 720 * 60_000);
  assert.equal((await me(latest)).statusCode, 401);
  assert.equal((await refresh(latest)).statusCode, 401);
  assert.equal((await logout(latest)).headers.location, '/login?logged_out=1');
});

test('disabled SSO keeps a current session and only logs out locally', async () => {
  const cookies = await signIn();
  Object.assign(env, { ACCOUNTS_SSO_ENABLED: false });
  assert.equal((await me(cookies)).statusCode, 200);
  const result = await logout(cookies);
  assert.equal(result.headers.location, '/login?logged_out=1');
  assert.equal(cookiesOf(result)['__Secure-sso_hint'], '');
  assert.equal((await refresh(cookies)).statusCode, 401);
});

test('SSO status endpoint exposes only the boolean flag with no-store', async () => {
  const enabled = await app.inject({ url: '/api/v1/auth/sso/status' });
  assert.equal(enabled.statusCode, 200);
  assert.deepEqual(enabled.json(), { enabled: true });
  assert.equal(enabled.headers['cache-control'], 'no-store');
  Object.assign(env, { ACCOUNTS_SSO_ENABLED: false });
  const disabled = await app.inject({ url: '/api/v1/auth/sso/status' });
  assert.equal(disabled.statusCode, 200);
  assert.deepEqual(disabled.json(), { enabled: false });
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/sso/status' })).statusCode, 404);
});

test('emergency local password login while SSO is enabled records emergency_local_login once', async () => {
  const localId = randomUUID();
  const localEmail = `emergency-${localId}@example.test`;
  const password = randomUUID();
  await prisma.adminUser.create({
    data: { id: localId, email: localEmail, passwordHash: await bunPasswordHasher.hash(password) },
  });
  try {
    const emergency = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: localEmail, password },
    });
    assert.equal(emergency.statusCode, 200);
    const emergencyLogs = await prisma.adminAuditLog.findMany({ where: { actorAdminId: localId } });
    assert.deepEqual(emergencyLogs.map((l) => l.action), ['emergency_local_login']);

    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: localId } });
    Object.assign(env, { ACCOUNTS_SSO_ENABLED: false });
    const regular = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { email: localEmail, password },
    });
    assert.equal(regular.statusCode, 200);
    const regularLogs = await prisma.adminAuditLog.findMany({ where: { actorAdminId: localId } });
    assert.deepEqual(regularLogs.map((l) => l.action), ['login']);
  } finally {
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: localId } });
    await prisma.adminUser.delete({ where: { id: localId } });
  }
});

test('production server serves the SPA shell for /auth/sso/complete with framing protection', async () => {
  const res = await app.inject({ url: '/auth/sso/complete?rid=original1&next=%2Faudit' });
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /text\/html/i);
  assert.equal(res.headers['content-security-policy'], "frame-ancestors 'none'");
});
