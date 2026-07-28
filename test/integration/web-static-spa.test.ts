import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { FastifyInstance } from 'fastify';

// registerStaticRoutes (apps/api/src/domain/web/routes/static.ts) now serves the
// built SPA out of WEB_DASHBOARD_STATIC_DIR (default apps/web/.output/public).
// This suite proves the SPA fallback and the /api/v1 vs static '/' prefix split
// without needing a real `npm run build -w web` first: it points
// WEB_DASHBOARD_STATIC_DIR at a throwaway dir containing a fake `_shell.html`.
//
// `src/config/env.ts` reads process.env exactly once, at import time — and in
// ESM all `import` statements are hoisted above top-level statements in the
// same file, so setting `process.env.WEB_DASHBOARD_STATIC_DIR` above a static
// `import { buildWebApp } from '../../src/web/server'` would NOT reliably run
// before env.ts's own module evaluation. Set env vars first, then load the
// module graph with `await import()` inside `before()`.

const SHELL_MARKER = 'web-static-spa-test-shell-marker';

let app: FastifyInstance;
let staticDir: string;

before(async () => {
  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-static-spa-'));
  fs.writeFileSync(
    path.join(staticDir, '_shell.html'),
    `<!doctype html><html><body>${SHELL_MARKER}</body></html>`,
  );

  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
  process.env.WEB_JWT_REFRESH_SECRET = process.env.WEB_JWT_REFRESH_SECRET ?? 'y'.repeat(32);
  process.env.WEB_DASHBOARD_STATIC_DIR = staticDir;

  const { buildWebApp } = await import('../../src/web/server');
  app = await buildWebApp();
  await app.ready();
});

after(async () => {
  await app.close();
  const { closeRedis } = await import('../../src/infra/redis');
  await closeRedis();
  fs.rmSync(staticDir, { recursive: true, force: true });
});

describe('SPA fallback serves the prebuilt shell, not index.html', () => {
  test('GET / serves the shell', async () => {
    const res = await app.inject({ method: 'GET', url: '/' });
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'] ?? '', /text\/html/);
    assert.ok(res.body.includes(SHELL_MARKER), `expected shell content, got: ${res.body}`);
  });

  test('deep link GET /reminders also serves the shell (SPA fallback), not a 404', async () => {
    const res = await app.inject({ method: 'GET', url: '/reminders' });
    assert.equal(res.statusCode, 200);
    assert.ok(res.body.includes(SHELL_MARKER), `expected shell content, got: ${res.body}`);
  });
});

describe('/api/v1 keeps winning over the static "/" prefix', () => {
  test('GET /api/v1/does-not-exist -> 404 JSON, not the HTML shell', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/does-not-exist' });
    assert.equal(res.statusCode, 404);
    assert.match(res.headers['content-type'] ?? '', /json/);
    assert.deepEqual(res.json(), { error: 'not_found' });
  });

  test('GET /api/v1/reminders without auth -> 401, not the HTML shell', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/reminders' });
    assert.equal(res.statusCode, 401);
    assert.match(res.headers['content-type'] ?? '', /json/);
    assert.equal(res.json().error, 'unauthorized');
  });
});
