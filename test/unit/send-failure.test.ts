import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  classifySendFailure,
  extractSendFailureStatusCode,
  isRetryableSendFailure,
} from '../../src/modules/whatsapp/send-failure';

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

test('only stops retrying for classes known not to be worth retrying', () => {
  assert.equal(isRetryableSendFailure('restriction'), false);
  assert.equal(isRetryableSendFailure('auth'), false);
  assert.equal(isRetryableSendFailure('window_closed'), false);
  assert.equal(isRetryableSendFailure('fatal'), false);
  assert.equal(isRetryableSendFailure('capping'), false);
  // Plain network blips (timeout, socket closed) classify as unknown and
  // must keep retrying — the taxonomy must not regress existing resilience.
  assert.equal(isRetryableSendFailure('unknown'), true);
  assert.equal(isRetryableSendFailure('transient'), true);
});

test('extracts a Boom-style status code and ignores plain errors', () => {
  assert.equal(extractSendFailureStatusCode({ output: { statusCode: 401 } }), 401);
  assert.equal(extractSendFailureStatusCode(new Error('timeout')), undefined);
  assert.equal(extractSendFailureStatusCode(undefined), undefined);
});
