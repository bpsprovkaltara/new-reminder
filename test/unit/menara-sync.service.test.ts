import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';

vi.hoisted(() => {
  process.env.MENARA_BASE_URL = 'http://menara.test';
  process.env.MENARA_API_KEY = 'test-key';
  process.env.MENARA_API_TIMEOUT_MS = '500';
});

import {
  applyPegawai,
  fetchChanges,
  fetchSnapshotPage,
  type MenaraPegawai,
} from '../../src/services/menara-sync.service';

type Row = { phone: string; name: string; isActive: boolean; role: string; menaraPegawaiId: string | null; deactivatedByMenara?: boolean };
type RosterRow = { deleted: boolean; status: string; nomorHp: string | null; nip?: string };

const none = async () => ({ count: 0 });

/** In-memory stand-in for the user and menaraPegawai delegates applyPegawai uses; what else moves with a number is tested on PostgreSQL. */
function fakeTx(rows: Row[], roster = new Map<string, RosterRow>()) {
  const find = (where: Partial<Row>) =>
    rows.find((r) => (where.phone ? r.phone === where.phone : r.menaraPegawaiId === where.menaraPegawaiId)) ?? null;
  const tx = {
    menaraPegawai: {
      findUnique: async ({ where }: { where: { id: string } }) => (roster.has(where.id) ? { ...roster.get(where.id) } : null),
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const row = roster.get(where.id);
        if (!row) throw new Error('not found');
        return { ...row, id: where.id };
      },
      upsert: async ({ where, create, update }: { where: { id: string }; create: RosterRow; update: RosterRow }) => {
        roster.set(where.id, { ...(roster.get(where.id) ?? create), ...update });
      },
    },
    leaveRequest: { findFirst: async () => null, create: none, updateMany: none },
    reminderDefinition: { updateMany: none },
    reminderParticipant: { findMany: async () => [], createMany: none, deleteMany: none },
    autoResendState: { deleteMany: none },
    flowState: { deleteMany: none },
    pendingReminderContext: { deleteMany: none },
    user: {
      findUnique: async ({ where }: { where: Partial<Row> }) => {
        const row = find(where);
        return row ? { ...row } : null; // Prisma returns copies
      },
      update: async ({ where, data }: { where: Partial<Row>; data: Partial<Row> }) => {
        const row = find(where);
        if (!row) throw new Error('not found');
        if (data.menaraPegawaiId && rows.some((r) => r !== row && r.menaraPegawaiId === data.menaraPegawaiId)) {
          throw new Error('unique menaraPegawaiId');
        }
        Object.assign(row, data);
      },
      create: async ({ data }: { data: Row }) => {
        if (find({ phone: data.phone })) throw new Error('unique phone');
        rows.push({ ...data });
      },
    },
  };
  return { tx: tx as unknown as Prisma.TransactionClient, roster };
}

const user = (over: Partial<Row>): Row => ({
  phone: '6281100000001', name: 'Lama', isActive: true, role: 'user', menaraPegawaiId: null, ...over,
});
const eligible: RosterRow = { deleted: false, status: 'AKTIF', nomorHp: '081100000001' };
const pegawai = (over: Partial<MenaraPegawai> = {}): MenaraPegawai => ({
  id: 'm1', nip: '199001012015031001', namaLengkap: 'Budi', jabatan: 'Statistisi', unitKerja: 'BPS Provinsi',
  nomorHp: '081100000001', status: 'AKTIF', deleted: false, updatedAt: null, ...over,
});

test('applyPegawai creates an active user with normalized phone and a roster row', async () => {
  const rows: Row[] = [];
  const { tx, roster } = fakeTx(rows);
  assert.equal(await applyPegawai(tx, pegawai()), 'created');
  assert.deepEqual(rows[0], { phone: '6281100000001', name: 'Budi', role: 'user', isActive: true, deactivatedByMenara: false, menaraPegawaiId: 'm1' });
  assert.equal(roster.get('m1')?.nip, '199001012015031001');
  assert.equal(await applyPegawai(tx, pegawai()), 'unchanged');
});

test('applyPegawai adopts an existing local user by phone without touching isActive or role', async () => {
  const rows = [user({ isActive: false, role: 'admin' })];
  assert.equal(await applyPegawai(fakeTx(rows).tx, pegawai()), 'adopted');
  assert.deepEqual(rows[0], { phone: '6281100000001', name: 'Budi', isActive: false, role: 'admin', deactivatedByMenara: false, menaraPegawaiId: 'm1' });
});

test('applyPegawai turns a user on again only if the sync turned it off', async () => {
  const rows = [user({ menaraPegawaiId: 'm1' })];
  const { tx } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ status: 'CUTI' })), 'deactivated');
  assert.equal(rows[0].isActive, false);
  assert.equal(await applyPegawai(tx, pegawai()), 'updated');
  assert.equal(rows[0].isActive, true);
  assert.equal(await applyPegawai(tx, pegawai()), 'unchanged');

  rows[0].isActive = false; // an admin
  assert.equal(await applyPegawai(tx, pegawai({ status: 'CUTI' })), 'unchanged');
  assert.equal(await applyPegawai(tx, pegawai()), 'unchanged');
  assert.equal(rows[0].isActive, false);
});

test('applyPegawai deactivates on non-AKTIF status and tombstone; ignores unknown tombstones', async () => {
  const rows = [user({ menaraPegawaiId: 'm1' })];
  const { tx, roster } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ status: 'PENSIUN' })), 'deactivated');
  assert.equal(rows[0].isActive, false);
  assert.equal(roster.get('m1')?.status, 'PENSIUN');
  assert.equal(await applyPegawai(tx, pegawai({ status: 'PENSIUN' })), 'unchanged');
  assert.equal(await applyPegawai(tx, pegawai({ id: 'mX', deleted: true })), 'ignored');
  assert.equal(roster.get('mX')?.deleted, true);
  assert.equal(rows.length, 1);
});

test('applyPegawai keeps phone-less pegawai roster-only, then links once Menara has a phone', async () => {
  const rows: Row[] = [];
  const { tx, roster } = fakeTx(rows);
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: null })), 'missingPhone');
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: '12' })), 'missingPhone');
  assert.equal(rows.length, 0);
  assert.equal(roster.get('m1')?.nomorHp, '12');
  assert.equal(await applyPegawai(tx, pegawai()), 'created');
  assert.equal(rows[0].isActive, true);
});

test('applyPegawai deactivates a linked user whose phone disappears and reactivates when it returns', async () => {
  const rows = [user({ menaraPegawaiId: 'm1' })];
  const { tx } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: null })), 'deactivated');
  assert.equal(rows[0].isActive, false);
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: null })), 'missingPhone');
  assert.equal(await applyPegawai(tx, pegawai()), 'updated');
  assert.equal(rows[0].isActive, true);
});

test('applyPegawai keeps the stored phone when Menara omits it', async () => {
  const rows = [user({ name: 'Budi', menaraPegawaiId: 'm1' })];
  const { tx, roster } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: undefined })), 'unchanged');
  assert.equal(rows[0].isActive, true);
  assert.equal(roster.get('m1')?.nomorHp, eligible.nomorHp);
});

test('applyPegawai moves the link on phone change and deactivates the old number', async () => {
  const rows = [user({ menaraPegawaiId: 'm1' })];
  const { tx } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ nomorHp: '+62 811-0000-0002' })), 'phoneChanged');
  assert.deepEqual(rows[0], { ...user({}), isActive: false, deactivatedByMenara: true, contactTrust: 'cold', verifiedAt: null });
  assert.deepEqual(rows[1], { phone: '6281100000002', name: 'Budi', role: 'user', isActive: true, deactivatedByMenara: false, menaraPegawaiId: 'm1' });
});

test('applyPegawai takes access away even when the new phone belongs to someone else', async () => {
  const rows = [user({ menaraPegawaiId: 'm1' }), user({ phone: '6281100000002', menaraPegawaiId: 'm2' })];
  const { tx } = fakeTx(rows, new Map([['m1', eligible]]));
  assert.equal(await applyPegawai(tx, pegawai({ status: 'PENSIUN', nomorHp: '081100000002' })), 'deactivated');
  assert.deepEqual(rows.map((r) => r.isActive), [false, true]);
});

test('applyPegawai reports a phone already linked to another pegawai', async () => {
  const rows = [user({ menaraPegawaiId: 'm2', name: 'Ani' })];
  assert.equal(await applyPegawai(fakeTx(rows, new Map([['m2', eligible]])).tx, pegawai()), 'phoneConflict');
  assert.equal(rows[0].name, 'Ani');
  assert.equal(rows.length, 1);
});

// ---------- HTTP client ----------

function withFetch<T>(impl: (url: string, init?: RequestInit) => Promise<Response>, fn: () => Promise<T>) {
  const original = globalThis.fetch;
  globalThis.fetch = impl as unknown as typeof fetch;
  return fn().finally(() => { globalThis.fetch = original; });
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const raw = (over: Record<string, unknown> = {}) => ({
  id: 'm1', nip: '199001012015031001', namaLengkap: ' Budi ', nomorHp: '0811', status: 'AKTIF', deleted: false, ...over,
});

test('fetchChanges sends bearer key and parses events', async () => {
  let seen: { url: string; auth: string | null } | null = null;
  await withFetch(async (url, init) => {
    seen = { url, auth: new Headers(init?.headers).get('authorization') };
    return json({ success: true, data: [{ cursor: '11', action: 'UPSERT', pegawai: raw() }], nextCursor: '11', hasMore: false });
  }, async () => {
    const page = await fetchChanges('10');
    assert.equal(page.changes[0].pegawai.namaLengkap, 'Budi');
    assert.equal(page.changes[0].pegawai.unitKerja, undefined);
    assert.equal(page.nextCursor, '11');
  });
  assert.deepEqual(seen, { url: 'http://menara.test/api/sync/v1/pegawai/changes?since=10&limit=500', auth: 'Bearer test-key' });
});

test('fetchChanges ignores unknown fields and tells an absent field from null', async () => {
  const { nomorHp: _omitted, ...withoutPhone } = raw({ fieldBaru: 'x', jabatan: null });
  await withFetch(
    async () => json({ success: true, data: [{ cursor: '11', action: 'UPSERT', fieldBaru: 'x', pegawai: withoutPhone }], nextCursor: '11', hasMore: false }),
    async () => {
      const { pegawai: parsed } = (await fetchChanges('10')).changes[0];
      assert.equal('nomorHp' in parsed, false);
      assert.equal(parsed.jabatan, null);
    },
  );
});

test('fetchChanges rejects non-increasing cursors, inconsistent tombstones and no progress', async () => {
  const cases: Array<[unknown, RegExp]> = [
    [{ success: true, data: [{ cursor: '10', action: 'UPSERT', pegawai: raw() }], nextCursor: '10', hasMore: false }, /Urutan cursor/],
    [{ success: true, data: [{ cursor: '11', action: 'DELETE', pegawai: raw() }], nextCursor: '11', hasMore: false }, /tombstone/],
    [{ success: true, data: [], nextCursor: '10', hasMore: true }, /progres/],
    [{ success: true, data: [{ cursor: '11', action: 'UPSERT', pegawai: raw() }], nextCursor: '12', hasMore: false }, /Cursor akhir/],
    [{ success: true, data: [{ cursor: '11', action: 'UPSERT', pegawai: raw({ deleted: 'no' }) }], nextCursor: '11', hasMore: false }, /pegawai.deleted/],
    [{ success: true, data: [{ cursor: '11', action: 'UPSERT', pegawai: raw({ nip: '19900101' }) }], nextCursor: '11', hasMore: false }, /pegawai.nip/],
  ];
  for (const [body, error] of cases) {
    await withFetch(async () => json(body), () => assert.rejects(() => fetchChanges('10'), error));
  }
});

test('fetchSnapshotPage rejects a changed anchor and stalled keyset', async () => {
  await withFetch(
    async () => json({ success: true, data: [raw()], snapshotCursor: '9', nextAfterId: 'm1', hasMore: true }),
    () => assert.rejects(() => fetchSnapshotPage({ afterId: 'm0', snapshotCursor: '8' }), /Anchor/),
  );
  await withFetch(
    async () => json({ success: true, data: [raw()], snapshotCursor: '8', nextAfterId: 'm0', hasMore: true }),
    () => assert.rejects(() => fetchSnapshotPage({ afterId: 'm0' }), /progres/),
  );
});

test('menara client retries 5xx, fails fast on 4xx', async () => {
  let calls = 0;
  await withFetch(async () => {
    calls += 1;
    return calls < 3 ? new Response('x', { status: 503 }) : json({ success: true, data: [], nextCursor: '10', hasMore: false });
  }, async () => { await fetchChanges('10'); });
  assert.equal(calls, 3);

  calls = 0;
  await withFetch(async () => { calls += 1; return new Response('x', { status: 401 }); },
    () => assert.rejects(() => fetchChanges('10'), /HTTP 401/));
  assert.equal(calls, 1);
});
