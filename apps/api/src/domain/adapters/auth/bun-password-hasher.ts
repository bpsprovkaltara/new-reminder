import type { PasswordHasher } from './port';

/**
 * Infrastructure adapter: the only place that calls `Bun.password`. Argon2id
 * with Bun's defaults; hashes made by the old npm `argon2` (m=65536,t=3,p=4)
 * still verify because the PHC string carries its own parameters.
 */
export const bunPasswordHasher: PasswordHasher = {
  hash: (password) => Bun.password.hash(password, { algorithm: 'argon2id' }),
  verify: (password, hash) => Bun.password.verify(password, hash),
};
