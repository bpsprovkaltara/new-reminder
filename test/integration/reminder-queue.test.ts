import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

// Audit C2: integration coverage for the reminder worker — the most critical
// path in the system (SLA expiry, suppression skips, SENT transitions,
// Fibonacci follow-up scheduling). The WhatsApp transport is stubbed via the
// sendMessage override seam; Redis and Prisma access are mocked at the
// repository boundary so no database is needed.
process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
process.env.THROTTLE_MIN_MS = '0';
process.env.THROTTLE_JITTER_MS = '0';
process.env.OUTBOUND_MIN_DELAY_MS = '0';

import type { Job } from 'bullmq';
import { getPrisma } from '../../src/infra/prisma';
import { closeRedis } from '../../src/infra/redis';
import { closeReminderQueue, _test as queueTest, type ReminderJobPayload } from '../../src/queues/reminder-queue';
import { _test as waTest } from '../../src/modules/whatsapp';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';

const PHONE = '628120000001';
const FUTURE = Date.now() + 10 * 60_000;
const PAST = Date.now() - 60_000;

function fakeJob(data: ReminderJobPayload): Job<ReminderJobPayload> {
  return { id: 'job-test-1', data } as unknown as Job<ReminderJobPayload>;
}

const initialPayload: ReminderJobPayload = {
  kind: 'initial',
  phone: PHONE,
  reminderId: 'absen_pagi',
  name: 'Budi',
  maxFollowups: 3,
  date: '2026-08-22',
  expiresAtMs: FUTURE,
  deliveryId: 'delivery-1',
};

type StatusUpdate = { id: string; status?: string; skipReason?: string | null; sentAt?: unknown };

let statusUpdates: StatusUpdate[] = [];
const autoResendUpserts: Array<Record<string, unknown>> = [];

before(() => {
  waTest.setIsReady(true);
  waTest.setSendMessageOverride(async () => ({ key: { id: 'wa-msg-1' } }));

  const prisma = getPrisma() as unknown as Record<string, any>;

  prisma.reminderDelivery = {
    ...prisma.reminderDelivery,
    create: async () => ({ id: 'delivery-1' }),
    update: async ({ where, data }: { where: { id: string }; data: StatusUpdate }) => {
      statusUpdates.push({ id: where.id, ...data });
      return {};
    },
    // Final-status guard: the job reads the status first, outcomes are guarded updateMany writes.
    findUnique: async () => ({ status: 'QUEUED' }),
    updateMany: async ({ where, data }: { where: { id: string }; data: StatusUpdate }) => {
      statusUpdates.push({ id: where.id, ...data });
      return { count: 1 };
    },
  };
  prisma.reminderDefinition = {
    ...prisma.reminderDefinition,
    findMany: async () => [
      { id: 'absen_pagi', title: 'Absen Pagi', messageTemplate: 'Hai {name}', days: '[1,2,3,4,5]', time: '07:00', target: 'all_active', maxFollowups: 3 },
    ],
  };
  prisma.leaveRequest = {
    ...prisma.leaveRequest,
    findMany: async () => [],
  };
  prisma.reminderCompletion = {
    ...prisma.reminderCompletion,
    findUnique: async () => null,
  };
  // findCompletion falls back to the legacy attendance log when the modern
  // table misses — must be mocked too or a real DB connection is attempted.
  prisma.attendanceLog = {
    ...prisma.attendanceLog,
    findUnique: async () => null,
  };
  prisma.autoResendState = {
    ...prisma.autoResendState,
    upsert: async ({ create, update }: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
      autoResendUpserts.push({ ...create, ...update });
      return {};
    },
    deleteMany: async () => ({ count: 1 }),
  };
});

after(async () => {
  waTest.setSendMessageOverride(null);
  await clearReachOut(PHONE);
  await closeReminderQueue();
  await closeRedis();
});

async function run(payload: ReminderJobPayload): Promise<void> {
  await queueTest.processReminderJob(fakeJob(payload));
}

test('job melewati SLA → EXPIRED tanpa dikirim', async () => {
  statusUpdates = [];
  let sendCalls = 0;
  waTest.setSendMessageOverride(async () => {
    sendCalls += 1;
    return { key: { id: 'x' } };
  });

  await run({ ...initialPayload, expiresAtMs: PAST });

  assert.equal(sendCalls, 0, 'tidak boleh mengirim telat');
  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'EXPIRED');
  assert.equal(last.skipReason, 'sla_expired');
});

test('phone terblokir ack 463 → SKIPPED reachout_restricted', async () => {
  statusUpdates = [];
  await blockReachOut(PHONE, 60_000);

  await run(initialPayload);

  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'SKIPPED');
  assert.equal(last.skipReason, 'reachout_restricted');
  await clearReachOut(PHONE);
});

test('user sedang cuti → SKIPPED on_leave', async () => {
  statusUpdates = [];
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.leaveRequest.findMany = async () => [{ id: 'leave-1' }];

  await run(initialPayload);

  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'SKIPPED');
  assert.equal(last.skipReason, 'on_leave');
  prisma.leaveRequest.findMany = async () => [];
});

test('sudah absen → SKIPPED already_completed', async () => {
  statusUpdates = [];
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.reminderCompletion.findUnique = async () => ({
    phone: PHONE,
    date: '2026-08-22',
    reminderId: 'absen_pagi',
  });

  await run(initialPayload);

  const last = statusUpdates.at(-1)!;
  assert.equal(last.status, 'SKIPPED');
  assert.equal(last.skipReason, 'already_completed');
  prisma.reminderCompletion.findUnique = async () => null;
});

test('kirim sukses → SENT dan follow-up pertama dijadwalkan +5 menit (Fibonacci)', async () => {
  statusUpdates = [];
  autoResendUpserts.length = 0;
  const before = Date.now();

  await run(initialPayload);

  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
  assert.equal(autoResendUpserts.length, 1);
  const nextRunAt = new Date(autoResendUpserts[0]!.nextRunAt as string).getTime();
  // getCurrentDateTimeIso() truncates to the minute, so allow ±90s.
  const drift = Math.abs(nextRunAt - (before + 5 * 60_000));
  assert.ok(drift < 90_000, `nextRunAt harus ±now+5 menit, drift=${drift}ms`);
  assert.equal(autoResendUpserts[0]!.followupCount, 0);
});

test('follow-up sukses pada seq ke-3 → interval Fibonacci berikutnya 21 menit', async () => {
  statusUpdates = [];
  autoResendUpserts.length = 0;
  const before = Date.now();

  await run({
    kind: 'followup',
    phone: PHONE,
    reminderId: 'absen_pagi',
    date: '2026-08-22',
    idempotencyKey: `${PHONE}|2026-08-22|absen_pagi|3`,
    message: 'ingatan ke-3',
    expiresAtMs: FUTURE,
    maxFollowups: 8,
    name: 'Budi',
    reminderTitle: 'Absen Pagi',
    prevFollowupCount: 2,
    deliveryId: 'delivery-1',
  });

  assert.equal(statusUpdates.at(-1)!.status, 'SENT');
  assert.equal(autoResendUpserts.length, 1);
  // FIBONACCI_INTERVALS = [5,8,13,21,...]; nextCount=3 -> intervals[3] = 21.
  assert.equal(autoResendUpserts[0]!.followupCount, 3);
  const nextRunAt = new Date(autoResendUpserts[0]!.nextRunAt as string).getTime();
  const drift = Math.abs(nextRunAt - (before + 21 * 60_000));
  assert.ok(drift < 90_000, `nextRunAt harus ±now+21 menit, drift=${drift}ms`);
});

test('kegagalan transport → FAILED dan error dilempar untuk retry BullMQ', async () => {
  statusUpdates = [];
  waTest.setSendMessageOverride(async () => {
    throw new Error('transport down');
  });

  await assert.rejects(
    () => run(initialPayload),
    /transport down/,
  );

  const failed = statusUpdates.filter((u) => u.id === 'delivery-1').at(-1)!;
  assert.equal(failed.status, 'FAILED');
});
