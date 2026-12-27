import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, test } from 'vitest';
import assert from 'node:assert/strict';

// HTTP contract (#100): a database column the API does not declare never
// reaches a client. Rows that Prisma finds get an extra column here, as if a
// migration had just added one; responses must keep their exact fields.
import { getPrisma } from '../../src/infra/prisma';
import { getCurrentDate } from '../../src/config/time';
import { blockReachOut, clearReachOut } from '../../src/infra/reachout-suppression';
import { uniquePhone } from './support/real-deps';
import { createCredentials, startWebApp, type Credentials, type WebApp } from './support/web-app';

const LEAK = 'kolom-baru-rahasia';
const HOLIDAY = '2098-01-02';
const run = randomUUID();
const orgId = `http-contract-org-${run}`;
const personalId = `http-contract-personal-${run}`;
const phone = uniquePhone();

const MODELS = [
  'adminAuditLog', 'adminUser', 'apiKey', 'holiday', 'leaveRequest', 'menaraPegawai',
  'notification', 'reminderDefinition', 'reminderDelivery', 'reminderParticipant', 'user',
] as const;
const READS = ['findFirst', 'findMany', 'findUnique'] as const;

let app: WebApp;
let who: Credentials;
let notificationId: string;

/** Adds the undeclared column to every row the MODELS return from a READS method from now on. */
function addUndeclaredColumn(): void {
  const leak = <T>(row: T): T => (row && typeof row === 'object' ? { ...row, undeclaredColumn: LEAK } : row);
  const prisma = getPrisma() as unknown as Record<string, Record<string, (args?: unknown) => Promise<unknown>>>;
  for (const model of MODELS) {
    const delegate = prisma[model]!;
    for (const method of READS) {
      const original = delegate[method]!.bind(delegate);
      delegate[method] = async (args) => {
        const result = await original(args);
        return Array.isArray(result) ? result.map(leak) : leak(result);
      };
    }
  }
}

beforeAll(async () => {
  app = await startWebApp();
  who = await createCredentials(app);
  const prisma = getPrisma();
  await prisma.user.create({ data: { phone, name: 'Kontrak HTTP' } });
  const reminder = { title: 'Rapat', time: '08:00', messageTemplate: 'Halo' };
  await prisma.reminderDefinition.create({ data: { ...reminder, id: orgId, target: 'custom' } });
  await prisma.reminderDefinition.create({ data: { ...reminder, id: personalId, scope: 'personal', ownerPhone: phone } });
  await prisma.reminderCompletion.create({
    data: { phone, date: getCurrentDate(), reminderId: orgId, confirmedAt: '08:01', method: 'reply' },
  });
  await prisma.menaraPegawai.create({ data: { id: run, nip: '0', namaLengkap: 'Kontrak HTTP', status: 'AKTIF' } });
  await blockReachOut(phone, 60_000);
  await prisma.reminderParticipant.create({ data: { reminderId: orgId, phone } });
  await prisma.reminderDelivery.create({
    data: {
      phone, date: getCurrentDate(), reminderId: orgId, kind: 'INITIAL', slotTime: '08:00', status: 'FAILED',
      waMessageId: 'WA-INTERNAL-ID', // a real column that the API has never declared
    },
  });
  ({ id: notificationId } = await prisma.notification.create({ data: { phone, message: 'x', status: 'FAILED' } }));
  await prisma.leaveRequest.create({
    data: { phone, startDate: '2098-02-01', endDate: '2098-02-02', reason: 'Cuti', status: 'approved' },
  });
  await prisma.holiday.create({ data: { date: HOLIDAY, name: 'Libur' } });
  await prisma.adminAuditLog.create({ data: { actorAdminId: who.admin.id, action: 'login', targetType: 'admin' } });
  addUndeclaredColumn();
});

afterAll(async () => {
  const prisma = getPrisma();
  await prisma.reminderDefinition.deleteMany({ where: { id: { in: [orgId, personalId] } } });
  await prisma.user.deleteMany({ where: { phone } }); // cascades to deliveries, notifications and leaves
  await prisma.holiday.deleteMany({ where: { date: HOLIDAY } });
  await prisma.menaraPegawai.deleteMany({ where: { id: run } });
  await clearReachOut(phone);
  await who?.remove();
  await app.close();
});

const REMINDER = [
  'ackKeywords', 'ackMode', 'autoPausedAt', 'botId', 'botName', 'confirmedTemplate', 'days', 'followupIntervalMinutes', 'followupIntervals',
  'followupStrategy', 'followupTemplate', 'id', 'isActive', 'maxFollowups', 'messageTemplate', 'monthlyDayRule', 'onceDate',
  'ownerPhone', 'respectHolidays', 'respectMute', 'respectWorkingDays', 'scheduleType', 'scope', 'target', 'time', 'title',
  'unansweredStreak',
];
const NOTIFICATION = [
  'callbackAttempts', 'callbackStatus', 'callbackUrl', 'callbackedAt', 'createdAt', 'id', 'idempotencyKey', 'lastError',
  'message', 'phone', 'sentAt', 'status', 'topic', 'updatedAt',
];

const OVERVIEW = [
  'activeReminders', 'blastStats', 'date', 'deliveryCounts', 'inactiveReminderCount', 'ops', 'recentFailures', 'stats',
  'totalReminders',
];
const LEAVE = ['endDate', 'id', 'phone', 'reason', 'source', 'startDate', 'status'];

type Case = [url: string, top: string[], row: (body: any) => any, fields: string[]];

describe('responses carry exactly their declared fields', () => {
  test.each<Case>([
    ['/api/v1/analytics/completions', ['byReminder', 'completed', 'completionRate', 'date', 'sent'], (b) => b.byReminder.find((r: any) => r.reminderId === orgId), ['completions', 'reminderId', 'title']],
    ['/api/v1/api-keys', ['keys'], (b) => b.keys[0], ['appCode', 'appLabel', 'botId', 'botName', 'createdAt', 'defaultCallbackUrl', 'hasWebhookSecret', 'id', 'keyPrefix', 'name', 'scopes', 'webhookSecretUpdatedAt']],
    ['/api/v1/audit-logs', ['logs'], (b) => b.logs[0], ['action', 'actorAdminId', 'actorApiKeyId', 'createdAt', 'id', 'metadata', 'targetId', 'targetType']],
    ['/api/v1/auth/me', ['email', 'id', 'kind'], (b) => b, ['email', 'id', 'kind']],
    [`/api/v1/deliveries?phone=${phone}`, ['items', 'nextCursor'], (b) => b.items[0], ['botId', 'botName', 'bullJobId', 'createdAt', 'date', 'followupSeq', 'id', 'kind', 'lastError', 'phone', 'reminderId', 'sentAt', 'skipReason', 'slotTime', 'status', 'updatedAt']],
    [`/api/v1/holidays?year=${HOLIDAY.slice(0, 4)}`, ['counts', 'holidays'], (b) => b.holidays[0], ['date', 'name']],
    [`/api/v1/leaves?phone=${phone}`, ['leaves'], (b) => b.leaves[0], LEAVE],
    ['/api/v1/leaves', ['leaves'], (b) => b.leaves[0], LEAVE],
    [`/api/v1/notifications?phone=${phone}`, ['items', 'nextCursor'], (b) => b.items[0], NOTIFICATION],
    ['/api/v1/notifications/:id', ['notification'], (b) => b.notification, NOTIFICATION],
    ['/api/v1/ops/queues', ['notificationStatusCountsToday', 'queues', 'recentNotificationFailures'], (b) => b.recentNotificationFailures.find((f: any) => f.phone === phone), ['callbackAttempts', 'callbackStatus', 'id', 'lastError', 'phone', 'status', 'updatedAt']],
    ['/api/v1/overview', OVERVIEW, (b) => b.recentFailures.find((f: any) => f.phone === phone), ['date', 'id', 'lastError', 'phone', 'reminderId', 'skipReason', 'status', 'updatedAt']],
    ['/api/v1/overview', OVERVIEW, (b) => b.activeReminders.find((r: any) => r.id === orgId), ['id', 'target', 'time', 'title']],
    ['/api/v1/overview', OVERVIEW, (b) => b.stats, ['activeUsers', 'completionSummary', 'onLeaveToday', 'totalUsers']],
    ['/api/v1/overview', OVERVIEW, (b) => b.stats.completionSummary.find((r: any) => r.reminderId === orgId), ['count', 'reminderId', 'title']],
    ['/api/v1/ops/reachout-blocks', ['blocks'], (b) => b.blocks.find((r: any) => r.phone === phone), ['expiresAt', 'phone', 'ttlMs']],
    ['/api/v1/reminders', ['reminders'], (b) => b.reminders.find((r: any) => r.id === orgId), [...REMINDER, 'ownerName', 'participantCount']],
    [`/api/v1/reminders/${personalId}`, ['participants', 'reminder'], (b) => b.reminder, [...REMINDER, 'deliverySummary', 'ownerName']],
    [`/api/v1/reminders/${orgId}/participants`, ['phones'], (b) => b, ['phones']],
    ['/api/v1/schedule/today', ['date', 'reminders'], (b) => b.reminders.find((r: any) => r.id === orgId), REMINDER],
    ['/api/v1/settings', ['secrets', 'settings', 'status'], (b) => b.status, ['menaraSyncConfigured']],
    ['/api/v1/status', ['adminPhone', 'pairing', 'reconnectAttempts', 'whatsapp'], (b) => b.pairing, ['code', 'enabled', 'generatedAt', 'phone']],
    [`/api/v1/users?q=${phone}`, ['users'], (b) => b.users[0], ['contactTrust', 'hariKerja', 'isActive', 'maxFollowups', 'menaraPegawaiId', 'name', 'phone', 'reminderPagi', 'reminderSore', 'role', 'verifiedAt']],
    ['/api/v1/users/menara-anomalies', ['anomalies', 'counts'], (b) => b.anomalies.find((r: any) => r.id === run), ['conflictMenaraPegawaiId', 'conflictUserPhone', 'id', 'namaLengkap', 'nip', 'nomorHp', 'reason', 'status', 'unitKerja']],
    ['/api/v1/users/menara-pending-invite-count', ['count'], (b) => b, ['count']],
  ])('%s', async (url, top, row, fields) => {
    const res = await app.inject({ url: url.replace(':id', notificationId), cookies: who.admin.cookies });
    assert.equal(res.statusCode, 200, res.body);
    const body = res.json();
    assert.deepEqual(Object.keys(body).sort(), [...top].sort());
    assert.ok(row(body), 'the seeded row is missing, so this proves nothing');
    assert.deepEqual(Object.keys(row(body)).sort(), [...fields].sort());
    assert.ok(!res.body.includes(LEAK), 'an undeclared column reached the client');
    assert.ok(!res.body.includes('WA-INTERNAL-ID'), 'waMessageId reached the client');
  });

  test('PATCH /api/v1/settings', async () => {
    const res = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { settings: {} },
      ...who.admin.write,
    });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(Object.keys(res.json()).sort(), ['changedKeys', 'secrets', 'settings', 'status']);
  });
});
