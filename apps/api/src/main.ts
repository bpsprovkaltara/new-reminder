import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import {
  FastifyAdapter,
  type NestFastifyApplication,
} from '@nestjs/platform-fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import {
  MonolithAppModule,
  SchedulerAppModule,
  WebAppModule,
  WorkerAppModule,
  resolveRole,
} from './app.module';
import { getRedisConnection } from './domain/infra/redis';
import { env } from './domain/config/env';

async function bootstrap(): Promise<void> {
  const role = resolveRole();
  const Module =
    role === 'web'
      ? WebAppModule
      : role === 'scheduler'
        ? SchedulerAppModule
        : role === 'worker'
          ? WorkerAppModule
          : MonolithAppModule;

  const needsHttp = role === 'web' || role === 'all' || role === 'scheduler' || role === 'worker';

  if (role === 'scheduler' || role === 'worker') {
    // Application context + lightweight Fastify health (domain health routes registered in HealthModule / WebRoutes for web/all;
    // scheduler/worker still expose health via Nest HTTP on PORT for compose parity).
  }

  const app = await NestFactory.create<NestFastifyApplication>(
    Module,
    new FastifyAdapter({
      logger: false,
      trustProxy: env.WEB_TRUST_PROXY,
      bodyLimit: 1_048_576,
    }),
    { abortOnError: false },
  );

  if (needsHttp) {
    const fastify = app.getHttpAdapter().getInstance();
    await fastify.register(cookie, { hook: 'onRequest' });
    if (env.REDIS_URL?.trim()) {
      const redis = getRedisConnection();
      await fastify.register(rateLimit, { global: false, redis });
    }
  }

  await app.listen(env.PORT, env.HEALTH_BIND);
  // eslint-disable-next-line no-console
  console.log(`[Nest] role=${role} listening on ${env.HEALTH_BIND}:${env.PORT}`);
}

void bootstrap().catch((err) => {
  console.error('[Nest] bootstrap failed', err);
  process.exit(1);
});
