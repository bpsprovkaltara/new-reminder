import type { FastifyInstance } from 'fastify';

import { env } from '../../config/env';
import { metrics } from '../../metrics';
import { getPrisma } from '../../infra/prisma';
import { getRedisConnection } from '../../infra/redis';


export async function registerHealthRoutes(app: FastifyInstance): Promise<void> {
  const redis = getRedisConnection();
  app.get('/metrics', async (_req, reply) => {
    const body = await metrics.register.metrics();
    reply.type(metrics.register.contentType).send(body);
  });

  app.get('/livez', async (_req, reply) => {
    reply.send({ status: 'live', role: env.REMINDER_ROLE });
  });

  app.get('/readyz', async (_req, reply) => {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await redis.ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({ status: 'ready', role: env.REMINDER_ROLE, checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' } });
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
