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
exports._test = exports.wa = void 0;
const node_path_1 = __importDefault(require("node:path"));
const qrcode_terminal_1 = __importDefault(require("qrcode-terminal"));
const baileys_1 = __importStar(require("@whiskeysockets/baileys"));
const boom_1 = require("@hapi/boom");
const pino_1 = __importDefault(require("pino"));
const env_1 = require("../config/env");
const defaults_1 = require("../config/defaults");
const time_1 = require("../config/time");
const logger_1 = require("../logger");
const metrics_1 = require("../metrics");
const db = __importStar(require("../db/database"));
let sock = null;
let isReady = false;
let adminPhone = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 8;
const BASE_RECONNECT_MS = 15000;
let reconnectTimer = null;
let reconnectBusy = false;
let saveCredsRef = null;
const readyCallbacks = new Set();
const messageCallbacks = new Set();
let socketGeneration = 0;
let outboundActive = 0;
let outboundLastRunAt = 0;
const outboundQueue = [];
function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
function reconnectDelayMs() {
    const exp = Math.min(6, Math.max(0, reconnectAttempts - 1));
    return Math.min(5 * 60 * 1000, BASE_RECONNECT_MS * 2 ** exp);
}
function outboundJitterMs() {
    const max = Math.max(0, env_1.env.OUTBOUND_JITTER_MS);
    if (max === 0)
        return 0;
    return Math.floor(Math.random() * (max + 1));
}
function runOutboundQueue() {
    while (outboundActive < Math.max(1, env_1.env.OUTBOUND_CONCURRENCY) && outboundQueue.length > 0) {
        const next = outboundQueue.shift();
        if (!next)
            break;
        outboundActive += 1;
        metrics_1.metrics.outboundQueueDepth.set(outboundQueue.length);
        next();
    }
}
function enqueueOutbound(task) {
    return new Promise((resolve, reject) => {
        outboundQueue.push(() => {
            const now = Date.now();
            const gapMs = Math.max(0, env_1.env.OUTBOUND_MIN_DELAY_MS + outboundJitterMs() - (now - outboundLastRunAt));
            const run = () => {
                outboundLastRunAt = Date.now();
                task()
                    .then(resolve)
                    .catch(reject)
                    .finally(() => {
                    outboundActive = Math.max(0, outboundActive - 1);
                    metrics_1.metrics.outboundQueueDepth.set(outboundQueue.length);
                    runOutboundQueue();
                });
            };
            if (gapMs > 0) {
                setTimeout(run, gapMs);
            }
            else {
                run();
            }
        });
        metrics_1.metrics.outboundQueueDepth.set(outboundQueue.length);
        runOutboundQueue();
    });
}
function getAuthDir() {
    return node_path_1.default.resolve(__dirname, '..', '..', env_1.env.BAILEYS_AUTH_DIR || '.baileys_auth');
}
function phoneToJid(phone) {
    if (phone.includes('@'))
        return phone;
    return `${phone}@s.whatsapp.net`;
}
function jidToPhone(jid) {
    const decoded = (0, baileys_1.jidDecode)(jid);
    const user = decoded?.user ?? jid.split('@')[0] ?? '';
    return user.startsWith('0') ? `62${user.slice(1)}` : user;
}
function parseNativeFlowId(nativeFlow) {
    if (!nativeFlow)
        return null;
    if (nativeFlow.paramsJson) {
        try {
            const parsed = JSON.parse(nativeFlow.paramsJson);
            return parsed.id ?? parsed.button_id ?? parsed.response_json?.id ?? nativeFlow.name ?? null;
        }
        catch {
            return nativeFlow.name ?? null;
        }
    }
    return nativeFlow.name ?? null;
}
function extractTextFromBaileysMessage(m) {
    const msg = m.message;
    if (!msg)
        return '';
    return (msg.conversation
        ?? msg.extendedTextMessage?.text
        ?? msg.imageMessage?.caption
        ?? msg.videoMessage?.caption
        ?? '').trim();
}
function extractInteractiveIdFromBaileysMessage(m) {
    const msg = m.message;
    if (!msg)
        return null;
    return (msg.buttonsResponseMessage?.selectedButtonId
        ?? msg.listResponseMessage?.singleSelectReply?.selectedRowId
        ?? msg.templateButtonReplyMessage?.selectedId
        ?? parseNativeFlowId(msg.interactiveResponseMessage?.nativeFlowResponseMessage)
        ?? null);
}
function mapMessageType(m) {
    if (!m.message)
        return 'unknown';
    if (m.message.buttonsResponseMessage)
        return 'buttons_response';
    if (m.message.listResponseMessage)
        return 'list_response';
    if (m.message.conversation || m.message.extendedTextMessage)
        return 'text';
    return 'other';
}
function normalizeIncomingMessage(m) {
    const from = m.key.remoteJid ?? '';
    const fromPhone = jidToPhone(from);
    const interactiveId = extractInteractiveIdFromBaileysMessage(m);
    const textBody = extractTextFromBaileysMessage(m);
    const body = interactiveId ?? textBody;
    return {
        id: m.key.id ?? '',
        from,
        body,
        type: mapMessageType(m),
        selectedButtonId: m.message?.buttonsResponseMessage?.selectedButtonId ?? null,
        selectedRowId: m.message?.listResponseMessage?.singleSelectReply?.selectedRowId ?? null,
        raw: m,
        getContact: async () => ({
            number: fromPhone,
            id: { user: fromPhone },
        }),
        reply: async (text) => sendMessage(fromPhone, text, { quoted: m }),
    };
}
function getDisconnectStatusCode(error) {
    return error instanceof boom_1.Boom
        ? error.output?.statusCode
        : error?.output?.statusCode;
}
async function notifyAdmins(type) {
    const template = defaults_1.defaults.MESSAGES[type];
    if (!template)
        return;
    const message = template.replace('{time}', (0, time_1.getCurrentTime)());
    await sleep(1500);
    const targets = new Set();
    if (defaults_1.defaults.PRIMARY_ADMIN)
        targets.add(defaults_1.defaults.PRIMARY_ADMIN);
    try {
        const admins = await db.getAllAdmins();
        for (const admin of admins) {
            if (admin.phone)
                targets.add(admin.phone);
        }
    }
    catch (error) {
        logger_1.logger.warn({ error }, '[WhatsApp] Failed to fetch admins for notification');
    }
    for (const phone of targets) {
        await sendMessage(phone, message);
    }
}
async function sendToAdmins(text) {
    const targets = new Set();
    if (defaults_1.defaults.PRIMARY_ADMIN)
        targets.add(defaults_1.defaults.PRIMARY_ADMIN);
    try {
        const admins = await db.getAllAdmins();
        for (const admin of admins) {
            if (admin.phone)
                targets.add(admin.phone);
        }
    }
    catch (error) {
        logger_1.logger.warn({ error }, '[WhatsApp] Failed to fetch admins for broadcast');
    }
    for (const phone of targets) {
        await sendMessage(phone, text);
    }
}
async function connectSocket() {
    const { state, saveCreds } = await (0, baileys_1.useMultiFileAuthState)(getAuthDir());
    saveCredsRef = saveCreds;
    const baileysLogger = (0, pino_1.default)({ level: env_1.env.LOG_LEVEL || 'info' });
    const generation = socketGeneration + 1;
    socketGeneration = generation;
    const previousSock = sock;
    if (previousSock?.ev?.removeAllListeners) {
        previousSock.ev.removeAllListeners('creds.update');
        previousSock.ev.removeAllListeners('connection.update');
        previousSock.ev.removeAllListeners('messages.upsert');
    }
    if (previousSock?.end) {
        try {
            previousSock.end(new Error('Replacing socket'));
        }
        catch {
            // Ignore best-effort socket shutdown failures.
        }
    }
    sock = (0, baileys_1.default)({
        auth: {
            creds: state.creds,
            keys: (0, baileys_1.makeCacheableSignalKeyStore)(state.keys, baileysLogger),
        },
        logger: baileysLogger,
        printQRInTerminal: false,
        browser: ['Reminder BPS Kaltara', 'Chrome', '1.0.0'],
    });
    sock.ev.on('creds.update', async () => {
        if (generation !== socketGeneration)
            return;
        if (saveCredsRef)
            await saveCredsRef();
    });
    sock.ev.on('connection.update', async (update) => {
        if (generation !== socketGeneration)
            return;
        const { connection, lastDisconnect, qr } = update;
        if (qr && env_1.env.BAILEYS_PRINT_QR_IN_TERMINAL) {
            qrcode_terminal_1.default.generate(qr, { small: true });
        }
        if (connection === 'open') {
            isReady = true;
            reconnectAttempts = 0;
            reconnectBusy = false;
            metrics_1.metrics.reconnectSuccess.inc();
            const userJid = sock?.user?.id;
            adminPhone = userJid ? jidToPhone(userJid) : null;
            await notifyAdmins('BOT_STARTED');
            for (const callback of readyCallbacks) {
                await callback();
            }
        }
        if (connection === 'close') {
            const wasReady = isReady;
            isReady = false;
            if (wasReady)
                await notifyAdmins('BOT_STOPPED');
            const statusCode = getDisconnectStatusCode(lastDisconnect?.error);
            if (statusCode === baileys_1.DisconnectReason.loggedOut) {
                logger_1.logger.error('[WhatsApp] Logged out; reconnect is disabled until re-auth');
                return;
            }
            scheduleReconnect();
        }
    });
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (generation !== socketGeneration)
            return;
        if (type !== 'notify')
            return;
        for (const message of messages) {
            if (message.key.fromMe)
                continue;
            const normalized = normalizeIncomingMessage(message);
            for (const callback of messageCallbacks) {
                await callback(normalized);
            }
        }
    });
    return sock;
}
function scheduleReconnect() {
    if (reconnectBusy)
        return;
    if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
    }
    if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
        metrics_1.metrics.messagesFailed.inc({ stage: 'reconnect_exhausted' });
        return;
    }
    reconnectBusy = true;
    reconnectAttempts += 1;
    metrics_1.metrics.reconnectAttempts.inc();
    const delay = reconnectDelayMs();
    reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        reconnectBusy = false;
        void connectSocket().catch((error) => {
            logger_1.logger.error({ error }, '[WhatsApp] Reconnect failed');
            metrics_1.metrics.reconnectFailures.inc();
            scheduleReconnect();
        });
    }, delay);
}
function createClient() {
    void connectSocket().catch((error) => {
        logger_1.logger.error({ error }, '[WhatsApp] Initial connect failed');
        metrics_1.metrics.reconnectFailures.inc();
        scheduleReconnect();
    });
}
function onReady(callback) {
    readyCallbacks.add(callback);
    return () => readyCallbacks.delete(callback);
}
function onMessage(callback) {
    messageCallbacks.add(callback);
    return () => messageCallbacks.delete(callback);
}
async function sendMessage(phone, content, options = {}) {
    return enqueueOutbound(async () => {
        if (!sock || !isReady)
            return null;
        const jid = phoneToJid(phone);
        const max = env_1.env.SEND_MESSAGE_MAX_RETRIES;
        const base = env_1.env.SEND_MESSAGE_RETRY_BASE_MS;
        const payload = typeof content === 'string'
            ? { text: content }
            : content;
        let lastError;
        for (let attempt = 1; attempt <= max; attempt += 1) {
            try {
                return await sock.sendMessage(jid, payload, options);
            }
            catch (error) {
                lastError = error;
                if (attempt < max) {
                    metrics_1.metrics.sendRetries.inc({ stage: 'send' });
                    await sleep(base * attempt);
                }
            }
        }
        logger_1.logger.error({ jid, error: lastError }, '[WhatsApp] sendMessage exhausted retries');
        metrics_1.metrics.messagesFailed.inc({ stage: 'send' });
        return null;
    });
}
async function sendStatus(text) {
    if (!sock || !isReady)
        return null;
    try {
        const users = await db.getAllActiveUsers();
        const statusJidList = users
            .filter((u) => u.phone && u.phone !== defaults_1.defaults.BOT_PHONE)
            .map((u) => phoneToJid(u.phone));
        return await sock.sendMessage('status@broadcast', { text }, { statusJidList, backgroundColor: '#1f2937', font: 0 });
    }
    catch (error) {
        logger_1.logger.error({ error }, '[WhatsApp] Failed posting status');
        return null;
    }
}
async function isRegisteredUser(phone) {
    if (!sock || !isReady)
        return null;
    try {
        const jid = phoneToJid(phone);
        const result = await sock.onWhatsApp(jid);
        return Array.isArray(result) ? Boolean(result[0]?.exists) : false;
    }
    catch (error) {
        logger_1.logger.warn({ error, phone }, '[WhatsApp] isRegisteredUser lookup failed');
        return null;
    }
}
function getIsReady() {
    return isReady;
}
function getAdminPhone() {
    return adminPhone;
}
function getClient() {
    return sock;
}
function getReconnectAttempts() {
    return reconnectAttempts;
}
function getOutboundQueueDepth() {
    return outboundQueue.length;
}
async function shutdown() {
    if (reconnectTimer)
        clearTimeout(reconnectTimer);
    reconnectTimer = null;
    reconnectBusy = false;
    isReady = false;
    socketGeneration += 1;
    if (sock?.ev?.removeAllListeners) {
        sock.ev.removeAllListeners('creds.update');
        sock.ev.removeAllListeners('connection.update');
        sock.ev.removeAllListeners('messages.upsert');
    }
    if (sock?.end) {
        sock.end(new Error('Graceful shutdown'));
    }
    sock = null;
}
exports.wa = {
    createClient,
    onReady,
    onMessage,
    getClient,
    getIsReady,
    getReconnectAttempts,
    getOutboundQueueDepth,
    getAdminPhone,
    sendMessage,
    sendStatus,
    sendToAdmins,
    isRegisteredUser,
    shutdown,
};
exports._test = {
    reconnectDelayMs,
    getSocketGeneration: () => socketGeneration,
};
