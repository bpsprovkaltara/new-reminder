import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFollowupMessage, pickFollowupTemplate } from '../src/services/followup-message.service';
import type { AutoResendRecord } from '../src/db/types';

describe('followup-message.service', () => {
  test('pickFollowupTemplate tiers', () => {
    assert.ok(pickFollowupTemplate(1).length > 0);
    assert.ok(pickFollowupTemplate(3).length > 0);
    assert.ok(pickFollowupTemplate(9).length > 0);
  });

  test('buildFollowupMessage substitutes placeholders', () => {
    const row: AutoResendRecord = {
      phone: '6281',
      date: '2026-04-30',
      reminder_id: 'absen_pagi',
      followup_count: 0,
      max_followups: 3,
      next_run_at: '',
      name: 'Budi',
      reminder_title: 'Pagi',
    };
    const text = buildFollowupMessage(row);
    assert.ok(text.includes('1'));
    assert.ok(text.includes('3'));
    assert.ok(text.includes('Budi'));
  });
});
