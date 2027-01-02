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
import { resolveNotificationRecipient } from '../../src/services/recipient-resolver.service';
import { updateUser } from '../../src/services/user.service';
import type { WebAuth } from '../../src/web/auth';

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
    /** Gives the user on number n a personal reminder, a place in an organization reminder, a leave and own working days. */
    const giveData = async (n: number, name: string) => {
      const prisma = getPrisma();
      const base = { time: '09:00', messageTemplate: 'x' };
      await prisma.reminderDefinition.create({ data: { ...base, id: `own-${stamp}-${name}`, title: name, scope: 'personal', ownerPhone: phone(n) } });
      await prisma.reminderDefinition.upsert({ where: { id: `org-${stamp}` }, create: { ...base, id: `org-${stamp}`, title: 'org', target: 'custom' }, update: {} });
      await prisma.reminderParticipant.create({ data: { reminderId: `org-${stamp}`, phone: phone(n) } });
      await prisma.leaveRequest.create({ data: { phone: phone(n), startDate: '2026-01-01', endDate: '2099-01-01', reason: name, status: 'approved' } });
      await prisma.user.update({ where: { phone: phone(n) }, data: { hariKerja: [6] } });
    };
    /** Everything giveData gave, as found on this pegawai's current row. */
    const dataOf = async (pegawaiId: number) => {
      const found = await getPrisma().user.findUniqueOrThrow({
        where: { menaraPegawaiId: id(pegawaiId) },
        include: { personalReminders: true, reminderParticipants: true, leaveRequests: { where: { status: 'approved' } } },
      });
      return [found.personalReminders.map((r) => r.title), found.reminderParticipants.length, found.leaveRequests.map((l) => l.reason), found.hariKerja];
    };
    const all = (name: string) => [[name], 1, [name], [6]];
    const nothing = [[], 0, [], [1, 2, 3, 4, 5]];
    const owners = async (...ns: number[]) => Promise.all(ns.map(async (n) => { const r = await row(n); return [r?.menaraPegawaiId, r?.isActive]; }));
    const parkedRows = () => getPrisma().user.count({ where: { phone: { startsWith: `no-number:menara-it-${stamp}` } } });
    afterAll(async () => {
      const prisma = getPrisma();
      await prisma.reminderDefinition.deleteMany({ where: { id: { endsWith: stamp, startsWith: 'org-' } } });
      await prisma.user.deleteMany({ where: { phone: { startsWith: `no-number:menara-it-${stamp}` } } });
    });

    test('the new owner is on and inherits nothing; the data follows the person', async () => {
      const prisma = getPrisma();
      await sync(pegawai(10, { nomorHp: nomor(10) }));
      await prisma.user.update({ where: { phone: phone(10) }, data: { role: 'admin', contactTrust: 'verified', verifiedAt: new Date() } });
      await giveData(10, 'a10');
      await prisma.flowState.create({ data: { phone: phone(10), kind: 'x' } });
      const bot = await prisma.whatsappBot.create({ data: { name: 'Bot B', sessionId: `menara-it-${stamp}` } });
      await prisma.userBotTrust.create({ data: { phone: phone(10), botId: bot.id, contactTrust: 'verified', verifiedAt: new Date() } });

      await sync(pegawai(10, { nomorHp: nomor(11) }));
      const released = await row(10);
      assert.deepEqual([released?.isActive, released?.role, released?.menaraPegawaiId], [false, 'user', null]);
      const moved = await row(11);
      assert.deepEqual([moved?.menaraPegawaiId, moved?.isActive, moved?.role, moved?.contactTrust], [id(10), true, 'user', 'cold']);
      assert.deepEqual(await dataOf(10), all('a10'));

      assert.equal((await sync(pegawai(12, { nomorHp: nomor(10) }))).counts.adopted, 1);
      const owner = await row(10);
      assert.deepEqual([owner?.menaraPegawaiId, owner?.isActive, owner?.role, owner?.contactTrust, owner?.verifiedAt], [id(12), true, 'user', 'cold', null]);
      assert.deepEqual(await dataOf(12), nothing);
      assert.equal(await prisma.flowState.count({ where: { phone: phone(10) } }), 0);
      assert.equal(await prisma.userBotTrust.count({ where: { phone: { in: [phone(10), phone(11)] } } }), 0);
      await prisma.whatsappBot.delete({ where: { id: bot.id } });
    });

    test('someone without a number is parked with their data until they get one', async () => {
      await sync(pegawai(20, { nomorHp: nomor(20) }));
      await giveData(20, 'a20');
      await sync(pegawai(20, { nomorHp: null }));
      await getPrisma().user.create({ data: { phone: `no-number:${id(20)}`, name: 'left by an older version' } });
      assert.equal((await sync(pegawai(21, { nomorHp: nomor(20) }))).counts.phoneConflict, 0);
      assert.deepEqual(await owners(20), [[id(21), true]]);
      assert.deepEqual(await dataOf(21), nothing);
      const parked = await getPrisma().user.findUniqueOrThrow({ where: { menaraPegawaiId: id(20) } });
      assert.deepEqual([parked.phone, parked.isActive], [`no-number:${id(20)}`, false]);
      await assert.rejects(
        () => updateUser(parked.phone, { isActive: true }, { kind: 'admin', adminId: 'x', email: 'x@example.test' } as WebAuth),
        { code: 'missing_phone' },
      );

      await getPrisma().leaveRequest.create({ data: { phone: parked.phone, startDate: '2026-01-01', endDate: '2026-01-02', reason: 'past', status: 'rejected' } });

      await sync(pegawai(20, { nomorHp: nomor(22) }));
      assert.deepEqual(await owners(22), [[id(20), true]]);
      assert.deepEqual(await dataOf(20), all('a20'));
      assert.equal(await getPrisma().leaveRequest.count({ where: { phone: phone(22), reason: 'past' } }), 1);
      assert.equal(await parkedRows(), 0);

      await sync(pegawai(21, { nomorHp: nomor(20), deleted: true }));
      await sync(pegawai(23, { nomorHp: nomor(20) }));
      assert.deepEqual(await owners(20), [[id(23), true]]);
      assert.deepEqual(await resolveNotificationRecipient({ kind: 'menaraPegawaiId', value: id(21) }), { ok: false, error: 'recipient_missing_phone' });
      await getPrisma().user.delete({ where: { phone: `no-number:${id(21)}` } });
    });

    test('swaps and cycles keep everyone\'s data, in any order', async () => {
      const [a, b, c] = [30, 31, 32];
      await sync(...[a, b, c].map((n) => pegawai(n, { nomorHp: nomor(n) })));
      for (const n of [a, b, c]) await giveData(n, `p${n}`);
      const everyone = async () => assert.deepEqual([await dataOf(a), await dataOf(b), await dataOf(c)], [a, b, c].map((n) => all(`p${n}`)));

      await sync(pegawai(a, { nomorHp: nomor(b) }), pegawai(b, { nomorHp: nomor(a) }));
      assert.deepEqual(await owners(a, b, c), [[id(b), true], [id(a), true], [id(c), true]]);
      await everyone();

      const orders = [[a, b, c], [a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]];
      let holds: Record<number, number> = { [a]: b, [b]: a, [c]: c };
      for (const order of orders) {
        holds = { [a]: holds[b]!, [b]: holds[c]!, [c]: holds[a]! }; // everyone takes the next one's number
        assert.equal((await sync(...order.map((n) => pegawai(n, { nomorHp: nomor(holds[n]!) })))).counts.phoneConflict, 0);
        assert.deepEqual(await owners(...[a, b, c].map((n) => holds[n]!)), [a, b, c].map((n) => [id(n), true]));
        await everyone();
      }
      assert.equal(await parkedRows(), 0);
    });

    test('a swap entered in two steps waits for the second one, and sends nothing to the old number meanwhile', async () => {
      const [a, b] = [40, 41];
      await sync(pegawai(a, { nomorHp: nomor(a) }), pegawai(b, { nomorHp: nomor(b) }));
      await giveData(a, 'a40');
      const first = await sync(pegawai(a, { nomorHp: nomor(b) }));
      assert.deepEqual(first.skipped, [{ menaraPegawaiId: id(a), reason: 'phoneConflict' }]);
      assert.deepEqual(await owners(a, b), [[id(a), false], [id(b), true]]);
      assert.deepEqual(await resolveNotificationRecipient({ kind: 'menaraPegawaiId', value: id(a) }), { ok: false, error: 'recipient_missing_phone' });
      assert.equal((await sync(pegawai(b, { nomorHp: nomor(a) }))).counts.phoneConflict, 0);
      assert.deepEqual(await owners(a, b), [[id(b), true], [id(a), true]]);
      assert.deepEqual(await dataOf(a), all('a40'));
    });

    test('a chain entered from the top keeps the data of the one in the middle', async () => {
      const [a, b, c] = [50, 51, 52];
      await sync(...[a, b, c].map((n) => pegawai(n, { nomorHp: nomor(n) })));
      await giveData(b, 'b51');
      await sync(pegawai(a, { nomorHp: nomor(b) }));
      await sync(pegawai(b, { nomorHp: nomor(c) }));
      assert.deepEqual(await owners(b), [[id(a), true]]);
      await sync(pegawai(c, { nomorHp: nomor(53) }));
      assert.deepEqual(await owners(b, c, 53), [[id(a), true], [id(b), true], [id(c), true]]);
      assert.deepEqual(await dataOf(b), all('b51'));
    });

    test('a third claim on a swapped number does not push out its new owner', async () => {
      const [a, b, c] = [60, 61, 62];
      await sync(...[a, b, c].map((n) => pegawai(n, { nomorHp: nomor(n) })));
      await giveData(b, 'b61');
      await giveData(c, 'c62');
      const run = await sync(pegawai(a, { nomorHp: nomor(b) }), pegawai(b, { nomorHp: nomor(c) }), pegawai(c, { nomorHp: nomor(b) }));
      assert.deepEqual(run.skipped, [{ menaraPegawaiId: id(a), reason: 'phoneConflict' }]);
      assert.deepEqual(await owners(b, c), [[id(c), true], [id(b), true]]);
      assert.deepEqual([await dataOf(b), await dataOf(c)], [all('b61'), all('c62')]);
      await sync(pegawai(a, { nomorHp: null }));
    });

    test('someone an admin turned off stays off on a new number, also after losing the old one', async () => {
      await sync(pegawai(70, { nomorHp: nomor(70) }));
      await updateUserField(getPrisma(), phone(70), 'isActive', false);
      await sync(pegawai(70, { nomorHp: nomor(71) }));
      assert.deepEqual(await owners(71), [[id(70), false]]);

      await sync(pegawai(70, { nomorHp: null }));
      await sync(pegawai(72, { nomorHp: nomor(71) }));
      assert.deepEqual(await owners(71), [[id(72), true]]);
      await sync(pegawai(70, { nomorHp: nomor(73) }));
      assert.deepEqual(await owners(73), [[id(70), false]]);
      await updateUserField(getPrisma(), phone(73), 'isActive', true);
      await sync(pegawai(70, { nomorHp: nomor(74) }));
      assert.deepEqual(await owners(74), [[id(70), true]]);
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
