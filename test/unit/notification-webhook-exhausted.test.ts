import { test } from 'vitest';
import assert from 'node:assert/strict';
import { shouldCountWebhookExhausted } from '../../src/queues/notification-queue';

test('webhook exhaustion is counted only after the final configured attempt', () => {
  assert.equal(shouldCountWebhookExhausted(1, 3), false);
  assert.equal(shouldCountWebhookExhausted(2, 3), false);
  assert.equal(shouldCountWebhookExhausted(3, 3), true);
  assert.equal(shouldCountWebhookExhausted(4, 3), true);
});
