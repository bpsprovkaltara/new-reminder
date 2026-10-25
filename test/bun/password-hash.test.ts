import test from 'node:test';
import assert from 'node:assert/strict';

// Hashes made by the old npm `argon2` 0.44 (argon2id, m=65536,t=3,p=4) — the format already
// stored in admin_users. Bun.password.verify must keep accepting them after the swap.
const PASSWORD = 'Fixture-Password-123!';
const LEGACY_HASHES = [
  '$argon2id$v=19$m=65536,t=3,p=4$2sb0hdc0UNxLbrbqfvv93g$0rnyvNBsIRGbpf/nY4+BPrjsQegG/6TTAUZEtvuZmj0',
  '$argon2id$v=19$m=65536,t=3,p=4$uGixhYCmYEuo2FsEGBFOFQ$qVOCHv3Y/uM9lS6z/3C4eEaDfIy8ZOunrzfDKXDYiGg',
];

test('Bun.password.verify menerima hash argon2id buatan library lama', async () => {
  for (const hash of LEGACY_HASHES) {
    assert.equal(await Bun.password.verify(PASSWORD, hash), true);
    assert.equal(await Bun.password.verify('salah', hash), false);
  }
});

test('hash baru argon2id lolos verify dan berformat PHC', async () => {
  const hash = await Bun.password.hash(PASSWORD, { algorithm: 'argon2id' });
  assert.match(hash, /^\$argon2id\$/);
  assert.equal(await Bun.password.verify(PASSWORD, hash), true);
});
