// setupFiles of the Vitest `unit` project: unit tests get no database and no
// Redis. Both URLs point at a closed local port, so a DB or Redis test misfiled
// as unit fails instead of passing, and dotenv can never load the dev `.env`
// values (it does not override keys that are already set).
process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:1/unit_no_db_test';
process.env.REDIS_URL = 'redis://127.0.0.1:1/15';
process.env.REDIS_KEY_PREFIX = 'unit:';
// Test-only placeholder: env.ts validation needs a 32+ char secret at import.
process.env.WEB_JWT_ACCESS_SECRET ??= 'unit-only-test-secret-not-used-in-production-0';
