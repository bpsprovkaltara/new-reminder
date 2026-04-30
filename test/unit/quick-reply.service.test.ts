import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQuickReplyBody } from '../../src/services/quick-reply.service';

test('parseQuickReplyBody maps 1-4', () => {
  assert.equal(parseQuickReplyBody('1'), 'done');
  assert.equal(parseQuickReplyBody(' 2 '), 'snooze');
  assert.equal(parseQuickReplyBody('3'), 'leave');
  assert.equal(parseQuickReplyBody('4'), 'travel');
  assert.equal(parseQuickReplyBody('5'), null);
});
