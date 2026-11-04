import { test } from 'vitest';
import assert from 'node:assert/strict';
import { hasReadScope, hasWriteScope, parseScopes } from '../../src/web/auth-helpers';

test('parseScopes filters non-strings', () => {
  assert.deepEqual(parseScopes(['read', 1, 'write']), ['read', 'write']);
  assert.deepEqual(parseScopes(null), []);
});

test('hasWriteScope', () => {
  assert.equal(hasWriteScope(['read']), false);
  assert.equal(hasWriteScope(['write']), true);
  assert.equal(hasWriteScope(['write:*']), true);
  assert.equal(hasWriteScope(['*']), true);
});

test('hasReadScope', () => {
  assert.equal(hasReadScope(['read']), true);
  assert.equal(hasReadScope(['write']), true);
  assert.equal(hasReadScope([]), false);
});
