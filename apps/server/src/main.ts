import { env } from '@new-reminder/domain/config/env';
import { getStatusLabel, isSimulated } from '@new-reminder/domain/config/time';
import { metrics } from '@new-reminder/domain/metrics';
import * as db from '@new-reminder/domain/db/database';
import { getRedisConnection, closeRedis } from '@new-reminder/domain/infra/redis';
import { wa } from '@new-reminder/domain/modules/whatsapp';
import { handleMessage } from '@new-reminder/domain/modules/handler';
import {
  startScheduler,
  stopScheduler,
} from '@new-reminder/domain/modules/scheduler';
import {
  startReminderWorker,
  closeReminderQueue,
} from '@new-reminder/domain/queues/reminder-queue';
import {
  startNotificationWorker,
  startNotificationWebhookWorker,
  closeNotificationQueue,
} from '@new-reminder/domain/queues/notification-queue';
import { errorResponse } from '@new-reminder/domain/web/http';
import { logger } from '@new-reminder/domain/logger';
import { runShutdown, type ShutdownStep } from '@new-reminder/domain/infra/shutdown';
import { createHealthHandler } from './health-handler';

/** Under Docker's default 10s stop grace period, before SIGKILL. */
const SHUTDOWN_DEADLINE_MS = 8_000;
/**
 * Bun closes a connection after 10 s without data, also while a handler is still
 * working; a Menara or holiday sync takes longer. 255 is the most Bun accepts.
 */
const IDLE_TIMEOUT_SECONDS = 255;

/** Only for the `web` and `all` roles: the import loads the whole Start bundle. */
async function loadWebHandler() {
  const entry = new URL('../../web/dist/server/server.js', import.meta.url).href;
  const [{ createWebHandler }, { default: start }] = await Promise.all([import('./web-handler'), import(entry)]);
  return createWebHandler(start);
}

async function bootstrap(): Promise<void> {
  const role = env.REMINDER_ROLE;
  const needsWeb = role === 'web' || role === 'all';
  const needsScheduler = role === 'scheduler' || role === 'all';
  const needsWorker = role === 'worker' || role === 'all';

  if (!env.DATABASE_URL.trim()) throw new Error('DATABASE_URL is required');
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  logger.info(`[App] role=${role} | ${getStatusLabel()}`);

  if (needsWeb && env.SENTRY_DSN_WEB.trim()) {
    try {
      const Sentry = await import('@sentry/node');
      Sentry.init({ dsn: env.SENTRY_DSN_WEB, tracesSampleRate: 0.1 });
    } catch (err) {
      logger.warn({ error: err }, '[Web] Sentry init failed');
    }
  }
  const handle = needsWeb ? await loadWebHandler() : createHealthHandler({ ownsWhatsapp: needsWorker });
  const http = Bun.serve({
    port: env.PORT,
    hostname: env.HEALTH_BIND,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    fetch: (request, server) => handle(request, { address: server.requestIP(request)?.address ?? '' }),
    error: errorResponse,
  });
  logger.info(`[Http] role=${role} listening on ${env.HEALTH_BIND}:${env.PORT}`);

  if (needsWorker) {
    // Start shared queue consumers once per worker process before any bot is ready
    // so webhook callbacks and deadline expiries progress even with all bots offline.
    startReminderWorker();
    startNotificationWorker();
    startNotificationWebhookWorker();
    if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
      logger.warn(
        '[Notify] NOTIFY_WEBHOOK_SECRET is empty — only applications with their own webhook secret can use callbacks; others are refused with callback_secret_missing',
      );
    }
    wa.onMessage(async (msg) => {
      try {
        await handleMessage(msg);
      } catch (error) {
        metrics.handlerErrors.inc();
        logger.error({ error }, '[Handler] Error');
      }
    });
    const defaultBot = await db.getWhatsappBotById('bot_default').catch(() => null);
    if (!defaultBot || defaultBot.status !== 'disabled') {
      wa.createClient();
    } else {
      logger.info('[App] Skipping default WhatsApp bot connect because bot_default is disabled');
    }
    void wa.startAllEnabledBotSessions().catch((error: unknown) => {
      logger.error({ error }, '[App] Failed starting secondary bot sessions');
    });
  }

  if (needsScheduler) startScheduler();
  if (isSimulated()) logger.info('[App] Simulation enabled.');

  let shuttingDown = false;
  const shutdown = async (exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    // HTTP first so no request re-opens a closed queue; workers drain while WhatsApp is still up.
    const steps: ShutdownStep[] = [{ label: 'close http', run: () => http.stop() }];
    if (needsScheduler) steps.push({ label: 'stop scheduler', run: stopScheduler });
    if (needsWeb || needsWorker) {
      steps.push({ label: 'close reminder queue', run: closeReminderQueue });
      steps.push({ label: 'close notification queue', run: closeNotificationQueue });
    }
    if (needsWorker) steps.push({ label: 'close whatsapp', run: () => wa.shutdown() });
    steps.push({ label: 'close redis', run: closeRedis });
    steps.push({ label: 'close db', run: () => db.close() });
    const finished = await runShutdown(steps, SHUTDOWN_DEADLINE_MS);
    process.exit(finished ? exitCode : 1);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  process.on('unhandledRejection', (reason) => {
    logger.error({ error: reason }, '[App] Unhandled rejection; shutting down');
    void shutdown(1);
  });
  process.on('uncaughtException', (error) => {
    logger.error({ error }, '[App] Uncaught exception; shutting down');
    void shutdown(1);
  });
}

bootstrap().catch((error: unknown) => {
  logger.error({ error }, '[App] Boot failed');
  process.exit(1);
});
