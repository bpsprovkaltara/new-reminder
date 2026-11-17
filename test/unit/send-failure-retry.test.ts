import assert from 'node:assert/strict';
import { afterEach, test } from 'vitest';
import { sendMessage, setSendMessageOverride } from '../../src/modules/whatsapp/outbound';
import { waState } from '../../src/modules/whatsapp/state';

const originalSock = waState.sock;
const originalReady = waState.isReady;

afterEach(() => {
  setSendMessageOverride(null);
  waState.sock = originalSock;
  waState.isReady = originalReady;
});

test('sendMessage stops immediately on a non-retryable status code', async () => {
  let calls = 0;
  waState.isReady = true;
  waState.sock = {
    sendMessage: async () => {
      calls += 1;
      throw { output: { statusCode: 401 } };
    },
  } as never;

  const result = await sendMessage('6281234567890', 'hi');
  assert.equal(result, null);
  assert.equal(calls, 1, 'auth failures must not be retried');
});

test('sendMessage keeps retrying a plain network error up to the configured max', async () => {
  let calls = 0;
  waState.isReady = true;
  waState.sock = {
    sendMessage: async () => {
      calls += 1;
      throw new Error('socket hang up');
    },
  } as never;

  const result = await sendMessage('6281234567890', 'hi');
  assert.equal(result, null);
  assert.ok(calls >= 2, 'unclassified network errors must still retry');
});
