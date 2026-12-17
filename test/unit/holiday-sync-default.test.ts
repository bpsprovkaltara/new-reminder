import assert from 'node:assert/strict';
import { it } from 'vitest';

it('HOLIDAY_SYNC_ENABLED default false', async () => {
  delete process.env.HOLIDAY_SYNC_ENABLED;
  const { env } = await import('../../src/config/env');
  assert.equal(env.HOLIDAY_SYNC_ENABLED, false);
});
