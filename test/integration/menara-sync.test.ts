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

  describe('a phone number that moves to someone else', () => {
    const nomor = (n: number) => `0899${stamp}${n}`;
    const row = (n: number) => getPrisma().user.findUnique({ where: { phone: phone(n) } });
    /** Applies one page of changes, as one incremental run. */
    const sync = async (...pegawaiList: ReturnType<typeof pegawai>[]) => {
      const cursor = BigInt((await getPrisma().setting.findUniqueOrThrow({ where: { key: 'menara_sync_cursor' } })).value);
      changes = pegawaiList.map((p, i) => ({ cursor: String(cursor + BigInt(i + 1)), action: p.deleted ? 'DELETE' : 'UPSERT', pegawai: p }));
      return runMenaraIncremental();
    };
    const personalReminder = (n: number, title: string) => getPrisma().reminderDefinition.create({
      data: { id: `rem-${stamp}-${title}`, scope: 'personal', ownerPhone: phone(n), title, time: '09:00', messageTemplate: 'x' },
    });

    test('the new owner is on and inherits nothing; personal data follows the person', async () => {
      const prisma = getPrisma();
      await sync(pegawai(10, { nomorHp: nomor(10) }));
      await prisma.user.update({ where: { phone: phone(10) }, data: { role: 'admin', contactTrust: 'verified', verifiedAt: new Date() } });
      const reminder = await personalReminder(10, 'moves');
      await prisma.leaveRequest.create({ data: { phone: phone(10), startDate: '2026-01-01', endDate: '2099-01-01', reason: 'cuti', status: 'approved' } });
      await prisma.flowState.create({ data: { phone: phone(10), kind: 'x' } });

      await sync(pegawai(10, { nomorHp: nomor(11) }));
      const released = await row(10);
      assert.deepEqual([released?.isActive, released?.role, released?.menaraPegawaiId], [false, 'user', null]);
      const moved = await row(11);
      assert.deepEqual([moved?.menaraPegawaiId, moved?.isActive, moved?.role, moved?.contactTrust], [id(10), true, 'user', 'cold']);
      assert.equal((await prisma.reminderDefinition.findUniqueOrThrow({ where: { id: reminder.id } })).ownerPhone, phone(11));

      assert.equal((await sync(pegawai(12, { nomorHp: nomor(10) }))).counts.adopted, 1);
      const owner = await row(10);
      assert.deepEqual([owner?.menaraPegawaiId, owner?.isActive, owner?.role, owner?.contactTrust, owner?.verifiedAt], [id(12), true, 'user', 'cold', null]);
      assert.equal(await prisma.leaveRequest.count({ where: { phone: phone(10), status: 'approved' } }), 0);
      assert.equal(await prisma.leaveRequest.count({ where: { phone: phone(11), status: 'approved' } }), 1);
      assert.equal(await prisma.flowState.count({ where: { phone: phone(10) } }), 0);
    });

    test('a number is free once its owner has no number or was deleted, and private reminders close', async () => {
      const prisma = getPrisma();
      await sync(pegawai(20, { nomorHp: nomor(20) }));
      const reminder = await personalReminder(20, 'closes');
      await sync(pegawai(20, { nomorHp: null }));
      assert.equal((await sync(pegawai(21, { nomorHp: nomor(20) }))).counts.phoneConflict, 0);
      assert.deepEqual([(await row(20))?.menaraPegawaiId, (await row(20))?.isActive], [id(21), true]);
      const closed = await prisma.reminderDefinition.findUniqueOrThrow({ where: { id: reminder.id } });
      assert.deepEqual([closed.isActive, closed.deletedAt !== null], [false, true]);

      await sync(pegawai(21, { nomorHp: nomor(20), deleted: true }));
      await sync(pegawai(22, { nomorHp: nomor(20) }));
      assert.equal((await row(20))?.menaraPegawaiId, id(22));
    });

    test('two people who trade numbers each get their own, in one run or in two', async () => {
      await sync(pegawai(30, { nomorHp: nomor(30) }), pegawai(31, { nomorHp: nomor(31) }));
      assert.equal((await sync(pegawai(30, { nomorHp: nomor(31) }), pegawai(31, { nomorHp: nomor(30) }))).counts.phoneConflict, 0);
      assert.deepEqual([(await row(30))?.menaraPegawaiId, (await row(31))?.menaraPegawaiId], [id(31), id(30)]);
      assert.deepEqual([(await row(30))?.isActive, (await row(31))?.isActive], [true, true]);

      const first = await sync(pegawai(30, { nomorHp: nomor(30) }));
      assert.deepEqual(first.skipped, [{ menaraPegawaiId: id(30), reason: 'phoneConflict' }]);
      assert.equal((await row(31))?.isActive, false); // no longer this person's number: no more messages there
      assert.equal((await row(30))?.menaraPegawaiId, id(31));
      assert.equal((await sync(pegawai(31, { nomorHp: nomor(31) }))).counts.phoneConflict, 0);
      assert.deepEqual([(await row(30))?.menaraPegawaiId, (await row(31))?.menaraPegawaiId], [id(30), id(31)]);
      assert.deepEqual([(await row(30))?.isActive, (await row(31))?.isActive], [true, true]);
    });

    test('someone an admin turned off stays off on a new number, also after losing the old one', async () => {
      await sync(pegawai(40, { nomorHp: nomor(40) }));
      await updateUserField(getPrisma(), phone(40), 'isActive', false);
      await sync(pegawai(40, { nomorHp: nomor(41) }));
      assert.equal((await row(41))?.isActive, false);

      await sync(pegawai(40, { nomorHp: null }));
      await sync(pegawai(42, { nomorHp: nomor(41) }));
      assert.deepEqual([(await row(41))?.menaraPegawaiId, (await row(41))?.isActive], [id(42), true]);
      await sync(pegawai(40, { nomorHp: nomor(43) }));
      assert.deepEqual([(await row(43))?.menaraPegawaiId, (await row(43))?.isActive], [id(40), false]);
      await updateUserField(getPrisma(), phone(43), 'isActive', true);
      await sync(pegawai(40, { nomorHp: nomor(44) }));
      assert.equal((await row(44))?.isActive, true);
    });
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
