// Helpers for integration tests against real Postgres and Redis. DB and Redis
// env come from test/support/test-env.ts (integration setupFiles), which runs
// before any src module reads process.env.

/** Unique phone per test so assertions never collide with other rows in the DB. */
export function uniquePhone(): string {
  return `62899${Date.now()}${Math.floor(Math.random() * 1000)}`;
}
