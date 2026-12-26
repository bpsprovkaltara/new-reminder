// The only contract-test file that knows which server answers. Moving to
// TanStack Start replaces `fastifyHandler`; the tests and their expectations stay.
import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInject, type HttpHandler, type Inject, type InjectResponse } from '../../support/http-client';

export type WebApp = { inject: Inject; close(): Promise<void> };

type FastifyApp = Awaited<ReturnType<typeof import('../../../src/web/server').buildWebApp>>;

function fastifyHandler(app: FastifyApp): HttpHandler {
  return async (request, { address }) => {
    const { pathname, search } = new URL(request.url);
    const payload = Buffer.from(await request.arrayBuffer());
    const res = await app.inject({
      method: request.method as 'GET',
      url: pathname + search,
      headers: Object.fromEntries(request.headers),
      // Only a request that has a body may carry Content-Length, as on the wire.
      payload: request.body ? payload : undefined,
      remoteAddress: address,
    });
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers)) {
      for (const item of [value].flat()) if (item !== undefined) headers.append(name, String(item));
    }
    // inject() keeps the body of a HEAD 404; Node drops it on a real socket.
    const body = request.method === 'HEAD' ? null : new Uint8Array(res.rawPayload);
    return new Response(body, { status: res.statusCode, headers });
  };
}

/** Dynamic imports, so a test file can set process.env before env.ts reads it. */
export async function startWebApp(): Promise<WebApp> {
  const [{ buildWebApp }, { env }, { closeRedis }, { disconnectPrisma }] = await Promise.all([
    import('../../../src/web/server'),
    import('../../../src/config/env'),
    import('../../../src/infra/redis'),
    import('../../../src/infra/prisma'),
  ]);
  // A stand-in dashboard build: unknown-path handling depends on one being present.
  const dashboard = fs.mkdtempSync(path.join(os.tmpdir(), 'http-contract-'));
  fs.writeFileSync(path.join(dashboard, '_shell.html'), '<!doctype html><title>shell</title>');
  (env as { WEB_DASHBOARD_STATIC_DIR: string }).WEB_DASHBOARD_STATIC_DIR = dashboard;

  const app = await buildWebApp();
  await app.ready();
  const inject = createInject(fastifyHandler(app));
  // Its own client IP: the 127.0.0.1 rate-limit budget is shared by every other test.
  const remoteAddress = uniqueClientIp();
  return {
    inject: (options) => inject({ remoteAddress, ...options }),
    async close() {
      await app.close();
      await closeRedis();
      await disconnectPrisma();
      fs.rmSync(dashboard, { recursive: true, force: true });
    },
  };
}

/** A public address (RFC 2544 test range) that no other test shares a rate-limit bucket with. */
export function uniqueClientIp(): string {
  return `198.${randomInt(18, 20)}.${randomInt(256)}.${randomInt(1, 255)}`;
}

export type Credentials = {
  /** API key headers by scope; `unscoped` is a valid key that grants nothing. */
  key: Record<'unscoped' | 'read' | 'write' | 'all', { 'x-api-key': string }>;
  admin: {
    id: string;
    cookies: Record<string, string>;
    /** Spread into a mutation: session cookies plus the matching CSRF header. */
    write: { cookies: Record<string, string>; headers: Record<string, string> };
  };
  remove(): Promise<void>;
};

/** Real API keys in the database, and an admin session obtained by logging in. */
export async function createCredentials(app: WebApp): Promise<Credentials> {
  const [{ getPrisma }, { hashApiKey }, { bunPasswordHasher }] = await Promise.all([
    import('../../../src/infra/prisma'),
    import('../../../src/repositories/api-key.repository'),
    import('../../../src/adapters/auth/bun-password-hasher'),
  ]);
  const prisma = getPrisma();
  const run = randomUUID();
  const keyIds: string[] = [];
  const createKey = async (scopes: string[]) => {
    const raw = `nrk_${randomUUID()}`;
    const row = await prisma.apiKey.create({
      data: { name: `http-contract-${run}`, keyPrefix: raw.slice(0, 12), keyHash: hashApiKey(raw), scopes },
    });
    keyIds.push(row.id);
    return { 'x-api-key': raw };
  };
  const key = {
    unscoped: await createKey([]),
    read: await createKey(['read']),
    write: await createKey(['write']),
    all: await createKey(['*']),
  };

  const email = `http-contract-${run}@test.local`;
  const password = randomUUID();
  const { id } = await prisma.adminUser.create({
    data: { email, passwordHash: await bunPasswordHasher.hash(password) },
  });
  const login = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { email, password },
  });
  assert.equal(login.statusCode, 200, login.body);
  const cookies = Object.fromEntries(
    [login.headers['set-cookie']].flat().map((line) => {
      const [pair = ''] = String(line).split(';');
      const eq = pair.indexOf('=');
      return [pair.slice(0, eq), decodeURIComponent(pair.slice(eq + 1))];
    }),
  );

  return {
    key,
    admin: { id, cookies, write: { cookies, headers: { 'x-csrf-token': cookies.web_csrf! } } },
    async remove() {
      await prisma.adminAuditLog.deleteMany({ where: { OR: [{ actorAdminId: id }, { actorApiKeyId: { in: keyIds } }] } });
      await prisma.apiKey.deleteMany({ where: { id: { in: keyIds } } });
      await prisma.adminUser.delete({ where: { id } });
    },
  };
}

/** Carried by every response under /api/ and by /livez, /readyz, /health and /metrics, errors included. */
export function assertApiHeaders(res: InjectResponse): void {
  assert.equal(res.headers['content-security-policy'], "default-src 'none'; frame-ancestors 'none'");
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'strict-origin-when-cross-origin');
}

/** An API error is exactly `{ error: <code> }`: no message, no stack. */
export function assertApiError(res: InjectResponse, statusCode: number, error: string): void {
  assert.equal(res.statusCode, statusCode, res.body);
  assert.deepEqual(res.json(), { error });
  assert.match(String(res.headers['content-type']), /^application\/json\b/);
  assertApiHeaders(res);
}
