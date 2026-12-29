import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.MENARA_BASE_URL = 'http://menara.test';
  process.env.MENARA_API_KEY = 'test-key';
});

import { disconnectPrisma, getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { closeReminderQueue, getReminderQueue } from '../../src/queues/reminder-queue';
import { updateUserField } from '../../src/repositories/user.repository';
import { runMenaraIncremental, runMenaraSnapshot } from '../../src/services/menara-sync.service';

const stamp = String(Date.now()).slice(-8);
const id = (n: number) => `menara-it-${stamp}-${n}`;
const phone = (n: number) => `62899${stamp}${n}`;
const pegawai = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n), nip: `19900101201503${String(n).padStart(4, '0')}`, namaLengkap: `Pegawai ${n}`, jabatan: 'Statistisi',
  unitKerja: { id: 'u1', code: '6500', kodeBps: '6500', name: 'BPS Provinsi' }, nomorHp: null,
  status: 'AKTIF', deleted: false, updatedAt: new Date().toISOString(), ...over,
});

let snapshot: unknown[] = [];
let changes: Array<{ cursor: string; action: string; pegawai: unknown }> = [];
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const originalFetch = globalThis.fetch;

describe('Menara sync against PostgreSQL', () => {
  beforeAll(async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith('/snapshot')) {
        return json({ success: true, data: snapshot, snapshotCursor: '100', nextAfterId: null, hasMore: false });
      }
      const since = BigInt(url.searchParams.get('since') ?? '0');
      const page = changes.filter((c) => BigInt(c.cursor) > since);
      return json({ success: true, data: page, nextCursor: page.at(-1)?.cursor ?? String(since), hasMore: false });
    }) as typeof fetch;
    const prisma = getPrisma();
    await prisma.$connect();
    await prisma.setting.deleteMany({ where: { key: 'menara_sync_cursor' } });
  });

  afterAll(async () => {
    globalThis.fetch = originalFetch;
    const prisma = getPrisma();
    await prisma.user.deleteMany({ where: { phone: { startsWith: `62899${stamp}` } } });
    await prisma.menaraPegawai.deleteMany({ where: { id: { startsWith: `menara-it-${stamp}` } } });
    await prisma.setting.deleteMany({ where: { key: 'menara_sync_cursor' } });
    await closeReminderQueue();
    await closeRedis();
    await disconnectPrisma();
  });

  test('incremental refuses to run before a snapshot', async () => {
    await assert.rejects(() => runMenaraIncremental(), /snapshot/);
  });

  test('snapshot fills the roster for every pegawai and links only those with a phone', async () => {
    const prisma = getPrisma();
    await prisma.user.create({ data: { phone: phone(2), name: 'Lokal', role: 'admin', isActive: false } });
    snapshot = [pegawai(1), pegawai(2, { nomorHp: `0899${stamp}2` }), pegawai(3, { status: 'PENSIUN' })];

    const dry = await runMenaraSnapshot({ dryRun: true });
    assert.equal(dry.roster, 3);
    assert.equal(await prisma.menaraPegawai.count({ where: { id: { startsWith: `menara-it-${stamp}` } } }), 0);

    const summary = await runMenaraSnapshot({ dryRun: false });
    assert.deepEqual(
      { roster: summary.roster, missingPhone: summary.counts.missingPhone, adopted: summary.counts.adopted, ignored: summary.counts.ignored },
      { roster: 3, missingPhone: 1, adopted: 1, ignored: 1 },
    );
    assert.equal(summary.toCursor, '100');
    const roster = await prisma.menaraPegawai.findUniqueOrThrow({ where: { id: id(1) } });
    assert.deepEqual([roster.nomorHp, roster.unitKerja], [null, 'BPS Provinsi']);
    const adopted = await prisma.user.findUniqueOrThrow({ where: { phone: phone(2) } });
    assert.deepEqual([adopted.menaraPegawaiId, adopted.name, adopted.role, adopted.isActive], [id(2), 'Pegawai 2', 'admin', false]);
  });

  test('incremental links a user once Menara gets a phone, and snapshot deactivates missing pegawai', async () => {
    const prisma = getPrisma();
    changes = [{ cursor: '101', action: 'UPSERT', pegawai: pegawai(1, { nomorHp: `0899${stamp}1` }) }];
    const summary = await runMenaraIncremental();
    assert.equal(summary.counts.created, 1);
    assert.equal(summary.toCursor, '101');
    const created = await prisma.user.findUniqueOrThrow({ where: { phone: phone(1) } });
    assert.deepEqual([created.menaraPegawaiId, created.isActive], [id(1), true]);
    const jobs = await getReminderQueue().getJobs(['waiting', 'delayed', 'prioritized', 'active']);
    assert.equal(
      jobs.filter((job) => job.data.kind === 'activation_invite' && job.data.phone === phone(1)).length,
      0,
    );
    assert.equal((await prisma.setting.findUniqueOrThrow({ where: { key: 'menara_sync_cursor' } })).value, '101');

    snapshot = [pegawai(2, { nomorHp: `0899${stamp}2` }), pegawai(3, { status: 'PENSIUN' })];
    await runMenaraSnapshot({ dryRun: false });
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { phone: phone(1) } })).isActive, false);
    assert.equal((await prisma.menaraPegawai.findUniqueOrThrow({ where: { id: id(1) } })).deleted, true);
  });

  test('a user an admin turned off stays off; one the sync turned off comes back', async () => {
    const prisma = getPrisma();
    const active = async () => (await prisma.user.findUniqueOrThrow({ where: { phone: phone(5) } })).isActive;
    const sync = async (cursor: number, status: string) => {
      await prisma.setting.update({ where: { key: 'menara_sync_cursor' }, data: { value: String(cursor - 1) } });
      changes = [{ cursor: String(cursor), action: 'UPSERT', pegawai: pegawai(5, { status, nomorHp: `0899${stamp}5` }) }];
      await runMenaraIncremental();
      return active();
    };
    assert.equal(await sync(301, 'AKTIF'), true);
    assert.equal(await sync(302, 'CUTI'), false);
    await updateUserField(prisma, phone(5), 'isActive', false); // saved again without a change
    assert.equal(await sync(303, 'AKTIF'), true);

    await updateUserField(prisma, phone(5), 'isActive', false);
    assert.equal(await sync(304, 'CUTI'), false);
    assert.equal(await sync(305, 'AKTIF'), false);

    await updateUserField(prisma, phone(5), 'isActive', true);
    assert.equal(await sync(306, 'PENSIUN'), false);
    await updateUserField(prisma, phone(5), 'isActive', true); // an admin overrides, then turns it off
    await updateUserField(prisma, phone(5), 'isActive', false);
    assert.equal(await sync(307, 'AKTIF'), false);
  });

  test('an empty snapshot changes nothing', async () => {
    const prisma = getPrisma();
    const before = await prisma.menaraPegawai.findMany({ where: { id: { startsWith: `menara-it-${stamp}` } }, orderBy: { id: 'asc' } });
    assert.ok(before.some((row) => !row.deleted));
    snapshot = [];
    await assert.rejects(() => runMenaraSnapshot({ dryRun: false }), { code: 'EMPTY_SNAPSHOT' });
    assert.deepEqual(
      await prisma.menaraPegawai.findMany({ where: { id: { startsWith: `menara-it-${stamp}` } }, orderBy: { id: 'asc' } }),
      before,
    );
  });

  test('a run that another run overtook drops its stale page', async () => {
    const prisma = getPrisma();
    const setCursor = (value: string) => prisma.setting.update({ where: { key: 'menara_sync_cursor' }, data: { value } });
    await setCursor('200');
    changes = [{ cursor: '201', action: 'UPSERT', pegawai: pegawai(4, { namaLengkap: 'Usang' }) }];
    const answer = globalThis.fetch;
    let overtaken = false;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const response = await answer(input);
      if (!overtaken) {
        overtaken = true;
        await setCursor('201');
        changes = [];
      }
      return response;
    }) as typeof fetch;
    try {
      const summary = await runMenaraIncremental();
      assert.deepEqual([summary.roster, summary.toCursor], [0, '201']);
      assert.equal(await prisma.menaraPegawai.count({ where: { id: id(4) } }), 0);

      await setCursor('150');
      overtaken = false;
      snapshot = [pegawai(4, { namaLengkap: 'Usang' })];
      await assert.rejects(() => runMenaraSnapshot({ dryRun: false }), { code: 'SNAPSHOT_SUPERSEDED' });
      assert.equal(await prisma.menaraPegawai.count({ where: { id: id(4) } }), 0);
    } finally {
      globalThis.fetch = answer;
    }
  });

  test('runs that start together apply each change once', async () => {
    const prisma = getPrisma();
    await prisma.setting.update({ where: { key: 'menara_sync_cursor' }, data: { value: '400' } });
    changes = Array.from({ length: 20 }, (_, i) => ({ cursor: String(401 + i), action: 'UPSERT', pegawai: pegawai(100 + i) }));
    const runs = await Promise.all([1, 2, 3, 4].map(() => runMenaraIncremental()));
    assert.equal(runs.reduce((total, run) => total + run.roster, 0), 20);
    assert.deepEqual(runs.map((run) => run.toCursor), ['420', '420', '420', '420']);
  });
});
