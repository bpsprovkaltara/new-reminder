// Helpers for integration tests against real Postgres and Redis. DB and Redis
// env come from test/support/test-env.ts (integration setupFiles), which runs
// before any src module reads process.env.

let phoneSeq = Math.floor(Math.random() * 900);

/** Unique valid 14-digit Indonesian 628... phone per test so assertions never collide. */
export function uniquePhone(): string {
  phoneSeq = (phoneSeq + 1) % 1000;
  return `6289${String(Date.now()).slice(-7)}${String(phoneSeq).padStart(3, '0')}`;
}
