import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { _test } from '../../src/config/env';

describe('WEB_TRUST_PROXY', () => {
  it('kosong/true → hanya proxy di jaringan privat', () => {
    assert.equal(_test.toTrustProxy(undefined), 'loopback,uniquelocal');
    assert.equal(_test.toTrustProxy('true'), 'loopback,uniquelocal');
  });

  it('false/0 → tidak percaya proxy', () => {
    assert.equal(_test.toTrustProxy('false'), false);
    assert.equal(_test.toTrustProxy('0'), false);
  });

  it('daftar IP/CIDR diteruskan apa adanya', () => {
    assert.equal(_test.toTrustProxy('10.0.0.0/8, 173.245.48.0/20'), '10.0.0.0/8, 173.245.48.0/20');
  });

  it('hop count ditolak saat start', () => {
    assert.throws(() => _test.toTrustProxy('1'), /hop count/);
  });
});
