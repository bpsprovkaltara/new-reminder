import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import {
  computeFollowupDelayMinutes,
  isReminderDueOnDate,
  isValidMonthlyDayRule,
  isValidOnceDate,
  matchesAcknowledgement,
  renderReminderTemplate,
  resolveEffectiveReminderPolicy,
} from '../../src/services/reminder-schedule.service';
import type { ReminderDefinition } from '../../src/db/types';

function makeDef(overrides: Partial<ReminderDefinition> = {}): ReminderDefinition {
  return {
    id: 'rem_test',
    title: 'Laporan',
    time: '08:00',
    scheduleType: 'weekly',
    onceDate: null,
    monthlyDayRule: null,
    days: '[1,2,3,4,5]',
    messageTemplate: 'Halo {name}',
    target: 'all_active',
    maxFollowups: 3,
    respectHolidays: true,
    respectWorkingDays: true,
    respectMute: true,
    isActive: true,
    ...overrides,
  };
}

describe('reminder-schedule.service', () => {
  test('validates onceDate and monthlyDayRule', () => {
    assert.equal(isValidOnceDate('2026-02-28'), true);
    assert.equal(isValidOnceDate('2026-02-29'), false);
    assert.equal(isValidOnceDate('2026-13-01'), false);
    assert.equal(isValidMonthlyDayRule('1'), true);
    assert.equal(isValidMonthlyDayRule('31'), true);
    assert.equal(isValidMonthlyDayRule('0'), false);
    assert.equal(isValidMonthlyDayRule('32'), false);
    assert.equal(isValidMonthlyDayRule('first_workday'), true);
    assert.equal(isValidMonthlyDayRule('last_workday'), true);
    assert.equal(isValidMonthlyDayRule('second_workday'), false);
  });

  test('evaluates once, weekly, and monthly (numeric, first_workday, last_workday)', () => {
    const once = makeDef({ scheduleType: 'once', onceDate: '2026-05-10' });
    assert.equal(isReminderDueOnDate(once, '2026-05-10'), true);
    assert.equal(isReminderDueOnDate(once, '2026-05-11'), false);

    // 2026-05-01 is Friday. If 2026-05-01 is a holiday, first_workday is 2026-05-04 (Monday).
    const firstWd = makeDef({ scheduleType: 'monthly', monthlyDayRule: 'first_workday', respectHolidays: true });
    const mayHolidays = new Set(['2026-05-01']);
    assert.equal(isReminderDueOnDate(firstWd, '2026-05-01', mayHolidays), false);
    assert.equal(isReminderDueOnDate(firstWd, '2026-05-04', mayHolidays), true);

    // 2026-05-31 is Sunday, 2026-05-30 is Saturday -> last_workday is 2026-05-29 (Friday).
    const lastWd = makeDef({ scheduleType: 'monthly', monthlyDayRule: 'last_workday', respectHolidays: true });
    assert.equal(isReminderDueOnDate(lastWd, '2026-05-29', mayHolidays), true);
    assert.equal(isReminderDueOnDate(lastWd, '2026-05-28', mayHolidays), false);

    // If 2026-05-29 is also a holiday, last_workday shifts to 2026-05-28 (Thursday).
    const mayHolidays2 = new Set(['2026-05-01', '2026-05-29']);
    assert.equal(isReminderDueOnDate(lastWd, '2026-05-28', mayHolidays2), true);

    // Numeric monthly day
    const day15 = makeDef({ scheduleType: 'monthly', monthlyDayRule: '15' });
    assert.equal(isReminderDueOnDate(day15, '2026-05-15'), true);
    assert.equal(isReminderDueOnDate(day15, '2026-05-14'), false);
  });

  test('resolves effective reminder policy and enforces ackMode=none => 0 followups', () => {
    const oneWay = makeDef({ ackMode: 'none', followupStrategy: 'progressive', maxFollowups: 5 });
    const policy = resolveEffectiveReminderPolicy(oneWay, {});
    assert.equal(policy.ackMode, 'none');
    assert.equal(policy.followupStrategy, 'none');
    assert.equal(policy.maxFollowups, 0);

    const inherited = makeDef({ ackMode: null, followupStrategy: null, maxFollowups: 2 });
    const policy2 = resolveEffectiveReminderPolicy(inherited, {
      'schedules.defaultAckMode': 'keyword',
      'schedules.defaultAckKeywords': ['done'],
      'schedules.defaultFollowupStrategy': 'periodic',
      'schedules.defaultFollowupIntervalMinutes': 12,
    });
    assert.equal(policy2.ackMode, 'keyword');
    assert.deepEqual(policy2.ackKeywords, ['done']);
    assert.equal(policy2.followupStrategy, 'periodic');
    assert.equal(policy2.followupIntervalMinutes, 12);
    assert.equal(policy2.maxFollowups, 2);
  });

  test('computes followup delays and matches acknowledgements', () => {
    assert.equal(computeFollowupDelayMinutes('none', 0), null);
    assert.equal(computeFollowupDelayMinutes('periodic', 0, { intervalMinutes: 10 }), 10);
    assert.equal(computeFollowupDelayMinutes('periodic', 4, { intervalMinutes: 10 }), 10);
    assert.equal(computeFollowupDelayMinutes('progressive', 0, { intervals: [3, 9, 27] }), 3);
    assert.equal(computeFollowupDelayMinutes('progressive', 1, { intervals: [3, 9, 27] }), 9);
    assert.equal(computeFollowupDelayMinutes('progressive', 5, { intervals: [3, 9, 27] }), 27);

    assert.equal(matchesAcknowledgement('siap 👍', 'any_reply'), true);
    assert.equal(matchesAcknowledgement('#cuti', 'any_reply'), false);
    assert.equal(matchesAcknowledgement('SUDAH', 'keyword', ['sudah', 'ok']), true);
    assert.equal(matchesAcknowledgement('belum', 'keyword', ['sudah', 'ok']), false);
    assert.equal(matchesAcknowledgement('ok', 'none'), false);

    assert.equal(
      renderReminderTemplate('Halo *{name}*, *{title}* ({type}) [{count}/{max}] {time}', {
        name: 'Budi',
        title: 'Laporan',
        count: 1,
        max: 3,
        time: '09:00',
      }),
      'Halo *Budi*, *Laporan* (Laporan) [1/3] 09:00',
    );
  });
});
