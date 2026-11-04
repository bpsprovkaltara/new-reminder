import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { userHasWorkingDay } from '../../src/services/reminder-eligibility.service';
import type { UserRow } from '../../src/db/types';

describe('reminder-eligibility.service', () => {
  test('userHasWorkingDay parses hari_kerja json', () => {
    const user: UserRow = {
      phone: '6281000',
      name: 'T',
      role: 'user',
      is_active: true,
      hari_kerja: '[1,2,3,4,5]',
    };
    assert.equal(userHasWorkingDay(user, 1), true);
    assert.equal(userHasWorkingDay(user, 0), false);
  });

  test('userHasWorkingDay falls back when json invalid', () => {
    const user: UserRow = {
      phone: '6281001',
      name: 'T',
      role: 'user',
      is_active: true,
      hari_kerja: 'not-json',
    };
    assert.equal(typeof userHasWorkingDay(user, 1), 'boolean');
  });
});
