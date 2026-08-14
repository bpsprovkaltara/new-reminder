import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mapDeliveryOut,
  mapReminderOut,
  mapUserOut,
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
