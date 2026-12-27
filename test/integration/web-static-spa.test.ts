import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebApp } from './support/web-app';

// The dashboard build is served from WEB_DASHBOARD_STATIC_DIR (default
// apps/web/dist/client). A throwaway directory stands in for it, so this suite
// needs no build. env.ts reads process.env once, at import: set it first, then
// import inside `beforeAll()`.

const SHELL_MARKER = 'web-static-spa-test-shell-marker';

let app: WebApp;
let staticDir: string;

beforeAll(async () => {
  staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-static-spa-'));
  fs.writeFileSync(
    path.join(staticDir, '_shell.html'),
    `<!doctype html><html><body>${SHELL_MARKER}</body></html>`,
  );

  fs.mkdirSync(path.join(staticDir, 'assets'));
  fs.writeFileSync(path.join(staticDir, 'assets', 'app-abc123.js'), 'export {}');
  fs.writeFileSync(path.join(staticDir, 'favicon.svg'), '<svg/>');

  process.env.DATABASE_URL = process.env.DATABASE_URL ?? 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);
  process.env.WEB_DASHBOARD_STATIC_DIR = staticDir;

  const { buildWebApp } = await import('./support/web-app');
  app = await buildWebApp();
});

afterAll(async () => {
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

describe('files of the build', () => {
  test('a hashed asset is cached for good; any other file is revalidated by ETag', async () => {
    const asset = await app.inject({ url: '/assets/app-abc123.js' });
    assert.equal(asset.statusCode, 200);
    assert.equal(asset.body, 'export {}');
    assert.match(String(asset.headers['content-type']), /javascript/);
    assert.equal(asset.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(asset.headers['content-security-policy'], "frame-ancestors 'none'");

    const icon = await app.inject({ url: '/favicon.svg' });
    assert.equal(icon.headers['cache-control'], 'public, max-age=0');
    const again = await app.inject({ url: '/favicon.svg', headers: { 'if-none-match': String(icon.headers.etag) } });
    assert.equal(again.statusCode, 304);
    assert.equal(again.body, '');
  });

  test('a path cannot leave the build directory', async () => {
    for (const url of ['/../package.json', '/..%2f..%2fetc%2fpasswd', '/assets/%2e%2e/%2e%2e/etc/passwd']) {
      const res = await app.inject({ url });
      assert.ok(res.body.includes(SHELL_MARKER), url);
    }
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
