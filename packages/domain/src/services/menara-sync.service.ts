import type { Prisma, User } from '@prisma/client';
import { env } from '../config/env';
import { getCurrentDate } from '../config/time';
import { logger as rootLogger } from '../logger';
import { writeAdminAudit } from '../db/database';
import { getPrisma } from '../infra/prisma';
import { HttpError } from '../web/http';
import { NO_NUMBER_PREFIX, normalizePhone } from './user-import.service';

/**
 * Pegawai sync from Menara (same contract Kinara uses: /api/sync/v1/pegawai/{snapshot,changes}).
 * Snapshot seeds users and the change cursor; incremental replays changes after that cursor.
 * Every apply is idempotent, so replaying from an older cursor is safe.
 */

const logger = rootLogger.child({ module: 'menara-sync' });
const CURSOR_KEY = 'menara_sync_cursor';
const PAGE_LIMIT = 500;

export type MenaraPegawai = {
  id: string;
  nip: string;
  namaLengkap: string;
  /** Contract rule for optional fields: undefined (absent) keeps the stored value, null clears it. */
  jabatan?: string | null;
  unitKerja?: string;
  nomorHp?: string | null;
  status: string;
  deleted: boolean;
  updatedAt: Date | null;
};

export type MenaraSyncOutcome =
  | 'created'
  | 'adopted'
  | 'updated'
  | 'phoneChanged'
  | 'deactivated'
  | 'unchanged'
  | 'missingPhone'
  | 'phoneConflict'
  | 'ignored';

export type MenaraSyncSummary = {
  mode: 'snapshot' | 'incremental';
  dryRun: boolean;
  fromCursor: string | null;
  toCursor: string | null;
  pages: number;
  /** Roster rows (menara_pegawai) written, phone or not. */
  roster: number;
  counts: Record<MenaraSyncOutcome, number>;
  /** Menara ids whose phone is already linked to another pegawai (no PII). Missing phones live in menara_pegawai. */
  skipped: Array<{ menaraPegawaiId: string; reason: 'phoneConflict' }>;
};

export class MenaraSyncError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'MenaraSyncError';
  }
}

export function isMenaraSyncConfigured(): boolean {
  return Boolean(env.MENARA_BASE_URL && env.MENARA_API_KEY);
}

// ---------- HTTP client ----------

const CURSOR_RE = /^\d+$/;

function contract(message: string): never {
  throw new MenaraSyncError('CONTRACT_ERROR', `Kontrak respons Menara tidak valid: ${message}`);
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) contract(what);
  return value as Record<string, unknown>;
}

function asCursor(value: unknown, what: string): string {
  if (typeof value !== 'string' || !CURSOR_RE.test(value)) contract(what);
  return value;
}

export function parsePegawai(value: unknown): MenaraPegawai {
  const v = asRecord(value, 'pegawai');
  if (typeof v.id !== 'string' || !v.id) contract('pegawai.id');
  if (typeof v.nip !== 'string' || !/^\d{18}$/.test(v.nip)) contract('pegawai.nip');
  if (v.jabatan !== undefined && v.jabatan !== null && typeof v.jabatan !== 'string') contract('pegawai.jabatan');
  if (typeof v.namaLengkap !== 'string' || !v.namaLengkap.trim()) contract('pegawai.namaLengkap');
  if (v.nomorHp !== undefined && v.nomorHp !== null && typeof v.nomorHp !== 'string') contract('pegawai.nomorHp');
  if (typeof v.status !== 'string') contract('pegawai.status');
  if (typeof v.deleted !== 'boolean') contract('pegawai.deleted');
  const unit = typeof v.unitKerja === 'object' && v.unitKerja !== null ? (v.unitKerja as Record<string, unknown>).name : undefined;
  const updatedAt = typeof v.updatedAt === 'string' ? new Date(v.updatedAt) : null;
  return {
    id: v.id,
    nip: v.nip,
    namaLengkap: v.namaLengkap.trim(),
    ...(v.jabatan !== undefined ? { jabatan: v.jabatan } : {}),
    ...(typeof unit === 'string' ? { unitKerja: unit } : {}),
    ...(v.nomorHp !== undefined ? { nomorHp: v.nomorHp } : {}),
    status: v.status,
    deleted: v.deleted,
    updatedAt: updatedAt && !Number.isNaN(updatedAt.getTime()) ? updatedAt : null,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function menaraGet(path: string): Promise<Record<string, unknown>> {
  const base = new URL(env.MENARA_BASE_URL);
  if (env.NODE_ENV === 'production' && base.protocol !== 'https:') {
    throw new MenaraSyncError('CONFIG_ERROR', 'MENARA_BASE_URL wajib HTTPS di production');
  }
  const url = `${base.toString().replace(/\/$/, '')}${path}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${env.MENARA_API_KEY}` },
        redirect: 'error',
        signal: AbortSignal.timeout(env.MENARA_API_TIMEOUT_MS),
      });
    } catch {
      if (attempt < 2) { await sleep(250 * 2 ** attempt); continue; }
      throw new MenaraSyncError('NETWORK_ERROR', 'Menara tidak dapat dihubungi');
    }
    if (!response.ok) {
      if (attempt < 2 && (response.status === 408 || response.status === 429 || response.status >= 500)) {
        await sleep(250 * 2 ** attempt);
        continue;
      }
      throw new MenaraSyncError('HTTP_ERROR', `Menara merespons HTTP ${response.status}`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      contract('bukan JSON');
    }
    const envelope = asRecord(body, 'envelope');
    if (envelope.success !== true || !Array.isArray(envelope.data)) contract('envelope');
    return envelope;
  }
  throw new MenaraSyncError('NETWORK_ERROR', 'Menara tidak dapat dihubungi');
}

export async function fetchChanges(since: string): Promise<{
  changes: Array<{ cursor: string; pegawai: MenaraPegawai }>;
  nextCursor: string;
  hasMore: boolean;
}> {
  const envelope = await menaraGet(`/api/sync/v1/pegawai/changes?since=${since}&limit=${PAGE_LIMIT}`);
  const nextCursor = asCursor(envelope.nextCursor, 'nextCursor');
  const hasMore = envelope.hasMore === true;
  let previous = BigInt(since);
  const changes = (envelope.data as unknown[]).map((raw) => {
    const event = asRecord(raw, 'event');
    const cursor = asCursor(event.cursor, 'event.cursor');
    if (BigInt(cursor) <= previous) throw new MenaraSyncError('CURSOR_INTEGRITY_ERROR', 'Urutan cursor Menara tidak valid');
    previous = BigInt(cursor);
    const pegawai = parsePegawai(event.pegawai);
    if ((event.action === 'DELETE') !== pegawai.deleted) contract('action dan tombstone tidak konsisten');
    return { cursor, pegawai };
  });
  if (BigInt(nextCursor) < BigInt(since) || (hasMore && BigInt(nextCursor) === BigInt(since))) {
    throw new MenaraSyncError('NO_PAGINATION_PROGRESS', 'Cursor Menara tidak membuat progres');
  }
  if (changes.length > 0 && BigInt(changes[changes.length - 1].cursor) !== BigInt(nextCursor)) {
    throw new MenaraSyncError('CURSOR_INTEGRITY_ERROR', 'Cursor akhir Menara tidak cocok dengan event terakhir');
  }
  return { changes, nextCursor, hasMore };
}

export async function fetchSnapshotPage(input: { afterId?: string; snapshotCursor?: string }): Promise<{
  pegawai: MenaraPegawai[];
  snapshotCursor: string;
  nextAfterId: string | null;
  hasMore: boolean;
}> {
  const query = new URLSearchParams({ afterId: input.afterId ?? '', limit: String(PAGE_LIMIT) });
  if (input.snapshotCursor) query.set('snapshotCursor', input.snapshotCursor);
  const envelope = await menaraGet(`/api/sync/v1/pegawai/snapshot?${query}`);
  const snapshotCursor = asCursor(envelope.snapshotCursor, 'snapshotCursor');
  if (input.snapshotCursor && snapshotCursor !== input.snapshotCursor) {
    throw new MenaraSyncError('CURSOR_INTEGRITY_ERROR', 'Anchor snapshot Menara berubah');
  }
  const nextAfterId = typeof envelope.nextAfterId === 'string' ? envelope.nextAfterId : null;
  const hasMore = envelope.hasMore === true;
  if (hasMore && (!nextAfterId || nextAfterId <= (input.afterId ?? ''))) {
    throw new MenaraSyncError('NO_PAGINATION_PROGRESS', 'Keyset Menara tidak membuat progres');
  }
  return { pegawai: (envelope.data as unknown[]).map(parsePegawai), snapshotCursor, nextAfterId, hasMore };
}

// ---------- Apply ----------

const ACTIVE = 'AKTIF';
const MENARA_MUTE_OPEN_END = '9999-12-31';

async function ensureMenaraMute(tx: Prisma.TransactionClient, phone: string, status: string): Promise<void> {
  if (!tx.leaveRequest) return;
  const existing = await tx.leaveRequest.findFirst({
    where: { phone, source: 'menara_sync', status: 'approved' },
  });
  if (!existing) {
    await tx.leaveRequest.create({
      data: {
        phone,
        startDate: getCurrentDate(),
        endDate: MENARA_MUTE_OPEN_END,
        reason: `Menara: ${status}`,
        status: 'approved',
        source: 'menara_sync',
      },
    });
  }
  if (tx.autoResendState) {
    await tx.autoResendState.deleteMany({ where: { phone } });
  }
}

async function liftMenaraMute(tx: Prisma.TransactionClient, phone: string): Promise<void> {
  if (!tx.leaveRequest) return;
  await tx.leaveRequest.updateMany({
    where: { phone, source: 'menara_sync', status: 'approved' },
    data: { status: 'cancelled' },
  });
}

/** Writes the roster row for every pegawai, so later syncs only need to attach a phone. */
async function upsertRoster(tx: Prisma.TransactionClient, rec: MenaraPegawai): Promise<void> {
  const data = {
    nip: rec.nip,
    namaLengkap: rec.namaLengkap,
    ...(rec.jabatan !== undefined ? { jabatan: rec.jabatan } : {}),
    ...(rec.unitKerja !== undefined ? { unitKerja: rec.unitKerja } : {}),
    status: rec.status,
    deleted: rec.deleted,
    ...(rec.nomorHp !== undefined ? { nomorHp: rec.nomorHp } : {}),
    menaraUpdatedAt: rec.updatedAt,
  };
  await tx.menaraPegawai.upsert({ where: { id: rec.id }, create: { id: rec.id, ...data }, update: data });
}

const rosterPhone = (row: { nomorHp: string | null }): string | null => (row.nomorHp ? normalizePhone(row.nomorHp) : null);
const turnedOffByAdmin = (user: { isActive: boolean; deactivatedByMenara: boolean }): boolean =>
  !user.isActive && !user.deactivatedByMenara;

/** What a new user gets from the schema defaults. */
const NEW_USER_SETTINGS = {
  reminderPagi: '07:25', reminderSore: '16:05', usesDefaultPagi: true, usesDefaultSore: true,
  hariKerja: [1, 2, 3, 4, 5], maxFollowups: 1,
};

/**
 * Moves what belongs to the person from one `users` row to another, so the next owner of the old number
 * inherits nothing. Admin rights and trust are dropped: they were given to the old number. Delivery and
 * attendance history stays.
 */
async function moveUserData(tx: Prisma.TransactionClient, from: User, to: string): Promise<void> {
  const { phone, reminderPagi, reminderSore, usesDefaultPagi, usesDefaultSore, maxFollowups } = from;
  await liftMenaraMute(tx, phone);
  // Past leave is history of the number, except on a parked row, which is deleted afterwards.
  const current = { status: { in: ['pending', 'approved'] }, endDate: { gte: getCurrentDate() } };
  await tx.leaveRequest.updateMany({
    where: { phone, ...(phone.startsWith(NO_NUMBER_PREFIX) ? {} : current) },
    data: { phone: to },
  });
  await tx.reminderDefinition.updateMany({ where: { ownerPhone: phone }, data: { ownerPhone: to } });
  const joined = await tx.reminderParticipant.findMany({ where: { phone } });
  await tx.reminderParticipant.createMany({ data: joined.map((row) => ({ ...row, phone: to })), skipDuplicates: true });
  await tx.reminderParticipant.deleteMany({ where: { phone } });
  await tx.autoResendState.deleteMany({ where: { phone } });
  await tx.flowState.deleteMany({ where: { phone } });
  await tx.pendingReminderContext.deleteMany({ where: { phone } });
  await tx.userBotTrust.deleteMany({ where: { phone } });
  await tx.user.update({
    where: { phone: to },
    data: {
      reminderPagi, reminderSore, usesDefaultPagi, usesDefaultSore, maxFollowups,
      hariKerja: from.hariKerja as Prisma.InputJsonValue,
    },
  });
  await tx.user.update({
    where: { phone },
    data: {
      ...NEW_USER_SETTINGS, menaraPegawaiId: null, isActive: false, deactivatedByMenara: true,
      role: 'user', contactTrust: 'cold', verifiedAt: null,
    },
  });
}

/** Frees a number for its next owner; the previous one keeps their data on a row without a number. */
async function parkUser(tx: Prisma.TransactionClient, user: User, pegawaiId: string): Promise<void> {
  const phone = `${NO_NUMBER_PREFIX}${pegawaiId}`;
  const row = { name: user.name, role: 'user', isActive: false, deactivatedByMenara: !turnedOffByAdmin(user) };
  // The version before this one leaves the row behind, so after a rollback it can already exist.
  await tx.user.upsert({ where: { phone }, create: { phone, ...row }, update: row });
  await moveUserData(tx, user, phone);
  await tx.user.update({ where: { phone }, data: { menaraPegawaiId: pegawaiId } });
}

/**
 * Brings `users` (keyed by phone) in line with one roster row. Never touches reminder preferences.
 * isActive is turned on only for a user this sync turned off (deactivatedByMenara), so a dashboard
 * deactivation always survives. `moving` holds the pegawai already being moved, so a swap ends.
 * The outcome is that of this pegawai only: someone moved along the way counts as unchanged later.
 */
async function linkPegawai(tx: Prisma.TransactionClient, id: string, moving: string[] = []): Promise<MenaraSyncOutcome> {
  const rec = await tx.menaraPegawai.findUniqueOrThrow({ where: { id } });
  const phone = rosterPhone(rec);
  const active = !rec.deleted && rec.status === ACTIVE;
  const linked = await tx.user.findUnique({ where: { menaraPegawaiId: id } });

  if (!active || !phone) {
    if (!linked) return active ? 'missingPhone' : 'ignored';
    if (linked.isActive) await tx.user.update({ where: { phone: linked.phone }, data: { isActive: false, deactivatedByMenara: true } });
    if (!rec.deleted && rec.status !== ACTIVE) {
      await ensureMenaraMute(tx, linked.phone, rec.status);
    }
    if (linked.isActive) return 'deactivated';
    return active ? 'missingPhone' : 'unchanged';
  }

  if (linked && linked.phone === phone) {
    await liftMenaraMute(tx, phone);
    const reactivate = !linked.isActive && linked.deactivatedByMenara;
    if (linked.name === rec.namaLengkap && !reactivate) return 'unchanged';
    await tx.user.update({ where: { phone }, data: { name: rec.namaLengkap, ...(reactivate ? { isActive: true, deactivatedByMenara: false } : {}) } });
    return 'updated';
  }

  const target = await tx.user.findUnique({ where: { phone } });
  if (target?.menaraPegawaiId) {
    const holder = await tx.menaraPegawai.findUniqueOrThrow({ where: { id: target.menaraPegawaiId } });
    if (!holder.deleted && rosterPhone(holder) === phone) {
      // Two pegawai claim this number. The old number is no longer this person's either way.
      if (linked?.isActive) await tx.user.update({ where: { phone: linked.phone }, data: { isActive: false, deactivatedByMenara: true } });
      return 'phoneConflict';
    }
    // The holder has left this number: move them to their own first, or park them. Then look again,
    // because that may have changed who has which number.
    if (moving.includes(holder.id)) await parkUser(tx, target, holder.id);
    else await linkPegawai(tx, holder.id, [...moving, id]);
    return linkPegawai(tx, id, [...moving, holder.id]);
  }

  const keepOff = (linked && turnedOffByAdmin(linked)) || (target && turnedOffByAdmin(target));
  const data = { name: rec.namaLengkap, menaraPegawaiId: id, isActive: !keepOff, deactivatedByMenara: false };
  if (linked) await tx.user.update({ where: { phone: linked.phone }, data: { menaraPegawaiId: null } });
  if (target) {
    await liftMenaraMute(tx, phone);
    await tx.user.update({ where: { phone }, data });
  } else {
    await tx.user.create({ data: { phone, role: 'user', ...data } });
  }
  if (!linked) return target ? 'adopted' : 'created';
  await moveUserData(tx, linked, phone);
  if (linked.phone.startsWith(NO_NUMBER_PREFIX)) await tx.user.delete({ where: { phone: linked.phone } });
  return 'phoneChanged';
}

/** Upserts one Menara pegawai into the roster, then into `users` when it is eligible. */
export async function applyPegawai(tx: Prisma.TransactionClient, rec: MenaraPegawai): Promise<MenaraSyncOutcome> {
  await upsertRoster(tx, rec);
  return linkPegawai(tx, rec.id);
}

function emptySummary(mode: MenaraSyncSummary['mode'], dryRun: boolean, fromCursor: string | null): MenaraSyncSummary {
  return {
    mode,
    dryRun,
    fromCursor,
    toCursor: fromCursor,
    pages: 0,
    roster: 0,
    counts: {
      created: 0, adopted: 0, updated: 0, phoneChanged: 0, deactivated: 0,
      unchanged: 0, missingPhone: 0, phoneConflict: 0, ignored: 0,
    },
    skipped: [],
  };
}

/** The whole page goes into the roster first, so the order of two people trading numbers does not matter. */
async function applyAll(tx: Prisma.TransactionClient, records: MenaraPegawai[], summary: MenaraSyncSummary) {
  for (const rec of records) await upsertRoster(tx, rec);
  for (const { id } of records) {
    const outcome = await linkPegawai(tx, id);
    summary.roster += 1;
    if (outcome !== 'phoneConflict') summary.counts[outcome] += 1; // counted below, unless solved by then
  }

  // Everyone still waiting for their number, also from earlier runs: it may have come free just now.
  const roster = await tx.menaraPegawai.findMany({
    where: { deleted: false, status: ACTIVE, nomorHp: { not: null } },
    select: { id: true, nomorHp: true, user: { select: { phone: true } } },
  });
  let waiting = roster.filter((row) => rosterPhone(row) && rosterPhone(row) !== row.user?.phone).map((row) => row.id);
  for (;;) {
    const blocked: string[] = [];
    for (const id of waiting) {
      const outcome = await linkPegawai(tx, id);
      if (outcome === 'phoneConflict') blocked.push(id);
      else summary.counts[outcome] += 1;
    }
    if (blocked.length === waiting.length) break;
    waiting = blocked;
  }
  summary.counts.phoneConflict = waiting.length;
  summary.skipped = waiting.map((menaraPegawaiId) => ({ menaraPegawaiId, reason: 'phoneConflict' as const }));
}

async function readCursor(db: Pick<Prisma.TransactionClient, 'setting'> = getPrisma()): Promise<string | null> {
  const row = await db.setting.findUnique({ where: { key: CURSOR_KEY } });
  return row?.value ?? null;
}

async function writeCursor(tx: Prisma.TransactionClient, cursor: string): Promise<void> {
  await tx.setting.upsert({ where: { key: CURSOR_KEY }, create: { key: CURSOR_KEY, value: cursor }, update: { value: cursor } });
}

/**
 * The scheduler, on-demand lookups and the admin button can sync at the same time, from different
 * processes. Writers take turns here; each then compares the cursor with the one it fetched from.
 */
async function lockCursor(tx: Prisma.TransactionClient): Promise<string | null> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CURSOR_KEY}))`;
  return readCursor(tx);
}

class DryRunRollback extends Error {}

/**
 * Full snapshot: applies every page in one transaction, deactivates linked users
 * missing from Menara, and stores the snapshot anchor as the change cursor.
 * shortcut: one transaction holds all pegawai (fine for a few thousand); page it if Menara grows past that.
 */
export async function runMenaraSnapshot({ dryRun }: { dryRun: boolean }): Promise<MenaraSyncSummary> {
  const summary = emptySummary('snapshot', dryRun, await readCursor());
  const records: MenaraPegawai[] = [];
  let afterId: string | undefined;
  let anchor: string | undefined;
  for (;;) {
    const page = await fetchSnapshotPage({ afterId, snapshotCursor: anchor });
    anchor ??= page.snapshotCursor;
    summary.pages += 1;
    records.push(...page.pegawai);
    if (!page.hasMore) break;
    afterId = page.nextAfterId ?? undefined;
  }

  // An empty roster means something is wrong in Menara, never that everyone left.
  if (records.length === 0) throw new MenaraSyncError('EMPTY_SNAPSHOT', 'Snapshot Menara kosong; tidak ada data yang diubah');

  try {
    await getPrisma().$transaction(async (tx) => {
      const current = await lockCursor(tx);
      if (current !== null && current !== summary.fromCursor && BigInt(current) > BigInt(anchor!)) {
        throw new MenaraSyncError('SNAPSHOT_SUPERSEDED', 'Sinkronisasi lain sudah menyimpan data yang lebih baru; jalankan ulang');
      }
      const seen = records.map((r) => r.id);
      // First, so that a number held by someone who left Menara is free for its new owner.
      await tx.menaraPegawai.updateMany({ where: { id: { notIn: seen }, deleted: false }, data: { deleted: true } });
      await applyAll(tx, records, summary);
      const gone = await tx.user.updateMany({
        where: { menaraPegawaiId: { not: null, notIn: seen }, isActive: true },
        data: { isActive: false, deactivatedByMenara: true },
      });
      summary.counts.deactivated += gone.count;
      if (dryRun) throw new DryRunRollback();
      await writeCursor(tx, anchor!);
    }, { timeout: 120_000, maxWait: 10_000 });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  if (!dryRun) summary.toCursor = anchor!;
  logger.info({ ...summary, skipped: summary.skipped.length }, 'menara snapshot finished');
  return summary;
}

export type MenaraAnomaly = {
  id: string;
  nip: string;
  namaLengkap: string;
  unitKerja: string | null;
  status: string;
  nomorHp: string | null;
  reason: 'missingPhone' | 'phoneConflict';
  conflictUserPhone: string | null;
  conflictMenaraPegawaiId: string | null;
};

export type MenaraAnomaliesResult = {
  anomalies: MenaraAnomaly[];
  counts: {
    missingPhone: number;
    phoneConflict: number;
  };
};

/**
 * Computes active Menara roster anomalies:
 * - `missingPhone`: active, non-deleted employee with missing or unnormalizable nomorHp.
 * - `phoneConflict`: active, non-deleted employee whose normalized phone is already linked
 *   to a different Menara employee in `users`.
 */
export async function listMenaraAnomalies(filterReason?: 'missingPhone' | 'phoneConflict'): Promise<MenaraAnomaliesResult> {
  const prisma = getPrisma();
  const [rosterRows, linkedUsers] = await Promise.all([
    prisma.menaraPegawai.findMany({
      where: { deleted: false, status: ACTIVE },
      orderBy: [{ namaLengkap: 'asc' }, { id: 'asc' }],
    }),
    prisma.user.findMany({
      where: { menaraPegawaiId: { not: null } },
      select: { phone: true, menaraPegawaiId: true },
    }),
  ]);

  const userByPhone = new Map(linkedUsers.map((u) => [u.phone, u]));
  const all: MenaraAnomaly[] = [];
  let missingPhone = 0;
  let phoneConflict = 0;

  for (const row of rosterRows) {
    const normalized = row.nomorHp ? normalizePhone(row.nomorHp) : null;
    if (!normalized) {
      missingPhone += 1;
      all.push({
        id: row.id,
        nip: row.nip,
        namaLengkap: row.namaLengkap,
        unitKerja: row.unitKerja,
        status: row.status,
        nomorHp: row.nomorHp,
        reason: 'missingPhone',
        conflictUserPhone: null,
        conflictMenaraPegawaiId: null,
      });
      continue;
    }
    const existing = userByPhone.get(normalized);
    if (existing && existing.menaraPegawaiId && existing.menaraPegawaiId !== row.id) {
      phoneConflict += 1;
      all.push({
        id: row.id,
        nip: row.nip,
        namaLengkap: row.namaLengkap,
        unitKerja: row.unitKerja,
        status: row.status,
        nomorHp: row.nomorHp,
        reason: 'phoneConflict',
        conflictUserPhone: existing.phone,
        conflictMenaraPegawaiId: existing.menaraPegawaiId,
      });
    }
  }

  const anomalies = filterReason ? all.filter((a) => a.reason === filterReason) : all;
  return {
    anomalies,
    counts: { missingPhone, phoneConflict },
  };
}

/** Incremental: applies change pages after the stored cursor, one transaction per page with its cursor. */
export async function runMenaraIncremental(): Promise<MenaraSyncSummary> {
  const from = await readCursor();
  if (from === null) throw new MenaraSyncError('INITIAL_SNAPSHOT_REQUIRED', 'Jalankan snapshot Menara terlebih dahulu');
  const summary = emptySummary('incremental', false, from);
  let cursor = from;
  for (;;) {
    const page = await fetchChanges(cursor);
    summary.pages += 1;
    const movedTo = await getPrisma().$transaction(async (tx) => {
      const current = await lockCursor(tx);
      if (current !== cursor) return current;
      await applyAll(tx, page.changes.map((c) => c.pegawai), summary);
      await writeCursor(tx, page.nextCursor);
      return undefined;
    }, { timeout: 60_000, maxWait: 10_000 });
    if (movedTo === null) throw new MenaraSyncError('INITIAL_SNAPSHOT_REQUIRED', 'Jalankan snapshot Menara terlebih dahulu');
    // Another run advanced the cursor: drop this page and continue from there.
    cursor = movedTo ?? page.nextCursor;
    summary.toCursor = cursor;
    if (movedTo === undefined && !page.hasMore) break;
  }
  const changed = summary.pages > 1 || summary.fromCursor !== summary.toCursor;
  if (changed) logger.info({ ...summary, skipped: summary.skipped.length }, 'menara incremental finished');
  return summary;
}

/** The sync an admin starts. Without a cursor there is nothing to continue from, so the first one is a snapshot. */
export async function syncMenaraNow(mode: MenaraSyncSummary['mode'], adminId: string): Promise<MenaraSyncSummary> {
  if (!isMenaraSyncConfigured()) throw new HttpError(400, 'menara_not_configured');
  let summary: MenaraSyncSummary;
  try {
    const needsSnapshot = mode === 'snapshot' || (await readCursor()) === null;
    summary = needsSnapshot ? await runMenaraSnapshot({ dryRun: false }) : await runMenaraIncremental();
  } catch (error) {
    if (error instanceof MenaraSyncError) throw new HttpError(502, 'menara_sync_failed', { code: error.code });
    throw error;
  }
  await writeAdminAudit({
    actorAdminId: adminId,
    action: 'menara_sync',
    targetType: 'menara',
    targetId: null,
    metadata: { mode: summary.mode, roster: summary.roster, counts: summary.counts },
  });
  return summary;
}
