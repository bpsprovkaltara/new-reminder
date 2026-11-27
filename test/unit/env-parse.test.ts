import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { _test } from '../../src/config/env';

describe('WEB_TRUST_PROXY', () => {
  it('kosong/true → hanya proxy di jaringan privat', () => {
    assert.equal(_test.toTrustProxy(undefined), 'loopback,uniquelocal');
    assert.equal(_test.toTrustProxy('true'), 'loopback,uniquelocal');
    assert.equal(_test.toTrustProxy('yes'), 'loopback,uniquelocal');
  });

  it('false/0 → tidak percaya proxy', () => {
    assert.equal(_test.toTrustProxy('false'), false);
    assert.equal(_test.toTrustProxy('0'), false);
    assert.equal(_test.toTrustProxy('no'), false);
  });

  it('daftar IP/CIDR diteruskan apa adanya', () => {
    assert.equal(_test.toTrustProxy('10.0.0.0/8, 173.245.48.0/20'), '10.0.0.0/8, 173.245.48.0/20');
  });

  it('hop count ditolak saat start', () => {
    assert.throws(() => _test.toTrustProxy('1'), /hop count/);
  });
});

describe('toInt', () => {
  it('kosong → fallback', () => {
    assert.equal(_test.toInt(undefined, 5), 5);
    assert.equal(_test.toInt('', 5), 5);
  });

  it('bilangan bulat valid diparse', () => {
    assert.equal(_test.toInt('42', 5), 42);
  });

  it('nilai tidak valid menggagalkan start dengan nama variabel', () => {
    assert.throws(() => _test.toInt('3s', 5, 'THROTTLE_MIN_MS'), /THROTTLE_MIN_MS/);
    assert.throws(() => _test.toInt('1.5', 5, 'X'), /X must be an integer/);
  });
});
