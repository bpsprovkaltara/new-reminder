import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, test, vi } from 'vitest';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';
import { env } from '../../src/config/env';
import { loginAdmin, loginAdminByMenaraId } from '../../src/services/admin-session.service';
import { getPrisma } from '../../src/infra/prisma';
import { hashToken } from '../../src/web/auth';
import { startWebApp, type WebApp } from './support/web-app';

const id = randomUUID();
const email = `admin-${id}@example.test`;
const other = `other-${id}`;
const prisma = getPrisma();
let app: WebApp;

beforeAll(async () => {
  app = await startWebApp();
  await prisma.menaraPegawai.createMany({
    data: [id, other].map((id) => ({ id, nip: id, namaLengkap: 'Test', status: 'AKTIF' })),
  });
});

afterEach(async () => {
  await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: { in: [id, other] } } });
  await prisma.adminUser.deleteMany({ where: { email: { in: [email, 'local-' + email] } } });
});

afterAll(async () => {
  await prisma.menaraPegawai.deleteMany({ where: { id: { in: [id, other] } } });
  await app.close();
});

test('bootstrap creates an SSO-only admin or links a local admin and protects the employee', async () => {
  const bootstrap = (email: string, employee: string) =>
    execFileSync('bun', ['run', 'web:bootstrap-admin', '--', email, '--menara-id', employee], {
      env: { ...process.env, WEB_BOOTSTRAP_PASSWORD: '' }, stdio: 'pipe',
    });
  bootstrap(email, id);
  const admin = await prisma.adminUser.findUniqueOrThrow({ where: { email } });
  assert.equal(admin.passwordHash, null);
  assert.equal(admin.menaraPegawaiId, id);
  assert.equal(admin.isActive, true);
  await assert.rejects(prisma.menaraPegawai.delete({ where: { id } }), /foreign key|RESTRICT/i);
  const local = 'local-' + email;
  await prisma.adminUser.create({ data: { email: local, passwordHash: 'preserved', isActive: false } });
  assert.throws(() => bootstrap(local, id));
  bootstrap(local, other);
  const linked = await prisma.adminUser.findUniqueOrThrow({ where: { email: local } });
  assert.equal(linked.menaraPegawaiId, other);
  assert.equal(linked.passwordHash, 'preserved');
  assert.equal(linked.isActive, false);
});

test.each([[email, `--menara-id=${id}`], ['--menara-id', id]])('bootstrap refuses a misplaced flag: %s %s', async (...args) => {
  const before = await prisma.adminUser.count();
  assert.throws(() => execFileSync('bun', ['run', 'web:bootstrap-admin', '--', ...args], { stdio: 'pipe' }), /Usage/);
  assert.equal(await prisma.adminUser.count(), before);
});

test('only registered admins can start an audited Menara session while active or on leave', async () => {
  assert.equal(await loginAdminByMenaraId(id), null);
  assert.equal(await prisma.adminUser.count({ where: { menaraPegawaiId: id } }), 0);
  await prisma.adminUser.create({ data: { id, email, menaraPegawaiId: id } });
  for (const status of ['AKTIF', 'CUTI']) {
    await prisma.menaraPegawai.update({ where: { id }, data: { status } });
    const session = await loginAdminByMenaraId(id);
    assert.ok(session);
    const me = await app.inject({
      method: 'GET', url: '/api/v1/auth/me', cookies: { web_access: session.tokens.access },
    });
    assert.deepEqual(me.json(), { kind: 'admin', id, email });
  }
  assert.equal(await prisma.adminAuditLog.count({ where: { actorAdminId: id, action: 'sso_login' } }), 2);
});

test.each(['PENSIUN', 'PINDAH', 'NON_AKTIF', 'deleted', 'disabled'])(
  '%s blocks existing cookies, refresh and new sessions immediately',
  async (reason) => {
    await prisma.menaraPegawai.update({ where: { id }, data: { status: 'AKTIF', deleted: false } });
    const password = randomUUID();
    const passwordHash = await bunPasswordHasher.hash(password);
    await prisma.adminUser.create({ data: { id, email, menaraPegawaiId: id, passwordHash } });
    assert.ok(await loginAdmin(email, password));
    const session = await loginAdminByMenaraId(id);
    assert.ok(session);
    const { access, refresh, csrf } = session.tokens;
    const cookies = { web_access: access, web_refresh: refresh, web_csrf: csrf };
    const read = () => app.inject({ method: 'GET', url: '/api/v1/settings', cookies });
    assert.equal((await read()).statusCode, 200);
    if (reason === 'disabled') {
      await prisma.adminUser.update({ where: { id }, data: { isActive: false } });
    } else {
      const data = reason === 'deleted' ? { deleted: true } : { status: reason };
      await prisma.menaraPegawai.update({ where: { id }, data });
    }
    assert.equal((await read()).statusCode, 401);
    const write = await app.inject({
      method: 'PATCH', url: '/api/v1/settings', cookies,
      headers: { 'x-csrf-token': csrf }, payload: { settings: {} },
    });
    assert.equal(write.statusCode, 401);
    assert.equal((await app.inject({ method: 'GET', url: '/api/v1/auth/me', cookies })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies })).statusCode, 401);
    assert.ok((await prisma.adminRefreshToken.findFirstOrThrow({ where: { tokenHash: hashToken(refresh) } })).revokedAt);
    assert.equal(await loginAdminByMenaraId(id), null);
    assert.equal(await loginAdmin(email, password), null);
  },
);

test('refresh at 11:59 cannot extend either SSO token beyond 12 hours', async () => {
  await prisma.menaraPegawai.update({ where: { id }, data: { status: 'AKTIF', deleted: false } });
  await prisma.adminUser.create({ data: { id, email, menaraPegawaiId: id } });
  const start = Date.now();
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(start);
    const session = await loginAdminByMenaraId(id);
    assert.ok(session);
    const refresh = (web_refresh: string) =>
      app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies: { web_refresh } });
    vi.setSystemTime(start + 719 * 60_000);
    const rotated = await refresh(session.tokens.refresh);
    assert.equal(rotated.statusCode, 200);
    const cookies = Object.fromEntries([rotated.headers['set-cookie']].flat().map((line) =>
      String(line).split(';')[0]!.split('=')));
    const me = () => app.inject({ method: 'GET', url: '/api/v1/auth/me', cookies });
    assert.equal((await me()).statusCode, 200);
    vi.setSystemTime(start + 720 * 60_000);
    assert.equal((await me()).statusCode, 401);
    assert.equal((await refresh(cookies.web_refresh)).statusCode, 401);
  } finally {
    vi.useRealTimers();
  }
});

test('password login verifies passwordless admins and reserves emergency access for local admins', async () => {
  await prisma.menaraPegawai.update({ where: { id }, data: { status: 'AKTIF', deleted: false } });
  await prisma.adminUser.create({ data: { id, email, menaraPegawaiId: id } });
  const password = randomUUID();
  const local = 'local-' + email;
  const passwordHash = await bunPasswordHasher.hash(password);
  await prisma.adminUser.create({ data: { id: other, email: local, passwordHash } });
  const login = (email: string, input = password) => app.inject({
    method: 'POST', url: '/api/v1/auth/login', payload: { email, password: input },
  });
  // Load only adds time, so the fastest of interleaved samples approaches the real cost of each path.
  const fastest = { [local]: Infinity, [email]: Infinity, ['missing-' + email]: Infinity };
  await login('missing-' + email, 'wrong'); // pays once for creating the dummy hash
  for (let round = 0; round < 3; round++) {
    for (const address of Object.keys(fastest)) {
      const start = performance.now();
      const denied = await login(address, 'wrong');
      fastest[address] = Math.min(fastest[address]!, performance.now() - start);
      assert.equal(denied.statusCode, 401);
      assert.equal(denied.json().error, 'invalid_credentials');
    }
  }
  // Skipping Argon2 is an order of magnitude faster; a third leaves room for noise.
  assert.ok(fastest[email]! > fastest[local]! / 3, JSON.stringify(fastest));
  assert.ok(fastest['missing-' + email]! > fastest[local]! / 3, JSON.stringify(fastest));
  await prisma.adminUser.update({ where: { id }, data: { passwordHash } });
  assert.equal((await login(email)).statusCode, 200);
  const original = env.ACCOUNTS_ALLOW_PASSWORD_LOGIN;
  try {
    Object.assign(env, { ACCOUNTS_ALLOW_PASSWORD_LOGIN: 'emergency_only' });
    assert.equal((await login(email)).statusCode, 401);
    assert.equal((await login(local)).statusCode, 200);
  } finally {
    Object.assign(env, { ACCOUNTS_ALLOW_PASSWORD_LOGIN: original });
  }
});

test('a session from before the 12-hour limit existed keeps rotating', async () => {
  await prisma.adminUser.create({ data: { id, email } });
  const web_refresh = randomUUID();
  await prisma.adminRefreshToken.create({
    data: { adminUserId: id, familyId: id, tokenHash: hashToken(web_refresh), expiresAt: new Date(Date.now() + 60_000) },
  });
  const rotated = await app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies: { web_refresh } });
  assert.equal(rotated.statusCode, 200);
  const next = await prisma.adminRefreshToken.findFirstOrThrow({ where: { familyId: id, revokedAt: null } });
  assert.equal(next.sessionExpiresAt, null);
  assert.ok(next.expiresAt.getTime() > Date.now() + 12 * 3_600_000);
});
