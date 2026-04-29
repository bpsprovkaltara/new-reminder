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
const whatsapp_1 = require("./modules/whatsapp");
const handler_1 = require("./modules/handler");
const scheduler_1 = require("./modules/scheduler");
const time_2 = require("./config/time");
function printHelpAndExit() {
    console.log(`
Reminder Presensi BPS - Baileys (new-reminder)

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
const healthServer = node_http_1.default.createServer(async (req, res) => {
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
    if (pathname === '/' || pathname === '/health') {
        const isWhatsAppReady = whatsapp_1.wa.getIsReady();
        const statusCode = isWhatsAppReady ? 200 : 503;
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            status: isWhatsAppReady ? 'healthy' : 'unhealthy',
            whatsapp: isWhatsAppReady ? 'connected' : 'disconnected',
            reconnectAttempts: whatsapp_1.wa.getReconnectAttempts(),
            outboundQueueDepth: whatsapp_1.wa.getOutboundQueueDepth(),
            scheduler: (0, scheduler_1.getSchedulerHealth)(),
            time: (0, time_1.getCurrentTime)(),
            date: (0, time_1.getCurrentDate)(),
        }));
        return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not Found');
});
async function boot() {
    await db.connect();
    console.log(`[App] Mode: ${(0, time_2.getStatusLabel)()}`);
    whatsapp_1.wa.createClient();
    (0, scheduler_1.onReminderSent)((phone, type) => {
        void (0, handler_1.setPendingReminder)(phone, type);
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
        (0, scheduler_1.startScheduler)();
        if ((0, time_2.isSimulated)()) {
            console.log('[App] Simulation enabled.');
        }
    });
    healthServer.listen(env_1.env.PORT, env_1.env.HEALTH_BIND, () => {
        console.log(`[Health] listening on ${env_1.env.HEALTH_BIND}:${env_1.env.PORT}`);
    });
    const shutdown = async () => {
        (0, scheduler_1.stopScheduler)();
        await (0, handler_1.clearPendingStates)();
        await whatsapp_1.wa.shutdown();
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
