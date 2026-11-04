import { expect, test, vi } from 'vitest';
import Fastify from 'fastify';

// Harness guard for patches/light-my-request@6.8.0.patch. Under Bun, the
// inject() Response never sets `writableEnded`, so Fastify treated a reply sent
// from an async hook as unsent and ran the route handler past the guard. Real
// HTTP on Bun is not affected. If this fails after a fastify/light-my-request
// bump, the version-keyed patch no longer applies: re-check the upstream fix.
test('inject(): reply sent by an async preHandler stops the route handler', async () => {
  const handler = vi.fn(async () => ({ ok: true }));
  const app = Fastify({ logger: false });
  app.addHook('preHandler', async (_req, reply) => {
    reply.code(401).send({ error: 'unauthorized' });
    return reply;
  });
  app.get('/guarded', handler);

  const res = await app.inject({ method: 'GET', url: '/guarded' });
  await app.close();

  expect(res.statusCode).toBe(401);
  expect(res.json()).toEqual({ error: 'unauthorized' });
  expect(handler).not.toHaveBeenCalled();
});
