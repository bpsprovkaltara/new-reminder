import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  mapAuditLogOut,
  mapDeliveryFailureOut,
  mapDeliveryOut,
  mapNotificationOut,
  mapReminderOut,
  mapTeamMemberOut,
  mapTeamOut,
  mapUserOut,
  normalizeTarget,
} from '../../src/web/mappers';

test('mapUserOut returns camelCase fields and numeric hariKerja', () => {
  const result = mapUserOut({
    phone: '6281',
    name: 'Budi',
    role: 'user',
    isActive: true,
    reminderPagi: '07:25',
    reminderSore: '16:05',
    hariKerja: '[1,2,5]',
    maxFollowups: 2,
  });

  assert.deepEqual(result, {
    phone: '6281',
    name: 'Budi',
    role: 'user',
    isActive: true,
    reminderPagi: '07:25',
    reminderSore: '16:05',
    hariKerja: [1, 2, 5],
    maxFollowups: 2,
  });
});

test('mapReminderOut returns numeric days and camelCase reminder fields', () => {
  const result = mapReminderOut({
    id: 'pagi',
    title: 'Pagi',
    time: '07:25',
    days: '[1,2,3]',
    messageTemplate: 'Halo {name}',
    target: 'all_active',
    teamId: null,
    maxFollowups: 1,
    isActive: true,
  });

  assert.equal(result.messageTemplate, 'Halo {name}');
  assert.deepEqual(result.days, [1, 2, 3]);
  assert.equal(result.teamId, null);
});

test('mapDeliveryOut serializes date fields without exposing Prisma Date objects', () => {
  const result = mapDeliveryOut({
    id: 'd1',
    phone: '6281',
    date: '2026-08-14',
    reminderId: 'pagi',
    kind: 'INITIAL',
    followupSeq: null,
    slotTime: '07:25',
    status: 'SENT',
    bullJobId: null,
    lastError: null,
    skipReason: null,
    sentAt: new Date('2026-08-14T00:00:00.000Z'),
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
    updatedAt: new Date('2026-08-14T00:01:00.000Z'),
  });

  assert.equal(result.sentAt, '2026-08-14T00:00:00.000Z');
  assert.equal(result.createdAt, '2026-08-14T00:00:00.000Z');
  assert.equal(result.updatedAt, '2026-08-14T00:01:00.000Z');
});

test('mapAuditLogOut serializes createdAt to ISO and strips upstream additions', () => {
  const result = mapAuditLogOut({
    id: 'audit-1',
    actorAdminId: 'admin-1',
    actorApiKeyId: null,
    action: 'reminder_soft_delete',
    targetType: 'reminder',
    targetId: 'r-deleted',
    metadata: { reason: 'cleanup' },
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
  });

  assert.equal(result.id, 'audit-1');
  assert.equal(result.actorAdminId, 'admin-1');
  assert.equal(result.actorApiKeyId, null);
  assert.equal(result.action, 'reminder_soft_delete');
  assert.equal(result.targetType, 'reminder');
  assert.equal(result.targetId, 'r-deleted');
  assert.deepEqual(result.metadata, { reason: 'cleanup' });
  assert.equal(result.createdAt, '2026-08-14T00:00:00.000Z');

  // Defensive: the mapper must only emit declared AuditLog DTO keys; any
  // upstream column added later would otherwise leak through the wire.
  const allowedKeys = new Set([
    'id',
    'actorAdminId',
    'actorApiKeyId',
    'action',
    'targetType',
    'targetId',
    'metadata',
    'createdAt',
  ]);
  for (const key of Object.keys(result)) {
    assert.ok(allowedKeys.has(key), `unexpected key emitted by mapAuditLogOut: ${key}`);
  }
});

test('mapAuditLogOut coerces non-object metadata to {}', () => {
  const result = mapAuditLogOut({
    id: 'audit-2',
    actorAdminId: null,
    actorApiKeyId: 'key-1',
    action: 'team_upsert',
    targetType: 'team',
    targetId: 't1',
    metadata: null,
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
  });
  assert.deepEqual(result.metadata, {});
});

test('mapAuditLogOut coerces array metadata and string createdAt', () => {
  const result = mapAuditLogOut({
    id: 'audit-3',
    actorAdminId: null,
    actorApiKeyId: null,
    action: 'noop',
    targetType: 'x',
    targetId: null,
    metadata: ['not-object'],
    createdAt: '2026-08-14T00:00:00.000Z' as unknown as Date,
  });
  assert.deepEqual(result.metadata, {});
  assert.equal(result.createdAt, '2026-08-14T00:00:00.000Z');
});

test('mapUserOut fills default reminder times, hariKerja, and maxFollowups', () => {
  const result = mapUserOut({
    phone: '6281',
    name: 'Budi',
    role: 'user',
    isActive: true,
  });
  assert.equal(result.reminderPagi, '07:25');
  assert.equal(result.reminderSore, '16:05');
  assert.deepEqual(result.hariKerja, []);
  assert.equal(result.maxFollowups, 1);
});

test('mapReminderOut falls back to all_active and empty days for invalid JSON', () => {
  const result = mapReminderOut({
    id: 'x',
    title: 'X',
    time: '08:00',
    days: 'not-json',
    messageTemplate: 'hi',
    target: 'nope',
    teamId: undefined,
    maxFollowups: 1,
    isActive: true,
  });
  assert.equal(result.target, 'all_active');
  assert.equal(result.teamId, null);
  assert.deepEqual(result.days, []);
});

test('mapReminderOut maps non-array JSON days to empty', () => {
  const result = mapReminderOut({
    id: 'x',
    title: 'X',
    time: '08:00',
    days: '{"a":1}',
    messageTemplate: 'hi',
    target: 'custom',
    teamId: 't1',
    maxFollowups: 2,
    isActive: false,
  });
  assert.deepEqual(result.days, []);
  assert.equal(result.target, 'custom');
});

test('normalizeTarget accepts the three targets and rejects others', () => {
  assert.equal(normalizeTarget('all_active'), 'all_active');
  assert.equal(normalizeTarget('team'), 'team');
  assert.equal(normalizeTarget('custom'), 'custom');
  assert.equal(normalizeTarget('other'), null);
  assert.equal(normalizeTarget(undefined), null);
});

test('mapTeamOut and mapTeamMemberOut preserve fields and default name', () => {
  assert.deepEqual(mapTeamOut({ id: 't1', name: 'Tim', memberCount: 2 }), {
    id: 't1',
    name: 'Tim',
    memberCount: 2,
  });
  assert.equal(mapTeamMemberOut({ teamId: 't1', phone: '6281', name: 'A' }).name, 'A');
  assert.equal(mapTeamMemberOut({ teamId: 't1', phone: '6281' }).name, '');
});

test('mapDeliveryOut serializes null sentAt', () => {
  const result = mapDeliveryOut({
    id: 'd2',
    phone: '6281',
    date: '2026-08-14',
    reminderId: 'pagi',
    kind: 'FOLLOWUP',
    followupSeq: 1,
    slotTime: '07:30',
    status: 'QUEUED',
    bullJobId: 'job-1',
    lastError: null,
    skipReason: null,
    sentAt: null,
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
    updatedAt: new Date('2026-08-14T00:01:00.000Z'),
  });
  assert.equal(result.sentAt, null);
});

test('mapDeliveryFailureOut serializes updatedAt', () => {
  const result = mapDeliveryFailureOut({
    id: 'f1',
    phone: '6281',
    date: '2026-08-14',
    reminderId: 'pagi',
    status: 'FAILED',
    lastError: 'boom',
    skipReason: null,
    updatedAt: new Date('2026-08-14T00:02:00.000Z'),
  });
  assert.equal(result.updatedAt, '2026-08-14T00:02:00.000Z');
  assert.equal(result.lastError, 'boom');
});

test('mapNotificationOut serializes nullable dates', () => {
  const withDates = mapNotificationOut({
    id: 'n1',
    phone: '6281',
    message: 'hi',
    status: 'SENT',
    lastError: null,
    sentAt: new Date('2026-08-14T00:00:00.000Z'),
    idempotencyKey: 'k',
    callbackUrl: 'https://example.com',
    callbackStatus: 'delivered',
    callbackAttempts: 1,
    callbackedAt: new Date('2026-08-14T00:01:00.000Z'),
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
    updatedAt: new Date('2026-08-14T00:01:00.000Z'),
  });
  assert.equal(withDates.sentAt, '2026-08-14T00:00:00.000Z');
  assert.equal(withDates.callbackedAt, '2026-08-14T00:01:00.000Z');

  const empty = mapNotificationOut({
    id: 'n2',
    phone: '6281',
    message: 'hi',
    status: 'QUEUED',
    lastError: null,
    sentAt: null,
    idempotencyKey: null,
    callbackUrl: null,
    callbackStatus: null,
    callbackAttempts: 0,
    callbackedAt: null,
    createdAt: new Date('2026-08-14T00:00:00.000Z'),
    updatedAt: new Date('2026-08-14T00:00:00.000Z'),
  });
  assert.equal(empty.sentAt, null);
  assert.equal(empty.callbackedAt, null);
});
