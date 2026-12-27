import { test } from 'vitest';
import assert from 'node:assert/strict';
import { assertCanWrite, type WebAuth } from '../../src/web/auth';

const admin: WebAuth = { kind: 'admin', adminId: 'admin-1', email: 'a@example.com' };
const csrfRequired = { status: 403, code: 'csrf_required' };

test('accepts a matching csrf token', () => {
  assertCanWrite(admin, { cookie: 'same-token-value-1234', header: 'same-token-value-1234' });
});

test.each<[string, { cookie: string | undefined; header: string | undefined }]>([
  ['a mismatched token of the same length', { cookie: 'aaaaaaaaaaaaaaaaaaaa', header: 'bbbbbbbbbbbbbbbbbbbb' }],
  // timingSafeEqual throws on buffers of different length.
  ['a token of different length', { cookie: 'short', header: 'a-much-longer-csrf-token-value' }],
  ['a missing header', { cookie: 'cookie-value', header: undefined }],
  ['a missing cookie', { cookie: undefined, header: 'header-value' }],
  ['both missing', { cookie: undefined, header: undefined }],
  ['both empty', { cookie: '', header: '' }],
])('rejects %s', (_name, csrf) => {
  assert.throws(() => assertCanWrite(admin, csrf), csrfRequired);
});

test('an API key needs the write scope, not a csrf token', () => {
  const none = { cookie: undefined, header: undefined };
  assertCanWrite({ kind: 'apiKey', keyId: 'k1', scopes: ['write'] }, none);
  assert.throws(() => assertCanWrite({ kind: 'apiKey', keyId: 'k1', scopes: ['read'] }, none), {
    status: 403,
    code: 'forbidden',
  });
});
