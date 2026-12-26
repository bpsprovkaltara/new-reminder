import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { env } from '../../config/env';
import { metrics } from '../../metrics';
import { getPrisma } from '../../infra/prisma';
import { getRedisConnection } from '../../infra/redis';

/** True when the request carries a valid `Authorization: Bearer <HEALTH_TOKEN>` header. */
function hasValidHealthToken(req: FastifyRequest): boolean {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = Buffer.from(header.slice(7).trim());
  const expected = Buffer.from(env.HEALTH_TOKEN);
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

export async function requireHealthToken(
  req: FastifyRequest,
  reply: FastifyReply,
): Promise<FastifyReply | undefined> {
  // Fail-closed: without a configured HEALTH_TOKEN, /metrics must not leak
  // operational metadata — it returns 401 instead of staying open. The empty
  // env check also blocks the degenerate `Authorization: Bearer ` match where
  // both sides are zero-length.
  if (!env.HEALTH_TOKEN || !hasValidHealthToken(req)) {
    reply.code(401).send({ error: 'unauthorized' });
    // Async hooks must return the reply to short-circuit; otherwise the route
    // handler still runs and overwrites this 401 with the metrics payload.
    return reply;
  }
}

/** Internal QR/pairing view for the web role's proxy; same fail-closed token as /metrics. */
export async function registerWaQrRoute(app: FastifyInstance): Promise<void> {
  // Dynamic import keeps web/scheduler roles from loading Baileys.
  const { buildWaQrPayload } = await import('../../modules/whatsapp/qr');
  app.get('/wa/qr', { preHandler: requireHealthToken }, async (_req, reply) => {
    reply.header('Cache-Control', 'no-store').send(await buildWaQrPayload());
  });
}

export async function registerHealthRoutes(
  app: FastifyInstance,
): Promise<void> {
  const redis = getRedisConnection();
  app.get('/wa/status', { preHandler: requireHealthToken }, async (_req, reply) => {
    const { getWaSessionSnapshot } = await import('../../modules/whatsapp/session-status');
    reply.header('Cache-Control', 'no-store').send(await getWaSessionSnapshot());
  });
  app.get(
    '/metrics',
    { preHandler: requireHealthToken },
    async (_req, reply) => {
      const body = await metrics.register.metrics();
      reply.type(metrics.register.contentType).send(body);
    },
  );

  app.get('/livez', { config: { rateLimit: false } }, async (_req, reply) => {
    reply.send({ status: 'live', role: env.REMINDER_ROLE });
  });

  app.get('/readyz', { config: { rateLimit: false } }, async (_req, reply) => {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({
        status: 'ready',
        role: env.REMINDER_ROLE,
        checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' },
      });
    } catch {
      reply.code(503).send({ status: 'not_ready', role: env.REMINDER_ROLE });
    }
  });

  app.get('/health', async (_req, reply) => {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({ status: 'healthy', role: env.REMINDER_ROLE });
    } catch {
      reply.code(503).send({ status: 'unhealthy', role: env.REMINDER_ROLE });
    }
  });
}
