import http from 'node:http';
import { env } from './config/env';
import { getCurrentDate, getCurrentTime } from './config/time';
import { metrics } from './metrics';
import * as db from './db/database';
import { wa } from './modules/whatsapp';
import { clearPendingStates, handleMessage, setPendingReminder } from './modules/handler';
import { getSchedulerHealth, onReminderSent, startScheduler, stopScheduler } from './modules/scheduler';
import { configure, getStatusLabel, isSimulated } from './config/time';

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
`);
  process.exit(0);
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printHelpAndExit();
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

const healthServer = http.createServer(async (req, res) => {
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

  if (pathname === '/' || pathname === '/health') {
    const isWhatsAppReady = wa.getIsReady();
    const statusCode = isWhatsAppReady ? 200 : 503;
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        status: isWhatsAppReady ? 'healthy' : 'unhealthy',
        whatsapp: isWhatsAppReady ? 'connected' : 'disconnected',
        reconnectAttempts: wa.getReconnectAttempts(),
        outboundQueueDepth: wa.getOutboundQueueDepth(),
        scheduler: getSchedulerHealth(),
        time: getCurrentTime(),
        date: getCurrentDate(),
      }),
    );
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not Found');
});

async function boot(): Promise<void> {
  await db.connect();
  console.log(`[App] Mode: ${getStatusLabel()}`);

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
    startScheduler();
    if (isSimulated()) {
      console.log('[App] Simulation enabled.');
    }
  });

  healthServer.listen(env.PORT, env.HEALTH_BIND, () => {
    console.log(`[Health] listening on ${env.HEALTH_BIND}:${env.PORT}`);
  });

  const shutdown = async (): Promise<void> => {
    stopScheduler();
    await clearPendingStates();
    await wa.shutdown();
    await db.close();
    healthServer.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

boot().catch((error) => {
  console.error('[App] Boot failed', error);
  process.exit(1);
});

