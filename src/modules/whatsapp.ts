import path from 'node:path';
import qrcode from 'qrcode-terminal';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidDecode,
  makeCacheableSignalKeyStore,
  proto,
  USyncQuery,
  USyncUser,
  type AnyMessageContent,
  type Contact,
  type WASocket,
  type WAMessage,
} from '@whiskeysockets/baileys';
import { useDBAuthState } from '../adapters/messaging/db-auth-state';
import * as waAuthRepo from '../repositories/wa-auth.repository';
import { Boom } from '@hapi/boom';
import { env } from '../config/env';
import { defaults } from '../config/defaults';
import { getCurrentTime } from '../config/time';
import { logWhatsapp as logger } from '../logger';
import { metrics } from '../metrics';
import * as db from '../db/database';
import type { IncomingMessage } from '../interfaces/whatsapp/incoming-message';
import {
  ingestContactIntoLidMap,
  isLidJid,
  pickIncomingSenderJids,
} from './whatsapp-lid';
import { takeNotificationMsgId } from '../infra/notification-msgid-map';
import { blockReachOut } from '../infra/reachout-suppression';

let sock: WASocket | null = null;
let isReady = false;
let adminPhone: string | null = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 8;
const BASE_RECONNECT_MS = 15000;
let reconnectTimer: NodeJS.Timeout | null = null;
let reconnectBusy = false;
let saveCredsRef: (() => Promise<void>) | null = null;
let lastPairingCode: string | null = null;
let lastPairingPhone: string | null = null;
let lastPairingGeneratedAt: string | null = null;
let pairingRequestGeneration = 0;
let lastQr: string | null = null;
let lastQrGeneratedAt: string | null = null;
const readyCallbacks = new Set<() => Promise<void> | void>();
const messageCallbacks = new Set<(message: IncomingMessage) => Promise<void> | void>();
let socketGeneration = 0;
let outboundActive = 0;
let outboundLastRunAt = 0;
const outboundQueue: Array<() => void> = [];
// Maps @lid JID → phone-based JID (e.g. "62xxx@s.whatsapp.net").
// Populated from contacts, message alts, Baileys lid-mapping store, and USync.
const lidToJidMap = new Map<string, string>();
const POST_CONNECT_SYNC_DELAY_MS = 25_000;
const WA_ACK_ERROR_ACCOUNT_RESTRICTION = '463';
type WaVersion = [number, number, number];

async function postLogoutAlert(message: string): Promise<void> {
  const url = env.ALERT_WEBHOOK_URL?.trim();
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: message, source: 'new-reminder' }),
    });
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] ALERT_WEBHOOK_URL request failed');
  }
}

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

function normalizePairingPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
}

function getPairingPhone(): string | null {
  return normalizePairingPhone(env.BAILEYS_PAIRING_PHONE || env.BOT_PHONE);
}

function shouldRequestPairingCode(): boolean {
  return env.BAILEYS_PAIRING_CODE && getPairingPhone() !== null;
}

async function clearFailedPairingCredentials(currentSock: WASocket): Promise<void> {
  if (currentSock.authState.creds.registered) return;
  currentSock.authState.creds.pairingCode = undefined;
  delete currentSock.authState.creds.me;
  lastPairingCode = null;
  lastPairingGeneratedAt = null;
  pairingRequestGeneration = 0;
  if (saveCredsRef) await saveCredsRef();
}

async function requestPairingCodeForSocket(generation: number): Promise<void> {
  const currentSock = sock;
  if (!currentSock || generation !== socketGeneration || currentSock.authState.creds.registered) return;
  if (!env.BAILEYS_PAIRING_CODE || pairingRequestGeneration === generation) return;

  const phone = getPairingPhone();
  if (!phone) {
    pairingRequestGeneration = generation;
    logger.warn(
      '[WhatsApp] BAILEYS_PAIRING_CODE enabled but BAILEYS_PAIRING_PHONE/BOT_PHONE is empty; QR login remains available when enabled',
    );
    return;
  }

  pairingRequestGeneration = generation;
  lastPairingPhone = phone;
  try {
    const pairingCode = await currentSock.requestPairingCode(phone);
    if (generation !== socketGeneration) return;
    lastPairingCode = pairingCode;
    lastPairingGeneratedAt = new Date().toISOString();
    logger.warn(
      { phone, pairingCode },
      '[WhatsApp] Pairing code generated; open WhatsApp Linked Devices > Link with phone number',
    );
  } catch (error) {
    if (generation !== socketGeneration) return;
    lastPairingCode = null;
    lastPairingGeneratedAt = null;
    pairingRequestGeneration = 0;
    await clearFailedPairingCredentials(currentSock);
    logger.error({ error, phone }, '[WhatsApp] Failed requesting pairing code; QR login remains available when enabled');
  }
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

function getSessionId(): string {
  return env.BAILEYS_SESSION_ID || 'default';
}

function phoneToJid(phone: string): string {
  if (phone.includes('@')) return phone;
  return `${phone}@s.whatsapp.net`;
}

function jidToPhone(jid: string): string {
  const decoded = jidDecode(jid);
  const user = decoded?.user ?? jid.split('@')[0] ?? '';
  const phoneUser = user.includes(':') ? user.split(':')[0] : user;
  return phoneUser.startsWith('0') ? `62${phoneUser.slice(1)}` : phoneUser;
}

function storeLidMapping(lidJid: string, pnJid: string): void {
  if (!isLidJid(lidJid)) return;
  lidToJidMap.set(lidJid, pnJid);
}

function ingestContacts(contacts: Array<Partial<Contact>>): void {
  let added = 0;
  for (const contact of contacts) {
    added += ingestContactIntoLidMap(contact, lidToJidMap);
  }
  if (added > 0) {
    logger.debug({ added, mapSize: lidToJidMap.size }, '[WhatsApp] LID map updated from contacts');
  }
}

async function persistLidMapping(lidJid: string, pnJid: string): Promise<void> {
  storeLidMapping(lidJid, pnJid);
  const currentSock = sock;
  if (!currentSock) return;
  try {
    await currentSock.signalRepository.lidMapping.storeLIDPNMappings([{ lid: lidJid, pn: pnJid }]);
  } catch (error) {
    logger.warn({ error, lidJid, pnJid }, '[WhatsApp] Failed persisting LID mapping');
  }
}

async function resolveLidViaUSync(lidJid: string): Promise<string | null> {
  const currentSock = sock;
  if (!currentSock) return null;
  try {
    const query = new USyncQuery()
      .withContext('message')
      .withDeviceProtocol()
      .withLIDProtocol();
    query.withUser(new USyncUser().withId(lidJid));
    const result = await currentSock.executeUSyncQuery(query);
    const hit = result?.list?.find(
      (entry) => typeof entry.id === 'string' && typeof entry.lid === 'string',
    );
    if (!hit || typeof hit.id !== 'string' || typeof hit.lid !== 'string') return null;
    const pnJid = hit.id.includes('@') ? hit.id : `${hit.id}@s.whatsapp.net`;
    await persistLidMapping(hit.lid, pnJid);
    return pnJid;
  } catch (error) {
    logger.warn({ error, lidJid }, '[WhatsApp] USync LID resolution failed');
    return null;
  }
}

async function resolveLidToPnJid(lidJid: string): Promise<string | null> {
  const cached = lidToJidMap.get(lidJid);
  if (cached) return cached;

  const currentSock = sock;
  if (currentSock) {
    try {
      const fromStore = await currentSock.signalRepository.lidMapping.getPNForLID(lidJid);
      if (fromStore) {
        storeLidMapping(lidJid, fromStore);
        return fromStore;
      }
    } catch (error) {
      logger.warn({ error, lidJid }, '[WhatsApp] lidMapping.getPNForLID failed');
    }
  }

  return resolveLidViaUSync(lidJid);
}

async function prefetchLidMappingsForKnownUsers(currentSock: WASocket): Promise<void> {
  try {
    const phones = new Set<string>();
    for (const user of await db.getAllActiveUsers()) {
      if (user.phone) phones.add(user.phone);
    }
    for (const admin of await db.getAllAdmins()) {
      if (admin.phone) phones.add(admin.phone);
    }
    if (defaults.PRIMARY_ADMIN) phones.add(defaults.PRIMARY_ADMIN);

    const jids = [...phones].map((phone) => phoneToJid(phone));
    if (jids.length === 0) return;

    const mappings = await currentSock.signalRepository.lidMapping.getLIDsForPNs(jids);
    if (!mappings?.length) {
      logger.info({ userCount: jids.length }, '[WhatsApp] No stored LID mappings for known users');
      return;
    }

    for (const mapping of mappings) {
      if (mapping.lid && mapping.pn) {
        storeLidMapping(mapping.lid, mapping.pn);
      }
    }
    logger.info(
      { userCount: jids.length, mapped: mappings.length, mapSize: lidToJidMap.size },
      '[WhatsApp] Prefetched LID mappings for known users',
    );
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Prefetch LID mappings failed');
  }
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

async function normalizeIncomingMessage(m: WAMessage): Promise<IncomingMessage> {
  const { rawFrom, pnAlt } = pickIncomingSenderJids(m);
  const replyJid = rawFrom;

  let from = rawFrom;
  let resolutionSource: string | null = null;

  if (pnAlt && isLidJid(rawFrom)) {
    from = pnAlt;
    resolutionSource = 'message_alt';
    void persistLidMapping(rawFrom, pnAlt);
  } else if (isLidJid(rawFrom)) {
    const cached = lidToJidMap.get(rawFrom);
    if (cached) {
      from = cached;
      resolutionSource = 'cache';
    } else {
      const resolved = await resolveLidToPnJid(rawFrom);
      if (resolved) {
        from = resolved;
        resolutionSource = 'store_or_usync';
      }
    }
  }

  if (isLidJid(rawFrom)) {
    logger.info(
      {
        rawFrom,
        pnAlt: pnAlt ?? null,
        mapSize: lidToJidMap.size,
        resolved: isLidJid(from) ? null : from,
        resolutionSource,
      },
      '[WhatsApp] @lid resolution',
    );
  }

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
    reply: async (text: string) => sendMessage(replyJid, text, { quoted: m }),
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

async function resolveWaVersion(): Promise<{ version?: WaVersion; source: string }> {
  try {
    const waWeb = await fetchLatestWaWebVersion();
    if (waWeb.version && waWeb.version.length === 3) {
      return { version: waWeb.version as WaVersion, source: 'wa_web' };
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed fetching latest WA Web version');
  }

  try {
    const baileys = await fetchLatestBaileysVersion();
    if (baileys.version && baileys.version.length === 3) {
      return { version: baileys.version as WaVersion, source: 'baileys_latest' };
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed fetching latest Baileys version');
  }

  return { source: 'default' };
}

async function connectSocket(): Promise<WASocket> {
  const { state, saveCreds } = await useDBAuthState(getSessionId());
  saveCredsRef = saveCreds;
  const baileysLogger = logger.child({ lib: 'baileys' });
  const { version, source } = await resolveWaVersion();
  logger.info({ version, source }, '[WhatsApp] Using WA version');
  const generation = socketGeneration + 1;
  socketGeneration = generation;

  const previousSock = sock;
  if (previousSock?.ev?.removeAllListeners) {
    previousSock.ev.removeAllListeners('creds.update');
    previousSock.ev.removeAllListeners('connection.update');
    previousSock.ev.removeAllListeners('messages.upsert');
    previousSock.ev.removeAllListeners('contacts.upsert');
    previousSock.ev.removeAllListeners('contacts.update');
    previousSock.ev.removeAllListeners('messages.update');
  }
  if (previousSock?.end) {
    try {
      previousSock.end(new Error('Replacing socket'));
    } catch {
      // Ignore best-effort socket shutdown failures.
    }
  }

  sock = makeWASocket({
    ...(version ? { version } : {}),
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

  sock.ev.on('contacts.upsert', (contacts) => {
    const withLid = contacts.filter((c) => c.lid);
    logger.info(
      { total: contacts.length, withLid: withLid.length, sample: withLid.slice(0, 3).map((c) => ({ id: c.id, lid: c.lid })) },
      '[WhatsApp] contacts.upsert',
    );
    ingestContacts(contacts);
  });

  sock.ev.on('contacts.update', (contacts) => {
    ingestContacts(contacts);
  });

  sock.ev.on('messages.update', (updates) => {
    if (generation !== socketGeneration) return;
    for (const { key, update } of updates) {
      const errorCode = update.messageStubParameters?.[0];
      if (update.status !== proto.WebMessageInfo.Status.ERROR || errorCode !== WA_ACK_ERROR_ACCOUNT_RESTRICTION) {
        continue;
      }
      logger.warn(
        { jid: key.remoteJid, msgId: key.id, errorCode },
        '[WhatsApp] Outbound ack error 463 (account reach-out restriction); delay new outreach until user replies',
      );
      metrics.messagesFailed.inc({ stage: 'ack_463' });

      // Suppress further outreach to this phone until the user replies.
      const blockedPhone = jidToPhone(key.remoteJid ?? '');
      void blockReachOut(blockedPhone, env.REACHOUT_BLOCK_TTL_MS).catch((e: unknown) => {
        logger.warn({ e, phone: blockedPhone }, '[WhatsApp] blockReachOut failed');
      });

      // Reconcile the notification row and fire the failure webhook (if applicable).
      if (key.id) {
        const msgId = key.id;
        const phone = blockedPhone;
        void (async () => {
          try {
            const notificationId = await takeNotificationMsgId(msgId);
            if (!notificationId) return;
            const row = await db.getNotification(notificationId);
            if (!row || row.status === 'FAILED' || row.status === 'EXPIRED') return;
            await db.updateNotification(notificationId, { status: 'FAILED', lastError: 'wa_ack_463_reachout' });
            if (row.callbackUrl) {
              const { enqueueNotificationWebhook } = await import('../queues/notification-queue');
              await enqueueNotificationWebhook({
                notificationId,
                phone,
                status: 'FAILED',
                callbackUrl: row.callbackUrl,
                error: 'reachout_restricted',
              });
            }
          } catch (e) {
            logger.warn({ e, msgId }, '[WhatsApp] 463 notification reconcile failed');
          }
        })();
      }
    }
  });

  sock.ev.on('connection.update', async (update) => {
    if (generation !== socketGeneration) return;
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      lastQr = qr;
      lastQrGeneratedAt = new Date().toISOString();
      if (shouldRequestPairingCode()) {
        void requestPairingCodeForSocket(generation);
      } else if (env.BAILEYS_PRINT_QR_IN_TERMINAL) {
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      isReady = true;
      lastQr = null;
      lastQrGeneratedAt = null;
      lastPairingCode = null;
      lastPairingPhone = null;
      lastPairingGeneratedAt = null;
      pairingRequestGeneration = 0;
      reconnectAttempts = 0;
      reconnectBusy = false;
      metrics.reconnectSuccess.inc();
      const userJid = sock?.user?.id;
      adminPhone = userJid ? jidToPhone(userJid) : null;
      try {
        const { resumeReminderWorker } = await import('../queues/reminder-queue');
        await resumeReminderWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] resumeReminderWorker skipped');
      }
      try {
        const { resumeNotificationWorker } = await import('../queues/notification-queue');
        await resumeNotificationWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] resumeNotificationWorker skipped');
      }
      if (sock) {
        void prefetchLidMappingsForKnownUsers(sock);
      }
      void (async () => {
        await sleep(POST_CONNECT_SYNC_DELAY_MS);
        if (generation !== socketGeneration || !isReady) return;
        await notifyAdmins('BOT_STARTED');
      })();
      for (const callback of readyCallbacks) {
        await callback();
      }
    }

    if (connection === 'close') {
      const wasReady = isReady;
      isReady = false;
      if (wasReady) await notifyAdmins('BOT_STOPPED');

      try {
        const { pauseReminderWorker } = await import('../queues/reminder-queue');
        await pauseReminderWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] pauseReminderWorker skipped');
      }
      try {
        const { pauseNotificationWorker } = await import('../queues/notification-queue');
        await pauseNotificationWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] pauseNotificationWorker skipped');
      }

      const statusCode = getDisconnectStatusCode(lastDisconnect?.error);
      // Saat Baileys meminta "restart required", pairing biasanya perlu restart cepat.
      // Backoff reconnect yang panjang bisa bikin sesi jadi invalid hingga butuh re-auth.
      if (statusCode === DisconnectReason.restartRequired) {
        logger.info({ statusCode }, '[WhatsApp] Restart required; reconnect quickly');
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        reconnectAttempts = 0;
        reconnectBusy = false;
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          reconnectBusy = false;
          void connectSocket().catch((error: unknown) => {
            logger.error({ error }, '[WhatsApp] Quick reconnect failed');
            metrics.reconnectFailures.inc();
            scheduleReconnect();
          });
        }, 1000);
        return;
      }
      if (statusCode === DisconnectReason.loggedOut) {
        if (env.BAILEYS_PAIRING_CODE && sock && !sock.authState.creds.registered) {
          logger.warn({ statusCode }, '[WhatsApp] Pairing session rejected before registration; clearing stale pairing state');
          await clearFailedPairingCredentials(sock);
          scheduleReconnect();
          return;
        }
        logger.error({ statusCode }, '[WhatsApp] Logged out (401); queue worker paused; alerting');
        lastQr = null;
        lastQrGeneratedAt = null;
        try {
          await waAuthRepo.waAuthClear(getSessionId());
        } catch (clearError) {
          logger.warn({ error: clearError }, '[WhatsApp] Failed to clear auth state on logout');
        }
        void postLogoutAlert(
          `WhatsApp session logged out (401) at ${getCurrentTime()}. Re-authenticate manually; auto QR is disabled.`,
        );
        return;
      }
      if (env.BAILEYS_PAIRING_CODE && sock && !sock.authState.creds.registered) {
        await clearFailedPairingCredentials(sock);
      }
      scheduleReconnect();
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (generation !== socketGeneration) return;
    // Baileys can emit different upsert types depending on the source (new message vs append/history-like events).
    // We only handle user-facing incoming messages, but both `notify` and `append` are relevant.
    if (type !== 'notify' && type !== 'append') return;
    for (const message of messages) {
      if (message.key.fromMe) continue;
      const normalized = await normalizeIncomingMessage(message);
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

function getPairingStatus(): {
  enabled: boolean;
  phone: string | null;
  code: string | null;
  generatedAt: string | null;
} {
  return {
    enabled: env.BAILEYS_PAIRING_CODE,
    phone: lastPairingPhone ?? getPairingPhone(),
    code: lastPairingCode,
    generatedAt: lastPairingGeneratedAt,
  };
}

function getQr(): { qr: string | null; generatedAt: string | null } {
  return { qr: lastQr, generatedAt: lastQrGeneratedAt };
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
    sock.ev.removeAllListeners('contacts.upsert');
    sock.ev.removeAllListeners('contacts.update');
    sock.ev.removeAllListeners('messages.update');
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
  getPairingStatus,
  getQr,
  sendMessage,
  sendStatus,
  sendToAdmins,
  isRegisteredUser,
  shutdown,
};

export const _test = {
  reconnectDelayMs,
  getSocketGeneration: () => socketGeneration,
  resolveLidToPnJid,
  storeLidMapping,
  getLidMapSize: () => lidToJidMap.size,
};
