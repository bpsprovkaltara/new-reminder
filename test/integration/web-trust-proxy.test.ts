import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';

// Rate limits key on req.ip. Trusting every proxy hop lets a client pick its own
// req.ip with a fake left-most X-Forwarded-For entry, so the default trusts one hop:
// the entry Coolify's proxy appends. Dynamic imports so env.ts snapshots the env below.
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
let closeRedis: () => Promise<void>;

before(async () => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
  delete process.env.WEB_TRUST_PROXY;

  const [{ buildWebApp }, redis] = await Promise.all([
    import('../../src/web/server'),
    import('../../src/infra/redis'),
  ]);
  closeRedis = redis.closeRedis;

  app = await buildWebApp();
  app.get('/__test/ip', async (req) => ({ ip: req.ip }));
  await app.ready();
});

after(async () => {
  await app.close();
  await closeRedis();
});

test('default: IP klien diambil dari entri yang ditambahkan proxy, bukan dari klien', async () => {
  const res = await app.inject({
    method: 'GET',
    url: '/__test/ip',
    remoteAddress: '10.0.1.5', // the reverse proxy
    headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }, // client-forged entry, then the proxy's
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.json().ip, '203.0.113.9');
});
