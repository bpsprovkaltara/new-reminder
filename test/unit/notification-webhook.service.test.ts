import { test, onTestFinished, vi } from 'vitest';
import assert from 'node:assert/strict';
import { lookup } from 'node:dns/promises';
// The service imports `lookup` from node:dns/promises: spy on that module (real lookup unless a test overrides it).
vi.mock('node:dns/promises', { spy: true });
import {
  assertPublicHttpUrl,
  CallbackDnsUnavailableError,
  buildNotificationWebhookPayload,
  isBlockedAddress,
  isValidCallbackUrl,
  signNotificationWebhookBody,
  UnsafeCallbackUrlError,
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

test('isValidCallbackUrl accepts http(s) only and rejects embedded credentials', () => {
  assert.equal(isValidCallbackUrl('https://example.com/hook'), true);
  assert.equal(isValidCallbackUrl('http://127.0.0.1:8080/callback'), true);
  assert.equal(isValidCallbackUrl('ftp://example.com/hook'), false);
  assert.equal(isValidCallbackUrl('not-a-url'), false);
  assert.equal(isValidCallbackUrl('https://user:pass@example.com/hook'), false);
});

test('isBlockedAddress flags non-routable ranges incl. IPv4-mapped IPv6', () => {
  assert.equal(isBlockedAddress('127.0.0.1', 4), true);
  assert.equal(isBlockedAddress('169.254.169.254', 4), true); // cloud metadata
  assert.equal(isBlockedAddress('10.1.2.3', 4), true);
  assert.equal(isBlockedAddress('172.16.0.1', 4), true);
  assert.equal(isBlockedAddress('192.168.1.1', 4), true);
  assert.equal(isBlockedAddress('100.64.0.1', 4), true); // CGNAT
  assert.equal(isBlockedAddress('::1', 6), true);
  assert.equal(isBlockedAddress('fd00::1', 6), true); // ULA
  assert.equal(isBlockedAddress('::ffff:127.0.0.1', 6), true);
  assert.equal(isBlockedAddress('1.1.1.1', 4), false);
  assert.equal(isBlockedAddress('8.8.8.8', 4), false);
});

test('assertPublicHttpUrl rejects SSRF targets (IP literals)', async () => {
  const cases: Array<[string, string]> = [
    ['http://127.0.0.1/cb', 'blocked_ip'],
    ['http://169.254.169.254/latest/meta-data', 'blocked_ip'],
    ['http://10.0.0.5/cb', 'blocked_ip'],
    ['http://[::1]/cb', 'blocked_ip'],
    ['https://user:pass@1.1.1.1/cb', 'userinfo_forbidden'],
    ['ftp://1.1.1.1/cb', 'invalid_protocol'],
    ['not-a-url', 'invalid_url'],
  ];
  for (const [url, reason] of cases) {
    await assert.rejects(
      assertPublicHttpUrl(url),
      (err: unknown) => err instanceof UnsafeCallbackUrlError && err.reason === reason,
      `expected ${url} -> ${reason}`,
    );
  }
});

test('assertPublicHttpUrl allows public IP literals and honors allowPrivate', async () => {
  const ok = await assertPublicHttpUrl('https://1.1.1.1/cb');
  assert.equal(ok.hostname, '1.1.1.1');
  const bypass = await assertPublicHttpUrl('http://127.0.0.1/cb', true);
  assert.equal(bypass.hostname, '127.0.0.1');
});

function dnsError(code: string): Error {
  return Object.assign(new Error(`getaddrinfo ${code} callback.example`), { code });
}

test('assertPublicHttpUrl: host yang tidak ada → unsafe dns_failed (permanen)', async () => {
  onTestFinished(() => vi.mocked(lookup).mockReset());
  vi.mocked(lookup).mockImplementation(async () => { throw dnsError('ENOTFOUND'); });
  await assert.rejects(
    assertPublicHttpUrl('https://callback.example/cb'),
    (err: unknown) => err instanceof UnsafeCallbackUrlError && err.reason === 'dns_failed',
  );
});

test('assertPublicHttpUrl: resolver gagal sementara → CallbackDnsUnavailableError', async () => {
  onTestFinished(() => vi.mocked(lookup).mockReset());
  vi.mocked(lookup).mockImplementation(async () => { throw dnsError('EAI_AGAIN'); });
  await assert.rejects(
    assertPublicHttpUrl('https://callback.example/cb'),
    (err: unknown) => err instanceof CallbackDnsUnavailableError,
  );
});

test('assertPublicHttpUrl: lookup yang menggantung dihentikan oleh batas waktu', async () => {
  onTestFinished(() => vi.mocked(lookup).mockReset());
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  onTestFinished(() => vi.useRealTimers());
  vi.mocked(lookup).mockImplementation(() => new Promise(() => {}));
  const pending = assertPublicHttpUrl('https://callback.example/cb');
  vi.advanceTimersByTime(3_000);
  await assert.rejects(pending, (err: unknown) => err instanceof CallbackDnsUnavailableError);
});
