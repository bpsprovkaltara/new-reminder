import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'vitest';

// Two copies of the domain would mean two Prisma clients, Redis connections and WhatsApp sessions.
test.each(['apps/server', 'apps/web'])('%s and the `src` symlink load the same domain module', (app) => {
  const root = path.resolve(__dirname, '../..');
  const viaPackage = Bun.resolveSync('@new-reminder/domain/infra/redis', path.join(root, app));
  assert.equal(fs.realpathSync(viaPackage), fs.realpathSync(path.join(root, 'src/infra/redis.ts')));
});
