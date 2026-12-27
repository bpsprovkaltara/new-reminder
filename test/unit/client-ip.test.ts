import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { createClientIpResolver } from '../../src/web/client-ip';

// Rate limits key on this address. Trusting every hop would let a client pick its
// own with a forged left-most X-Forwarded-For entry.
describe('default: private-network proxies are trusted', () => {
  const clientIp = createClientIpResolver('loopback,uniquelocal');

  test.each<[peer: string, forwardedFor: string | null, client: string]>([
    ['10.0.1.5', '6.6.6.6, 203.0.113.9', '203.0.113.9'], // forged entry, then the proxy's
    ['10.0.1.5', '203.0.113.9, 192.168.1.1', '203.0.113.9'], // two proxies in a row
    ['198.51.100.7', '6.6.6.6', '198.51.100.7'], // a public peer is not a proxy
    ['10.0.1.5', null, '10.0.1.5'],
    ['10.0.1.5', '10.0.1.6', '10.0.1.6'], // every hop trusted: the furthest one
    ['::ffff:10.0.1.5', '203.0.113.9', '203.0.113.9'], // dual-stack socket
    ['fd00::1', '2001:db8::7', '2001:db8::7'],
    ['127.0.0.1', '6.6.6.6, not-an-ip', 'not-an-ip'], // never walks past what it cannot trust
  ])('%s with X-Forwarded-For %s -> %s', (peer, forwardedFor, client) => {
    assert.equal(clientIp(peer, forwardedFor), client);
  });
});

test('false trusts no proxy', () => {
  assert.equal(createClientIpResolver(false)('10.0.1.5', '203.0.113.9'), '10.0.1.5');
});

test('a list of addresses and ranges replaces the default', () => {
  const clientIp = createClientIpResolver('203.0.113.0/24, 198.51.100.7');
  assert.equal(clientIp('203.0.113.80', '8.8.8.8'), '8.8.8.8');
  assert.equal(clientIp('198.51.100.7', '8.8.8.8'), '8.8.8.8');
  assert.equal(clientIp('10.0.1.5', '8.8.8.8'), '10.0.1.5');
});

test('an unreadable setting stops the server instead of trusting nobody', () => {
  assert.throws(() => createClientIpResolver('traefik'), /WEB_TRUST_PROXY/);
  assert.throws(() => createClientIpResolver('10.0.0.0/99'));
});
