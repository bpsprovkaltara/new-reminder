"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_http_1 = __importDefault(require("node:http"));
const env_1 = require("./config/env");
const time_1 = require("./config/time");
const metrics_1 = require("./metrics");
const db = __importStar(require("./db/database"));
const prisma_1 = require("./infra/prisma");
const redis_1 = require("./infra/redis");
const whatsapp_1 = require("./modules/whatsapp");
const handler_1 = require("./modules/handler");
const scheduler_1 = require("./modules/scheduler");
const time_2 = require("./config/time");
const reminder_queue_1 = require("./queues/reminder-queue");
function printHelpAndExit() {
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
const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--time' && args[i + 1])
        opts.time = args[++i];
    else if (args[i] === '--date' && args[i + 1])
        opts.date = args[++i];
    else if (args[i] === '--day' && args[i + 1])
        opts.day = args[++i];
    else if (args[i] === '--speed' && args[i + 1])
        opts.speed = args[++i];
}
(0, time_2.configure)(opts);
async function checkReadiness(role) {
    const detail = {};
    try {
        await (0, prisma_1.getPrisma)().$queryRaw `SELECT 1`;
        detail.db = 'ok';
    }
    catch {
        detail.db = 'fail';
        return { ok: false, detail };
    }
    try {
        const pong = await (0, redis_1.getRedisConnection)().ping();
        detail.redis = pong === 'PONG' ? 'ok' : 'fail';
        if (detail.redis !== 'ok')
            return { ok: false, detail };
    }
    catch {
        detail.redis = 'fail';
        return { ok: false, detail };
    }
    if (role === 'scheduler' || role === 'web') {
        detail.whatsapp = role === 'web' ? 'skipped_web_role' : 'skipped_scheduler_role';
        return { ok: true, detail };
    }
    detail.whatsapp = whatsapp_1.wa.getIsReady() ? 'ok' : 'fail';
    if (detail.whatsapp !== 'ok')
        return { ok: false, detail };
    return { ok: true, detail };
}
function createHealthServer(role) {
    return node_http_1.default.createServer(async (req, res) => {
        const pathname = (() => {
            try {
                return new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
            }
            catch {
                return '/';
            }
        })();
        if (pathname === '/metrics') {
            const body = await metrics_1.metrics.register.metrics();
            res.writeHead(200, { 'Content-Type': metrics_1.metrics.register.contentType });
            res.end(body);
            return;
        }
        if (pathname === '/livez') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'live', role: env_1.env.REMINDER_ROLE }));
            return;
        }
        if (pathname === '/readyz') {
            const { ok, detail } = await checkReadiness(role);
            res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: ok ? 'ready' : 'not_ready', role: env_1.env.REMINDER_ROLE, checks: detail }));
            return;
        }
        if (pathname === '/' || pathname === '/health') {
            const { ok, detail } = await checkReadiness(role);
            const statusCode = ok ? 200 : 503;
            const waReady = role === 'scheduler' || role === 'web' ? false : whatsapp_1.wa.getIsReady();
            res.writeHead(statusCode, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                status: ok ? 'healthy' : 'unhealthy',
                role: env_1.env.REMINDER_ROLE,
                checks: detail,
                whatsapp: waReady ? 'connected' : 'disconnected',
                reconnectAttempts: role === 'scheduler' || role === 'web' ? 0 : whatsapp_1.wa.getReconnectAttempts(),
                outboundQueueDepth: role === 'scheduler' || role === 'web' ? 0 : whatsapp_1.wa.getOutboundQueueDepth(),
                scheduler: (0, scheduler_1.getSchedulerHealth)(),
                time: (0, time_1.getCurrentTime)(),
                date: (0, time_1.getCurrentDate)(),
            }));
            return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('Not Found');
    });
}
async function bootSchedulerOnly() {
    await db.connect();
    if (!env_1.env.REDIS_URL.trim())
        throw new Error('REDIS_URL is required (BullMQ)');
    (0, redis_1.getRedisConnection)();
    console.log(`[App] Scheduler role | ${(0, time_2.getStatusLabel)()}`);
    const healthServer = createHealthServer('scheduler');
    healthServer.listen(env_1.env.PORT, env_1.env.HEALTH_BIND, () => {
        console.log(`[Health] scheduler listening on ${env_1.env.HEALTH_BIND}:${env_1.env.PORT}`);
    });
    (0, scheduler_1.startScheduler)();
    if ((0, time_2.isSimulated)())
        console.log('[App] Simulation enabled.');
    const shutdown = async () => {
        (0, scheduler_1.stopScheduler)();
        await (0, redis_1.closeRedis)();
        await db.close();
        healthServer.close();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
}
async function bootWorkerOnly() {
    await db.connect();
    if (!env_1.env.REDIS_URL.trim())
        throw new Error('REDIS_URL is required (BullMQ)');
    (0, redis_1.getRedisConnection)();
    console.log(`[App] Worker role | ${(0, time_2.getStatusLabel)()}`);
    const healthServer = createHealthServer('worker');
    healthServer.listen(env_1.env.PORT, env_1.env.HEALTH_BIND, () => {
        console.log(`[Health] worker listening on ${env_1.env.HEALTH_BIND}:${env_1.env.PORT}`);
    });
    whatsapp_1.wa.createClient();
    (0, scheduler_1.onReminderSent)((phone, reminderId) => {
        void (0, handler_1.setPendingReminder)(phone, reminderId);
    });
    whatsapp_1.wa.onMessage(async (msg) => {
        try {
            await (0, handler_1.handleMessage)(msg);
        }
        catch (error) {
            metrics_1.metrics.handlerErrors.inc();
            console.error('[Handler] Error', error);
        }
    });
    whatsapp_1.wa.onReady(async () => {
        (0, reminder_queue_1.startReminderWorker)();
        if ((0, time_2.isSimulated)())
            console.log('[App] Simulation enabled.');
    });
    const shutdown = async () => {
        await (0, reminder_queue_1.closeReminderQueue)();
        await (0, handler_1.clearPendingStates)();
        await whatsapp_1.wa.shutdown();
        await (0, redis_1.closeRedis)();
        await db.close();
        healthServer.close();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
}
async function bootMonolith() {
    await db.connect();
    if (!env_1.env.REDIS_URL.trim())
        throw new Error('REDIS_URL is required (BullMQ)');
    (0, redis_1.getRedisConnection)();
    console.log(`[App] Mode: ${(0, time_2.getStatusLabel)()} (monolith)`);
    const healthServer = createHealthServer('all');
    healthServer.listen(env_1.env.PORT, env_1.env.HEALTH_BIND, () => {
        console.log(`[Health] listening on ${env_1.env.HEALTH_BIND}:${env_1.env.PORT}`);
    });
    whatsapp_1.wa.createClient();
    (0, scheduler_1.onReminderSent)((phone, reminderId) => {
        void (0, handler_1.setPendingReminder)(phone, reminderId);
    });
    whatsapp_1.wa.onMessage(async (msg) => {
        try {
            await (0, handler_1.handleMessage)(msg);
        }
        catch (error) {
            metrics_1.metrics.handlerErrors.inc();
            console.error('[Handler] Error', error);
        }
    });
    whatsapp_1.wa.onReady(async () => {
        (0, reminder_queue_1.startReminderWorker)();
        (0, scheduler_1.startScheduler)();
        if ((0, time_2.isSimulated)())
            console.log('[App] Simulation enabled.');
    });
    const shutdown = async () => {
        (0, scheduler_1.stopScheduler)();
        await (0, reminder_queue_1.closeReminderQueue)();
        await (0, handler_1.clearPendingStates)();
        await whatsapp_1.wa.shutdown();
        await (0, redis_1.closeRedis)();
        await db.close();
        healthServer.close();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
}
async function bootWebOnly() {
    if (env_1.env.SENTRY_DSN_WEB.trim()) {
        try {
            const Sentry = await Promise.resolve().then(() => __importStar(require('@sentry/node')));
            Sentry.init({ dsn: env_1.env.SENTRY_DSN_WEB, tracesSampleRate: 0.1 });
        }
        catch (err) {
            console.warn('[Web] Sentry init failed', err);
        }
    }
    await db.connect();
    if (!env_1.env.REDIS_URL.trim())
        throw new Error('REDIS_URL is required for web (rate limit + queue)');
    (0, redis_1.getRedisConnection)();
    console.log(`[App] Web role | ${(0, time_2.getStatusLabel)()}`);
    const { buildWebApp } = await Promise.resolve().then(() => __importStar(require('./web/server')));
    const app = await buildWebApp();
    await app.listen({ port: env_1.env.PORT, host: env_1.env.HEALTH_BIND });
    console.log(`[Web] listening on ${env_1.env.HEALTH_BIND}:${env_1.env.PORT}`);
    const shutdown = async () => {
        await app.close();
        await (0, reminder_queue_1.closeReminderQueue)();
        await (0, redis_1.closeRedis)();
        await db.close();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
}
async function boot() {
    switch (env_1.env.REMINDER_ROLE) {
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
