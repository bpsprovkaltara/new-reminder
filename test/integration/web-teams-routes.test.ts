import { describe, test, beforeAll, afterAll, afterEach } from 'vitest';
import assert from 'node:assert/strict';
import { uniquePhone } from './support/real-deps';

import type { FastifyInstance } from 'fastify';
import { buildWebApp } from '../../src/web/server';
import { getPrisma, disconnectPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { hashApiKey } from '../../src/repositories/api-key.repository';
import * as userRepo from '../../src/repositories/user.repository';
import { signAccess, COOKIE_ACCESS, COOKIE_CSRF } from '../../src/web/auth';

const RUN = Date.now();
const KEY_WRITE = `nrk_team_routes_w_${RUN}_000000000000000`;
const KEY_READ = `nrk_team_routes_r_${RUN}_000000000000000`;
const ADMIN_ID = 'web-teams-routes-admin';
const CSRF = 'csrf-teams-routes';

const teamIds: string[] = [];
const phones: string[] = [];
let keyWriteId: string;
let keyReadId: string;

describe('/api/v1/teams routes (integration)', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildWebApp();
    await app.ready();
    const prisma = getPrisma();
    const w = await prisma.apiKey.create({
      data: { name: 'team-routes-write', keyPrefix: KEY_WRITE.slice(0, 12), keyHash: hashApiKey(KEY_WRITE), scopes: ['read', 'write'] },
    });
    const r = await prisma.apiKey.create({
      data: { name: 'team-routes-read', keyPrefix: KEY_READ.slice(0, 12), keyHash: hashApiKey(KEY_READ), scopes: ['read'] },
    });
    keyWriteId = w.id;
    keyReadId = r.id;
  });

  afterEach(async () => {
    const prisma = getPrisma();
    for (const id of teamIds.splice(0)) {
      await prisma.adminAuditLog.deleteMany({ where: { targetId: id } });
      await prisma.reminderDefinition.updateMany({ where: { teamId: id }, data: { teamId: null } });
      await prisma.teamMember.deleteMany({ where: { teamId: id } });
      await prisma.team.deleteMany({ where: { id } });
    }
    for (const phone of phones.splice(0)) {
      await prisma.teamMember.deleteMany({ where: { phone } });
      await prisma.user.deleteMany({ where: { phone } });
    }
    await prisma.adminAuditLog.deleteMany({ where: { actorAdminId: ADMIN_ID } });
    await prisma.adminAuditLog.deleteMany({ where: { actorApiKeyId: keyWriteId } });
  });

  afterAll(async () => {
    await getPrisma().apiKey.deleteMany({ where: { id: { in: [keyWriteId, keyReadId] } } });
    await app.close();
    await closeRedis();
    await disconnectPrisma();
  });

  function teamId(suffix: string): string {
    const id = `wtr${String(RUN).slice(-8)}${suffix}`.slice(0, 64);
    teamIds.push(id);
    return id;
  }

  async function seedUser(): Promise<string> {
    const phone = uniquePhone();
    phones.push(phone);
    await userRepo.upsertUserRow(getPrisma(), phone, 'Team Route User', 'user');
    return phone;
  }

  function adminCookies() {
    return {
      [COOKIE_ACCESS]: signAccess(ADMIN_ID, 'teams-routes@test'),
      [COOKIE_CSRF]: CSRF,
    };
  }

  function adminWrite(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) {
    return app.inject({
      method,
      url,
      cookies: adminCookies(),
      headers: { 'x-csrf-token': CSRF },
      payload,
    });
  }

  async function createTeam(id: string, name = 'Tim Uji') {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/teams',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { id, name },
    });
    assert.equal(res.statusCode, 200, res.body);
    return id;
  }

  test('GET /teams -> 401 without credentials', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/teams' });
    assert.equal(res.statusCode, 401);
    assert.equal(res.json().error, 'unauthorized');
  });

  test('GET /teams -> 200 lists created team', async () => {
    const id = await createTeam(teamId('list'), 'Tim List');
    const res = await app.inject({ method: 'GET', url: '/api/v1/teams', headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const teams = res.json().teams as Array<{ id: string; name: string; memberCount: number }>;
    const row = teams.find((t) => t.id === id);
    assert.equal(row?.name, 'Tim List');
    assert.equal(row?.memberCount, 0);
  });

  test('GET /teams/:id -> 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/teams/no-such-team',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('GET /teams/:id returns team and members', async () => {
    const id = await createTeam(teamId('get'), 'Tim Get');
    const phone = await seedUser();
    const add = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [phone] });
    assert.equal(add.statusCode, 200, add.body);
    const res = await app.inject({ method: 'GET', url: `/api/v1/teams/${id}`, headers: { 'x-api-key': KEY_READ } });
    assert.equal(res.statusCode, 200);
    const body = res.json() as { team: { id: string; name: string }; members: Array<{ phone: string; name: string }> };
    assert.equal(body.team.id, id);
    assert.equal(body.team.name, 'Tim Get');
    assert.equal(body.members.length, 1);
    assert.equal(body.members[0]?.phone, phone);
    assert.equal(body.members[0]?.name, 'Team Route User');
  });

  test('GET /teams/:id/members lists members (empty when team missing)', async () => {
    const empty = await app.inject({
      method: 'GET',
      url: '/api/v1/teams/missing/members',
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.json().members, []);

    const id = await createTeam(teamId('mems'));
    const phone = await seedUser();
    await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [phone] });
    const res = await app.inject({
      method: 'GET',
      url: `/api/v1/teams/${id}/members`,
      headers: { 'x-api-key': KEY_READ },
    });
    assert.equal(res.statusCode, 200);
    assert.equal((res.json().members as unknown[]).length, 1);
  });

  test('POST /teams -> 400 missing_fields', async () => {
    const missingName = await adminWrite('POST', '/api/v1/teams', { id: teamId('missn') });
    assert.equal(missingName.statusCode, 400);
    assert.equal(missingName.json().error, 'missing_fields');

    const missingId = await adminWrite('POST', '/api/v1/teams', { name: 'Tanpa id' });
    assert.equal(missingId.statusCode, 400);
    assert.equal(missingId.json().error, 'missing_fields');

    const blank = await adminWrite('POST', '/api/v1/teams', { id: '  ', name: '  ' });
    assert.equal(blank.statusCode, 400);
    assert.equal(blank.json().error, 'missing_fields');
  });

  test('POST /teams -> 400 invalid_id', async () => {
    const upper = await adminWrite('POST', '/api/v1/teams', { id: 'Invalid', name: 'X' });
    assert.equal(upper.statusCode, 400);
    assert.equal(upper.json().error, 'invalid_id');

    const punct = await adminWrite('POST', '/api/v1/teams', { id: 'bad id', name: 'X' });
    assert.equal(punct.statusCode, 400);
    assert.equal(punct.json().error, 'invalid_id');

    const tooLong = await adminWrite('POST', '/api/v1/teams', { id: `a${'b'.repeat(64)}`, name: 'X' });
    assert.equal(tooLong.statusCode, 400);
    assert.equal(tooLong.json().error, 'invalid_id');
  });

  test('POST /teams success writes team_upsert audit (api key)', async () => {
    const id = teamId('upsert');
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/teams',
      headers: { 'x-api-key': KEY_WRITE },
      payload: { id, name: 'Tim API' },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().ok, true);
    assert.equal(res.json().team.id, id);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_upsert' } });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
    assert.equal(audit?.actorAdminId, null);
    assert.deepEqual(audit?.metadata, { name: 'Tim API' });
  });

  test('POST /teams upserts name and writes admin actor audit', async () => {
    const id = await createTeam(teamId('rename'), 'Lama');
    const res = await adminWrite('POST', '/api/v1/teams', { id, name: 'Baru' });
    assert.equal(res.statusCode, 200, res.body);
    const row = await getPrisma().team.findUnique({ where: { id } });
    assert.equal(row?.name, 'Baru');
    const audit = await getPrisma().adminAuditLog.findFirst({
      where: { targetId: id, action: 'team_upsert', actorAdminId: ADMIN_ID },
    });
    assert.ok(audit);
  });

  test('PATCH /teams/:id -> 400 name_required', async () => {
    const id = await createTeam(teamId('nreq'));
    const empty = await adminWrite('PATCH', `/api/v1/teams/${id}`, {});
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error, 'name_required');
    const blank = await adminWrite('PATCH', `/api/v1/teams/${id}`, { name: '   ' });
    assert.equal(blank.statusCode, 400);
    assert.equal(blank.json().error, 'name_required');
  });

  test('PATCH /teams/:id -> 404', async () => {
    const res = await adminWrite('PATCH', '/api/v1/teams/no-such-team', { name: 'X' });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('PATCH /teams/:id success writes team_patch audit', async () => {
    const id = await createTeam(teamId('patch'), 'Sebelum');
    const res = await adminWrite('PATCH', `/api/v1/teams/${id}`, { name: 'Sesudah' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().team.name, 'Sesudah');
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_patch' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    assert.deepEqual(audit?.metadata, { name: 'Sesudah' });
  });

  test('DELETE /teams/:id -> 404', async () => {
    const res = await adminWrite('DELETE', '/api/v1/teams/no-such-team');
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /teams/:id success writes team_delete audit', async () => {
    const id = await createTeam(teamId('del'));
    const res = await app.inject({
      method: 'DELETE',
      url: `/api/v1/teams/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json().ok, true);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_delete' } });
    assert.equal(audit?.actorApiKeyId, keyWriteId);
    teamIds.splice(teamIds.indexOf(id), 1);
    assert.equal(await getPrisma().team.count({ where: { id } }), 0);
  });

  test('POST /teams/:id/members -> 400 phones_required', async () => {
    const id = await createTeam(teamId('phreq'));
    const missing = await adminWrite('POST', `/api/v1/teams/${id}/members`, {});
    assert.equal(missing.statusCode, 400);
    assert.equal(missing.json().error, 'phones_required');
    const empty = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [] });
    assert.equal(empty.statusCode, 400);
    assert.equal(empty.json().error, 'phones_required');
    const notArray = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: '62811' });
    assert.equal(notArray.statusCode, 400);
    assert.equal(notArray.json().error, 'phones_required');
  });

  test('POST /teams/:id/members -> 404 when team missing', async () => {
    const phone = await seedUser();
    const res = await adminWrite('POST', '/api/v1/teams/missing/members', { phones: [phone] });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('POST /teams/:id/members -> 400 unknown_user', async () => {
    const id = await createTeam(teamId('unk'));
    const res = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: ['6289900112233'] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
    assert.equal(res.json().phone, '6289900112233');
  });

  test('POST /teams/:id/members success writes team_members_add and skips duplicates', async () => {
    const id = await createTeam(teamId('addm'));
    const phone = await seedUser();
    const first = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [phone] });
    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().added, 1);
    const second = await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [phone] });
    assert.equal(second.statusCode, 200, second.body);
    assert.equal(second.json().added, 0);
    assert.equal(second.json().skipped, 1);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_members_add' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
  });

  test('PUT /teams/:id/members -> 400 phones_required when not an array', async () => {
    const id = await createTeam(teamId('putreq'));
    const res = await adminWrite('PUT', `/api/v1/teams/${id}/members`, { phones: '62811' });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'phones_required');
  });

  test('PUT /teams/:id/members -> 404 when team missing', async () => {
    const phone = await seedUser();
    const res = await adminWrite('PUT', '/api/v1/teams/missing/members', { phones: [phone] });
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('PUT /teams/:id/members -> 400 unknown_user', async () => {
    const id = await createTeam(teamId('putunk'));
    const res = await adminWrite('PUT', `/api/v1/teams/${id}/members`, { phones: ['6289900112299'] });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, 'unknown_user');
    assert.equal(res.json().phone, '6289900112299');
  });

  test('PUT /teams/:id/members replaces members and accepts empty list', async () => {
    const id = await createTeam(teamId('putok'));
    const a = await seedUser();
    const b = await seedUser();
    await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [a] });
    const replace = await adminWrite('PUT', `/api/v1/teams/${id}/members`, { phones: [b] });
    assert.equal(replace.statusCode, 200, replace.body);
    assert.equal(replace.json().count, 1);
    const members = await getPrisma().teamMember.findMany({ where: { teamId: id } });
    assert.deepEqual(members.map((m) => m.phone), [b]);
    const cleared = await adminWrite('PUT', `/api/v1/teams/${id}/members`, { phones: [] });
    assert.equal(cleared.statusCode, 200, cleared.body);
    assert.equal(cleared.json().count, 0);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_members_replace' } });
    assert.ok(audit);
  });

  test('DELETE /teams/:id/members/:phone -> 404', async () => {
    const id = await createTeam(teamId('rm404'));
    const phone = await seedUser();
    const res = await adminWrite('DELETE', `/api/v1/teams/${id}/members/${phone}`);
    assert.equal(res.statusCode, 404);
    assert.equal(res.json().error, 'not_found');
  });

  test('DELETE /teams/:id/members/:phone success writes team_members_remove', async () => {
    const id = await createTeam(teamId('rmok'));
    const phone = await seedUser();
    await adminWrite('POST', `/api/v1/teams/${id}/members`, { phones: [phone] });
    const res = await adminWrite('DELETE', `/api/v1/teams/${id}/members/${encodeURIComponent(phone)}`);
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(await getPrisma().teamMember.count({ where: { teamId: id, phone } }), 0);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_members_remove' } });
    assert.equal((audit?.metadata as { phone: string }).phone, phone);
  });

  test('API-key write covers actorApiKeyId on patch/members/delete-member', async () => {
    const id = await createTeam(teamId('apikey'));
    const phone = await seedUser();
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/teams/${id}`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { name: 'API Patch' },
    });
    assert.equal(patch.statusCode, 200, patch.body);
    const add = await app.inject({
      method: 'POST',
      url: `/api/v1/teams/${id}/members`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phones: [phone] },
    });
    assert.equal(add.statusCode, 200, add.body);
    const replace = await app.inject({
      method: 'PUT',
      url: `/api/v1/teams/${id}/members`,
      headers: { 'x-api-key': KEY_WRITE },
      payload: { phones: [phone] },
    });
    assert.equal(replace.statusCode, 200, replace.body);
    const remove = await app.inject({
      method: 'DELETE',
      url: `/api/v1/teams/${id}/members/${encodeURIComponent(phone)}`,
      headers: { 'x-api-key': KEY_WRITE },
    });
    assert.equal(remove.statusCode, 200, remove.body);
    const audits = await getPrisma().adminAuditLog.findMany({
      where: { targetId: id, actorApiKeyId: keyWriteId, action: { in: ['team_patch', 'team_members_add', 'team_members_replace', 'team_members_remove'] } },
    });
    assert.ok(audits.length >= 4);
  });

  test('DELETE /teams/:id as admin writes actorAdminId', async () => {
    const id = await createTeam(teamId('admindel'));
    const res = await adminWrite('DELETE', `/api/v1/teams/${id}`);
    assert.equal(res.statusCode, 200, res.body);
    const audit = await getPrisma().adminAuditLog.findFirst({ where: { targetId: id, action: 'team_delete' } });
    assert.equal(audit?.actorAdminId, ADMIN_ID);
    teamIds.splice(teamIds.indexOf(id), 1);
  });
});
