import assert from 'node:assert/strict';
import { test } from 'vitest';
import { classifySendFailure } from '../../src/modules/whatsapp/send-failure';

test('classifies restriction, authentication, and proven capping failures', () => {
  assert.equal(classifySendFailure(463), 'restriction');
  assert.equal(classifySendFailure('463'), 'restriction');
  assert.equal(classifySendFailure(401), 'auth');
  assert.equal(classifySendFailure('401'), 'auth');
  assert.equal(classifySendFailure('loggedOut'), 'auth');
  assert.equal(classifySendFailure(475), 'unknown');
  assert.equal(classifySendFailure(475, { cappingProven: true }), 'capping');
});

test('leaves unrecognized send failures unknown', () => {
  assert.equal(classifySendFailure(undefined), 'unknown');
  assert.equal(classifySendFailure('some-other-error'), 'unknown');
});
