import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { env } from '../config/env';
import { metrics } from '../metrics';
import { getRedisConnection } from '../infra/redis';
import { assertWebSecrets } from './auth';
import { registerHealthRoutes } from './routes/health';
import { registerAuthRoutes } from './routes/auth';
import { registerRemindersRoutes } from './routes/reminders';
import { registerTeamsRoutes } from './routes/teams';
import { registerUsersRoutes } from './routes/users';
import { registerDeliveriesRoutes } from './routes/deliveries';
import { registerNotificationsRoutes } from './routes/notifications';
import { registerOpsRoutes } from './routes/ops';
import { registerApiKeysRoutes } from './routes/api-keys';
import { registerHolidaysRoutes } from './routes/holidays';
import { registerLeavesRoutes } from './routes/leaves';
import { registerAnalyticsRoutes } from './routes/analytics';
import { registerWaRoutes } from './routes/wa';
import { registerStaticRoutes } from './routes/static';

export type { WebAuth, WebRequest } from './auth';

export async function buildWebApp(): Promise<ReturnType<typeof Fastify>> {
  assertWebSecrets();

  const app = Fastify({
    logger: false,
    trustProxy: env.WEB_TRUST_PROXY,
    bodyLimit: 1_048_576,
  });

  await app.register(cookie, { hook: 'onRequest' });

  const redis = getRedisConnection();
  await app.register(rateLimit, { global: false, redis });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  app.addHook('onResponse', async (req, reply) => {
    const route = (req as { routerPath?: string }).routerPath ?? req.url.split('?')[0] ?? '';
    metrics.webHttpRequests.inc({
      method: req.method,
      route: route.slice(0, 80),
      status: String(reply.statusCode),
    });
  });

  await registerHealthRoutes(app);
  await registerAuthRoutes(app);
  await registerRemindersRoutes(app);
  await registerTeamsRoutes(app);
  await registerUsersRoutes(app);
  await registerDeliveriesRoutes(app);
  await registerNotificationsRoutes(app);
  await registerOpsRoutes(app);
  await registerApiKeysRoutes(app);
  await registerHolidaysRoutes(app);
  await registerLeavesRoutes(app);
  await registerAnalyticsRoutes(app);
  await registerWaRoutes(app);
  await registerStaticRoutes(app);

  return app;
}
