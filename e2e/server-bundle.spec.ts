/**
 * The server and its routes must share one copy of the domain. A copy inside the
 * bundle would have its own Prisma client, Redis connection and WhatsApp session.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

test('the Start bundle imports the domain instead of containing it', () => {
  const dir = path.resolve(__dirname, '../apps/web/dist/server');
  const code = fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.js'))
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
    .join('\n');
  expect(code).toContain('from "@new-reminder/domain/web/http"');
  // Text that only the domain source has: infra/redis.ts and infra/prisma.ts.
  expect(code).not.toContain('REDIS_URL is required');
  expect(code).not.toContain('PrismaClient');
});
