import path from 'node:path';
import qrcode from 'qrcode-terminal';
import makeWASocket, {
  DisconnectReason,
  jidDecode,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
  type WAMessage,
  type AnyMessageContent,
  type proto,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import { env } from '../config/env';
import { defaults } from '../config/defaults';
import { getCurrentTime } from '../config/time';
import { logger } from '../logger';
import { metrics } from '../metrics';
import * as db from '../db/database';
import type { IncomingMessage } from './handler';

let sock: WASocket | null = null;
let isReady = false;
let adminPhone: string | null = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 8;
const BASE_RECONNECT_MS = 15000;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectBusy = false;
let saveCredsRef: (() => Promise<void>) | null = null;
const readyCallbacks = new Set<() => Promise<void> | void>();
const messageCallbacks = new Set<(message: IncomingMessage) => Promise<void> | void>();
let socketGeneration = 0;
let outboundActive = 0;
let outboundLastRunAt = 0;
const outboundQueue: Array<() => void> = [];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function reconnectDelayMs(): number {
  const exp = Math.min(6, Math.max(0, reconnectAttempts - 1));
  return Math.min(5 * 60 * 1000, BASE_RECONNECT_MS * 2 ** exp);
}

function outboundJitterMs(): number {
  const max = Math.max(0, env.OUTBOUND_JITTER_MS);
  if (max === 0) return 0;
  return Math.floor(Math.random() * (max + 1));
}

function runOutboundQueue(): void {
  while (outboundActive < Math.max(1, env.OUTBOUND_CONCURRENCY) && outboundQueue.length > 0) {
    const next = outboundQueue.shift();
    if (!next) break;
    outboundActive += 1;
    metrics.outboundQueueDepth.set(outboundQueue.length);
    next();
  }
}

function enqueueOutbound<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    outboundQueue.push(() => {
      const now = Date.now();
      const gapMs = Math.max(0, env.OUTBOUND_MIN_DELAY_MS + outboundJitterMs() - (now - outboundLastRunAt));
      const run = () => {
        outboundLastRunAt = Date.now();
        task()
          .then(resolve)
          .catch(reject)
          .finally(() => {
            outboundActive = Math.max(0, outboundActive - 1);
            metrics.outboundQueueDepth.set(outboundQueue.length);
            runOutboundQueue();
          });
      };
      if (gapMs > 0) {
        setTimeout(run, gapMs);
      } else {
        run();
      }
    });
    metrics.outboundQueueDepth.set(outboundQueue.length);
    runOutboundQueue();
  });
}

function getAuthDir(): string {
  return path.resolve(__dirname, '..', '..', env.BAILEYS_AUTH_DIR || '.baileys_auth');
}

function phoneToJid(phone: string): string {
  if (phone.includes('@')) return phone;
  return `${phone}@s.whatsapp.net`;
}

function jidToPhone(jid: string): string {
  const decoded = jidDecode(jid);
  const user = decoded?.user ?? jid.split('@')[0] ?? '';
  return user.startsWith('0') ? `62${user.slice(1)}` : user;
}

function parseNativeFlowId(nativeFlow: proto.Message.IInteractiveResponseMessage['nativeFlowResponseMessage']): string | null {
  if (!nativeFlow) return null;
  if (nativeFlow.paramsJson) {
    try {
      const parsed = JSON.parse(nativeFlow.paramsJson) as {
        id?: string;
        button_id?: string;
        response_json?: { id?: string };
      };
      return parsed.id ?? parsed.button_id ?? parsed.response_json?.id ?? nativeFlow.name ?? null;
    } catch {
      return nativeFlow.name ?? null;
    }
  }
  return nativeFlow.name ?? null;
}

function extractTextFromBaileysMessage(m: WAMessage): string {
  const msg = m.message;
  if (!msg) return '';
  return (
    msg.conversation
    ?? msg.extendedTextMessage?.text
    ?? msg.imageMessage?.caption
    ?? msg.videoMessage?.caption
    ?? ''
  ).trim();
}

function extractInteractiveIdFromBaileysMessage(m: WAMessage): string | null {
  const msg = m.message;
  if (!msg) return null;
  return (
    msg.buttonsResponseMessage?.selectedButtonId
    ?? msg.listResponseMessage?.singleSelectReply?.selectedRowId
    ?? msg.templateButtonReplyMessage?.selectedId
    ?? parseNativeFlowId(msg.interactiveResponseMessage?.nativeFlowResponseMessage)
    ?? null
  );
}

function mapMessageType(m: WAMessage): string {
  if (!m.message) return 'unknown';
  if (m.message.buttonsResponseMessage) return 'buttons_response';
  if (m.message.listResponseMessage) return 'list_response';
  if (m.message.conversation || m.message.extendedTextMessage) return 'text';
  return 'other';
}

function normalizeIncomingMessage(m: WAMessage): IncomingMessage {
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
    reply: async (text: string) => sendMessage(fromPhone, text, { quoted: m }),
  };
}

function getDisconnectStatusCode(error: unknown): number | undefined {
  return error instanceof Boom
    ? error.output?.statusCode
    : (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
}

async function notifyAdmins(type: keyof typeof defaults.MESSAGES): Promise<void> {
  const template = defaults.MESSAGES[type];
  if (!template) return;

  const message = template.replace('{time}', getCurrentTime());
  await sleep(1500);

  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  try {
    const admins = await db.getAllAdmins();
    for (const admin of admins) {
      if (admin.phone) targets.add(admin.phone);
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed to fetch admins for notification');
  }

  for (const phone of targets) {
    await sendMessage(phone, message);
  }
}

async function sendToAdmins(text: string): Promise<void> {
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  try {
    const admins = await db.getAllAdmins();
    for (const admin of admins) {
      if (admin.phone) targets.add(admin.phone);
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed to fetch admins for broadcast');
  }
  for (const phone of targets) {
    await sendMessage(phone, text);
  }
}

async function connectSocket(): Promise<WASocket> {
  const { state, saveCreds } = await useMultiFileAuthState(getAuthDir());
  saveCredsRef = saveCreds;
  const baileysLogger = pino({ level: env.LOG_LEVEL || 'info' });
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
    } catch {
      // Ignore best-effort socket shutdown failures.
    }
  }

  sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
    },
    logger: baileysLogger,
    printQRInTerminal: false,
    browser: ['Reminder Kegiatan BPS', 'Chrome', '1.0.0'],
  });

  sock.ev.on('creds.update', async () => {
    if (generation !== socketGeneration) return;
    if (saveCredsRef) await saveCredsRef();
  });

  sock.ev.on('connection.update', async (update) => {
    if (generation !== socketGeneration) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr && env.BAILEYS_PRINT_QR_IN_TERMINAL) {
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'open') {
      isReady = true;
      reconnectAttempts = 0;
      reconnectBusy = false;
      metrics.reconnectSuccess.inc();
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
      if (wasReady) await notifyAdmins('BOT_STOPPED');

      const statusCode = getDisconnectStatusCode(lastDisconnect?.error);
      if (statusCode === DisconnectReason.loggedOut) {
        logger.error('[WhatsApp] Logged out; reconnect is disabled until re-auth');
        return;
      }
      scheduleReconnect();
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (generation !== socketGeneration) return;
    if (type !== 'notify') return;
    for (const message of messages) {
      if (message.key.fromMe) continue;
      const normalized = normalizeIncomingMessage(message);
      for (const callback of messageCallbacks) {
        await callback(normalized);
      }
    }
  });

  return sock;
}

function scheduleReconnect(): void {
  if (reconnectBusy) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (reconnectAttempts >= MAX_RECONNECT_ATTEMPTS) {
    metrics.messagesFailed.inc({ stage: 'reconnect_exhausted' });
    return;
  }

  reconnectBusy = true;
  reconnectAttempts += 1;
  metrics.reconnectAttempts.inc();
  const delay = reconnectDelayMs();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    reconnectBusy = false;
    void connectSocket().catch((error: unknown) => {
      logger.error({ error }, '[WhatsApp] Reconnect failed');
      metrics.reconnectFailures.inc();
      scheduleReconnect();
    });
  }, delay);
}

function createClient(): void {
  void connectSocket().catch((error: unknown) => {
    logger.error({ error }, '[WhatsApp] Initial connect failed');
    metrics.reconnectFailures.inc();
    scheduleReconnect();
  });
}

function onReady(callback: () => Promise<void> | void): () => void {
  readyCallbacks.add(callback);
  return () => readyCallbacks.delete(callback);
}

function onMessage(callback: (message: IncomingMessage) => Promise<void> | void): () => void {
  messageCallbacks.add(callback);
  return () => messageCallbacks.delete(callback);
}

async function sendMessage(
  phone: string,
  content: string | AnyMessageContent,
  options: { quoted?: WAMessage } = {},
): Promise<unknown | null> {
  return enqueueOutbound(async () => {
    if (!sock || !isReady) return null;
    const jid = phoneToJid(phone);
    const max = env.SEND_MESSAGE_MAX_RETRIES;
    const base = env.SEND_MESSAGE_RETRY_BASE_MS;
    const payload: AnyMessageContent = typeof content === 'string'
      ? { text: content }
      : content;
    let lastError: unknown;

    for (let attempt = 1; attempt <= max; attempt += 1) {
      try {
        return await sock.sendMessage(jid, payload, options);
      } catch (error) {
        lastError = error;
        if (attempt < max) {
          metrics.sendRetries.inc({ stage: 'send' });
          await sleep(base * attempt);
        }
      }
    }

    logger.error({ jid, error: lastError }, '[WhatsApp] sendMessage exhausted retries');
    metrics.messagesFailed.inc({ stage: 'send' });
    return null;
  });
}

async function sendStatus(text: string): Promise<unknown | null> {
  if (!sock || !isReady) return null;
  try {
    const users = await db.getAllActiveUsers();
    const statusJidList = users
      .filter((u) => u.phone && u.phone !== defaults.BOT_PHONE)
      .map((u) => phoneToJid(u.phone));
    return await sock.sendMessage(
      'status@broadcast',
      { text },
      { statusJidList, backgroundColor: '#1f2937', font: 0 },
    );
  } catch (error) {
    logger.error({ error }, '[WhatsApp] Failed posting status');
    return null;
  }
}

async function isRegisteredUser(phone: string): Promise<boolean | null> {
  if (!sock || !isReady) return null;
  try {
    const jid = phoneToJid(phone);
    const result = await sock.onWhatsApp(jid);
    return Array.isArray(result) ? Boolean(result[0]?.exists) : false;
  } catch (error) {
    logger.warn({ error, phone }, '[WhatsApp] isRegisteredUser lookup failed');
    return null;
  }
}

function getIsReady(): boolean {
  return isReady;
}

function getAdminPhone(): string | null {
  return adminPhone;
}

function getClient(): WASocket | null {
  return sock;
}

function getReconnectAttempts(): number {
  return reconnectAttempts;
}

function getOutboundQueueDepth(): number {
  return outboundQueue.length;
}

async function shutdown(): Promise<void> {
  if (reconnectTimer) clearTimeout(reconnectTimer);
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

export const wa = {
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

export const _test = {
  reconnectDelayMs,
  getSocketGeneration: () => socketGeneration,
};

