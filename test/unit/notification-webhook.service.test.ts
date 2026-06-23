import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildNotificationWebhookPayload,
  isValidCallbackUrl,
  signNotificationWebhookBody,
} from '../../src/services/notification-webhook.service';

test('buildNotificationWebhookPayload maps status to event', () => {
  const sent = buildNotificationWebhookPayload({
    id: 'n1',
    phone: '6281234567890',
    status: 'SENT',
    sentAt: new Date('2026-06-20T04:00:00.000Z'),
  });
  assert.equal(sent.event, 'notification.sent');
  assert.equal(sent.sentAt, '2026-06-20T04:00:00.000Z');
  assert.equal(sent.error, null);

  const failed = buildNotificationWebhookPayload({
    id: 'n2',
    phone: '6281234567890',
    status: 'FAILED',
    error: 'WhatsApp send failed',
  });
  assert.equal(failed.event, 'notification.failed');
  assert.equal(failed.error, 'WhatsApp send failed');

  const expired = buildNotificationWebhookPayload({
    id: 'n3',
    phone: '6281234567890',
    status: 'EXPIRED',
    error: 'sla_expired',
  });
  assert.equal(expired.event, 'notification.expired');
});

test('signNotificationWebhookBody produces stable HMAC signature', () => {
  const body = JSON.stringify({ id: 'abc', status: 'SENT' });
  const sig1 = signNotificationWebhookBody(body, 'test-secret');
  const sig2 = signNotificationWebhookBody(body, 'test-secret');
  assert.equal(sig1, sig2);
  assert.match(sig1, /^sha256=[a-f0-9]{64}$/);
  assert.notEqual(signNotificationWebhookBody(body, 'other-secret'), sig1);
});

test('isValidCallbackUrl accepts http(s) only', () => {
  assert.equal(isValidCallbackUrl('https://example.com/hook'), true);
  assert.equal(isValidCallbackUrl('http://127.0.0.1:8080/callback'), true);
  assert.equal(isValidCallbackUrl('ftp://example.com/hook'), false);
  assert.equal(isValidCallbackUrl('not-a-url'), false);
});
