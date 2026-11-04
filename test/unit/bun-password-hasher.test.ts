import { test } from 'vitest';
import assert from 'node:assert/strict';
import { bunPasswordHasher } from '../../src/adapters/auth/bun-password-hasher';

// Real adapter under Bun (Vitest `unit` project runs on `bun --bun`), not a shim.
// Hashes made by the old npm `argon2` 0.44 (argon2id, m=65536,t=3,p=4) — the format already
// stored in admin_users. The adapter must keep accepting them after the swap.
const PASSWORD = 'Fixture-Password-123!';
const LEGACY_HASHES = [
  '$argon2id$v=19$m=65536,t=3,p=4$2sb0hdc0UNxLbrbqfvv93g$0rnyvNBsIRGbpf/nY4+BPrjsQegG/6TTAUZEtvuZmj0',
  '$argon2id$v=19$m=65536,t=3,p=4$uGixhYCmYEuo2FsEGBFOFQ$qVOCHv3Y/uM9lS6z/3C4eEaDfIy8ZOunrzfDKXDYiGg',
];

test('bunPasswordHasher.verify menerima hash argon2id buatan library lama', async () => {
  for (const hash of LEGACY_HASHES) {
    assert.equal(await bunPasswordHasher.verify(PASSWORD, hash), true);
    assert.equal(await bunPasswordHasher.verify('salah', hash), false);
  }
});

test('hash baru argon2id lolos verify dan berformat PHC', async () => {
  const hash = await bunPasswordHasher.hash(PASSWORD);
  assert.match(hash, /^\$argon2id\$/);
  assert.equal(await bunPasswordHasher.verify(PASSWORD, hash), true);
});
