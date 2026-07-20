import { Controller, Get, Header, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { env } from '../domain/config/env';
import { metrics } from '../domain/metrics';
import { getPrisma } from '../domain/infra/prisma';
import { getRedisConnection } from '../domain/infra/redis';

@Controller()
export class HealthController {
  @Get('/metrics')
  @Header('Content-Type', 'text/plain')
  async metrics(@Res() reply: FastifyReply) {
    const body = await metrics.register.metrics();
    reply.type(metrics.register.contentType).send(body);
  }

  @Get('/livez')
  livez() {
    return { status: 'live', role: env.REMINDER_ROLE };
  }

  @Get('/readyz')
  async readyz(@Res() reply: FastifyReply) {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await getRedisConnection().ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({
        status: 'ready',
        role: env.REMINDER_ROLE,
        checks: { db: 'ok', redis: 'ok', whatsapp: 'skipped_web' },
      });
    } catch {
      reply.code(503).send({ status: 'not_ready', role: env.REMINDER_ROLE });
    }
  }

  @Get('/health')
  async health(@Res() reply: FastifyReply) {
    try {
      await getPrisma().$queryRaw`SELECT 1`;
      const pong = await getRedisConnection().ping();
      if (pong !== 'PONG') throw new Error('redis');
      reply.send({ status: 'healthy', role: env.REMINDER_ROLE });
    } catch {
      reply.code(503).send({ status: 'unhealthy', role: env.REMINDER_ROLE });
    }
  }
}
