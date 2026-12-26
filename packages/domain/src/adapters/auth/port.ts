/**
 * Password hashing port. Routes and scripts depend on this interface, not on a
 * runtime API, so only the infrastructure adapter touches the Bun runtime (TESTING.md §2a).
 */
export interface PasswordHasher {
  /** Argon2id hash in PHC string format. */
  hash(password: string): Promise<string>;
  verify(password: string, hash: string): Promise<boolean>;
}
