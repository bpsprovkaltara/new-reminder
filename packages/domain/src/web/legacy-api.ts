import Fastify, { type FastifyBaseLogger, type FastifyError } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { env } from '../config/env';
import { metrics } from '../metrics';
import { logger } from '../logger';
import { getRedisConnection } from '../infra/redis';
import { assertWebSecrets } from './auth';
import { BODY_LIMIT_BYTES } from './http';
import { RATE_LIMIT_KEY_PREFIX } from './rate-limit';
import { registerRemindersRoutes } from './routes/reminders';
import { registerUsersRoutes } from './routes/users';
import { registerDeliveriesRoutes } from './routes/deliveries';
import { registerNotificationsRoutes } from './routes/notifications';
import { registerOpsRoutes } from './routes/ops';
import { registerApiKeysRoutes } from './routes/api-keys';
import { registerHolidaysRoutes } from './routes/holidays';
import { registerSettingsRoutes } from './routes/settings';
import { registerLeavesRoutes } from './routes/leaves';
import { registerAnalyticsRoutes } from './routes/analytics';
import { registerWaRoutes } from './routes/wa';

/** Generic snake_case codes for the global error handler — mirrors codes routes already send by hand. */
const HTTP_ERROR_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
};

/**
 * The API routes that TanStack Start does not serve yet (#97). `apps/server` sends
 * them here; the policies below are the Fastify twin of `withHttpPolicy`. Removed in #105.
 */
export async function buildLegacyApi(): Promise<ReturnType<typeof Fastify>> {
  assertWebSecrets();

  const app = Fastify({
    loggerInstance: logger.child({ layer: 'web' }) as FastifyBaseLogger,
    // Request logs would carry raw URLs (phone numbers); errors still go through req.log.
    disableRequestLogging: true,
    trustProxy: env.WEB_TRUST_PROXY,
    bodyLimit: BODY_LIMIT_BYTES,
  });

  await app.register(cookie, { hook: 'onRequest' });

  const redis = getRedisConnection();
  await app.register(rateLimit, {
    global: true,
    max: env.WEB_RATE_LIMIT_MAX,
    timeWindow: env.WEB_RATE_LIMIT_TIME_WINDOW_MS,
    redis,
    nameSpace: RATE_LIMIT_KEY_PREFIX,
  });

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err.validation) {
      reply.code(400).send({ error: 'validation_error' });
      return;
    }
    const statusCode =
      typeof err.statusCode === 'number' ? err.statusCode : 500;
    if (statusCode >= 400 && statusCode < 500) {
      reply
        .code(statusCode)
        .send({ error: HTTP_ERROR_CODES[statusCode] ?? 'bad_request' });
      return;
    }
    req.log.error({ err }, '[web] unhandled error');
    reply.code(500).send({ error: 'internal_error' });
  });

  // Routes with `schema: { body: ... }` (Tahap 1b) validate against `type: 'object'`
  // during Fastify's `preValidation -> Validation -> preHandler` lifecycle — i.e.
  // BEFORE requireReadHook/requireWriteHook run. A request sent with no body at all
  // leaves `req.body` as `undefined`, which fails that object check and would turn
  // `401 unauthorized` (guard) into `400 validation_error` for any unauthenticated,
  // bodyless request to a schema'd route. Defaulting to `{}` here keeps schema
  // validation a no-op for a missing body, exactly like before this hook existed,
  // without touching the guard/preHandler structure itself.
  app.addHook('preValidation', async (req) => {
    if (req.body === undefined) req.body = {};
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (env.WEB_COOKIE_SECURE) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
  });

  app.addHook('onResponse', async (req, reply) => {
    // Route template, never the raw URL: raw paths carry phone numbers and are unbounded.
    const route = req.routeOptions.url ?? 'unmatched';
    metrics.webHttpRequests.inc({
      method: req.method,
      route: route.slice(0, 80),
      status: String(reply.statusCode),
    });
  });

  await registerRemindersRoutes(app);
  await registerUsersRoutes(app);
  await registerDeliveriesRoutes(app);
  await registerNotificationsRoutes(app);
  await registerOpsRoutes(app);
  await registerApiKeysRoutes(app);
  await registerHolidaysRoutes(app);
  await registerSettingsRoutes(app);
  await registerLeavesRoutes(app);
  await registerAnalyticsRoutes(app);
  await registerWaRoutes(app);
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (_req, reply) => reply.code(404).send({ error: 'not_found' }));

  return app;
}
