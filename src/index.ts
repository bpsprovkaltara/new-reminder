import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import QRCode from 'qrcode';
import { env } from './config/env';
import { getCurrentDate, getCurrentTime } from './config/time';
import { metrics } from './metrics';
import * as db from './db/database';
import { getPrisma } from './infra/prisma';
import { getRedisConnection, closeRedis } from './infra/redis';
import { wa } from './modules/whatsapp';
import { clearPendingStates, handleMessage, setPendingReminder } from './modules/handler';
import { getSchedulerHealth, onReminderSent, startScheduler, stopScheduler } from './modules/scheduler';
import { configure, getStatusLabel, isSimulated } from './config/time';
import { startReminderWorker, closeReminderQueue } from './queues/reminder-queue';
import {
  startNotificationWorker,
  startNotificationWebhookWorker,
  closeNotificationQueue,
} from './queues/notification-queue';

function printHelpAndExit(): void {
  console.log(`
Reminder Kegiatan BPS - Baileys (new-reminder)

Usage:
  npm start -- [options]

Options:
  --time HH:MM
  --date YYYY-MM-DD
  --day 0-6
  --speed N

REMINDER_ROLE:
  all (default) — scheduler + WhatsApp + queue worker in one process
  scheduler — HTTP + enqueue jobs only (needs separate worker)
  worker    — WhatsApp + BullMQ consumer only
  web       — dashboard + REST API (no Baileys)
`);
  process.exit(0);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelpAndExit();
}

function appendAgentDebugLog(payload: Record<string, unknown>): void {
  const line = JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...payload }) + '\n';
  try {
    const p = path.join(__dirname, '..', '.cursor', 'debug-8ff4b0.log');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.appendFileSync(p, line, 'utf8');
  } catch {
    /* ignore */
  }
}

const args = process.argv.slice(2);
const opts: { time?: string; date?: string; day?: string; speed?: string } = {};
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--time' && args[i + 1]) opts.time = args[++i];
  else if (args[i] === '--date' && args[i + 1]) opts.date = args[++i];
  else if (args[i] === '--day' && args[i + 1]) opts.day = args[++i];
  else if (args[i] === '--speed' && args[i + 1]) opts.speed = args[++i];
}

configure(opts);

type ReadinessRole = 'all' | 'scheduler' | 'worker' | 'web';

async function checkReadiness(role: ReadinessRole): Promise<{ ok: boolean; detail: Record<string, string> }> {
  const detail: Record<string, string> = {};
  try {
    await getPrisma().$queryRaw`SELECT 1`;
    detail.db = 'ok';
  } catch {
    detail.db = 'fail';
    return { ok: false, detail };
  }
  try {
    const pong = await getRedisConnection().ping();
    detail.redis = pong === 'PONG' ? 'ok' : 'fail';
    if (detail.redis !== 'ok') return { ok: false, detail };
  } catch {
    detail.redis = 'fail';
    return { ok: false, detail };
  }
  if (role === 'scheduler' || role === 'web') {
    detail.whatsapp = role === 'web' ? 'skipped_web_role' : 'skipped_scheduler_role';
    return { ok: true, detail };
  }
  detail.whatsapp = wa.getIsReady() ? 'ok' : 'fail';
  if (detail.whatsapp !== 'ok') return { ok: false, detail };
  return { ok: true, detail };
}

function createHealthServer(role: ReadinessRole): http.Server {
  return http.createServer(async (req, res) => {
    const pathname = (() => {
      try {
        return new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      } catch {
        return '/';
      }
    })();

    if (pathname === '/metrics') {
      const body = await metrics.register.metrics();
      res.writeHead(200, { 'Content-Type': metrics.register.contentType });
      res.end(body);
      return;
    }

    if (pathname === '/livez') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'live', role: env.REMINDER_ROLE }));
      return;
    }

    if (pathname === '/readyz') {
      const { ok, detail } = await checkReadiness(role);
      res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: ok ? 'ready' : 'not_ready', role: env.REMINDER_ROLE, checks: detail }));
      return;
    }

    if (pathname === '/' || pathname === '/health') {
      const { ok, detail } = await checkReadiness(role);
      const statusCode = ok ? 200 : 503;
      const waReady = role === 'scheduler' || role === 'web' ? false : wa.getIsReady();
      res.writeHead(statusCode, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: ok ? 'healthy' : 'unhealthy',
          role: env.REMINDER_ROLE,
          checks: detail,
          whatsapp: waReady ? 'connected' : 'disconnected',
          reconnectAttempts: role === 'scheduler' || role === 'web' ? 0 : wa.getReconnectAttempts(),
          outboundQueueDepth: role === 'scheduler' || role === 'web' ? 0 : wa.getOutboundQueueDepth(),
          adminPhone: role === 'scheduler' || role === 'web' ? null : wa.getAdminPhone(),
          pairing: role === 'scheduler' || role === 'web'
            ? { enabled: false, phone: null, code: null, generatedAt: null }
            : wa.getPairingStatus(),
          qrPending: role === 'scheduler' || role === 'web' ? false : !!wa.getQr().qr,
          scheduler: getSchedulerHealth(),
          time: getCurrentTime(),
          date: getCurrentDate(),
        }),
      );
      return;
    }

    if (pathname === '/wa/qr') {
      if (role === 'scheduler' || role === 'web') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ connected: false, qr: null, dataUrl: null, generatedAt: null, pairing: { enabled: false, phone: null, code: null, generatedAt: null } }));
        return;
      }
      const { qr, generatedAt } = wa.getQr();
      let dataUrl: string | null = null;
      if (qr) {
        try {
          dataUrl = await QRCode.toDataURL(qr);
        } catch {
          dataUrl = null;
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        connected: wa.getIsReady(),
        qr,
        dataUrl,
        generatedAt,
        pairing: wa.getPairingStatus(),
      }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
  });
}

async function bootSchedulerOnly(): Promise<void> {
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  console.log(`[App] Scheduler role | ${getStatusLabel()}`);

  const healthServer = createHealthServer('scheduler');
  healthServer.listen(env.PORT, env.HEALTH_BIND, () => {
    console.log(`[Health] scheduler listening on ${env.HEALTH_BIND}:${env.PORT}`);
  });

  startScheduler();
  if (isSimulated()) console.log('[App] Simulation enabled.');

  const shutdown = async (): Promise<void> => {
    stopScheduler();
    await closeRedis();
    await db.close();
    healthServer.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function bootWorkerOnly(): Promise<void> {
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  console.log(`[App] Worker role | ${getStatusLabel()}`);

  const healthServer = createHealthServer('worker');
  healthServer.listen(env.PORT, env.HEALTH_BIND, () => {
    console.log(`[Health] worker listening on ${env.HEALTH_BIND}:${env.PORT}`);
  });

  wa.createClient();
  onReminderSent((phone, reminderId) => {
    void setPendingReminder(phone, reminderId);
  });
  wa.onMessage(async (msg) => {
    try {
      await handleMessage(msg);
    } catch (error) {
      metrics.handlerErrors.inc();
      console.error('[Handler] Error', error);
    }
  });

  wa.onReady(async () => {
    startReminderWorker();
    startNotificationWorker();
    startNotificationWebhookWorker();
    if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
      console.error('[Notify] NOTIFY_WEBHOOK_SECRET is empty — status callbacks DISABLED; callers will never receive SENT/FAILED updates');
    }
    if (isSimulated()) console.log('[App] Simulation enabled.');
  });

  const shutdown = async (): Promise<void> => {
    await closeReminderQueue();
    await closeNotificationQueue();
    await clearPendingStates();
    await wa.shutdown();
    await closeRedis();
    await db.close();
    healthServer.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function bootMonolith(): Promise<void> {
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required (BullMQ)');
  getRedisConnection();
  console.log(`[App] Mode: ${getStatusLabel()} (monolith)`);

  const healthServer = createHealthServer('all');
  healthServer.listen(env.PORT, env.HEALTH_BIND, () => {
    console.log(`[Health] listening on ${env.HEALTH_BIND}:${env.PORT}`);
  });

  wa.createClient();
  onReminderSent((phone, reminderId) => {
    void setPendingReminder(phone, reminderId);
  });
  wa.onMessage(async (msg) => {
    try {
      await handleMessage(msg);
    } catch (error) {
      metrics.handlerErrors.inc();
      console.error('[Handler] Error', error);
    }
  });

  wa.onReady(async () => {
    startReminderWorker();
    startNotificationWorker();
    startNotificationWebhookWorker();
    startScheduler();
    if (!env.NOTIFY_WEBHOOK_SECRET.trim()) {
      console.error('[Notify] NOTIFY_WEBHOOK_SECRET is empty — status callbacks DISABLED; callers will never receive SENT/FAILED updates');
    }
    if (isSimulated()) console.log('[App] Simulation enabled.');
  });

  const shutdown = async (): Promise<void> => {
    stopScheduler();
    await closeReminderQueue();
    await closeNotificationQueue();
    await clearPendingStates();
    await wa.shutdown();
    await closeRedis();
    await db.close();
    healthServer.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function bootWebOnly(): Promise<void> {
  if (env.SENTRY_DSN_WEB.trim()) {
    try {
      const Sentry = await import('@sentry/node');
      Sentry.init({ dsn: env.SENTRY_DSN_WEB, tracesSampleRate: 0.1 });
    } catch (err) {
      console.warn('[Web] Sentry init failed', err);
    }
  }
  await db.connect();
  if (!env.REDIS_URL.trim()) throw new Error('REDIS_URL is required for web (rate limit + queue)');
  getRedisConnection();
  console.log(`[App] Web role | ${getStatusLabel()}`);
  const { buildWebApp } = await import('./web/server');
  const app = await buildWebApp();
  await app.listen({ port: env.PORT, host: env.HEALTH_BIND });
  const bootPayload = {
    location: 'src/index.ts:bootWebOnly',
    message: 'Fastify web role bound',
    hypothesisId: 'H2',
    runId: 'post-fix',
    data: { port: env.PORT, host: env.HEALTH_BIND, reminderRole: env.REMINDER_ROLE },
  };
  appendAgentDebugLog(bootPayload);
  // #region agent log
  void fetch('http://127.0.0.1:7265/ingest/f2a0efde-ccfa-47b4-8115-bb8fe703d466', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Debug-Session-Id': '8ff4b0' },
    body: JSON.stringify({ sessionId: '8ff4b0', timestamp: Date.now(), ...bootPayload }),
  }).catch(() => {});
  // #endregion
  console.log(`[Web] listening on ${env.HEALTH_BIND}:${env.PORT}`);
  const shutdown = async (): Promise<void> => {
    await app.close();
    await closeReminderQueue();
    await closeNotificationQueue();
    await closeRedis();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

async function boot(): Promise<void> {
  switch (env.REMINDER_ROLE) {
    case 'scheduler':
      await bootSchedulerOnly();
      break;
    case 'worker':
      await bootWorkerOnly();
      break;
    case 'web':
      await bootWebOnly();
      break;
    default:
      await bootMonolith();
  }
}

boot().catch((error) => {
  console.error('[App] Boot failed', error);
  process.exit(1);
});
