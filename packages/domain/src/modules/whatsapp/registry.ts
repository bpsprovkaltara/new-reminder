import makeWASocket, {
  DisconnectReason,
  makeCacheableSignalKeyStore,
  proto,
  type AnyMessageContent,
  type WASocket,
} from '@whiskeysockets/baileys';
import { useDBAuthState } from '../../adapters/messaging/db-auth-state';
import { env } from '../../config/env';
import * as db from '../../db/database';
import {
  releaseSessionOwner,
  startOwnerHeartbeat,
  stopOwnerHeartbeat,
  waitForSessionOwner,
} from '../../infra/wa-owner';
import type { IncomingMessage } from '../../interfaces/whatsapp/incoming-message';
import { logWhatsapp as logger } from '../../logger';
import { metrics } from '../../metrics';
import * as waAuthRepo from '../../repositories/wa-auth.repository';
import {
  DEFAULT_BOT_ID,
  verifyAuthenticatedBotPhone,
} from '../../services/whatsapp-bot.service';
import { handleOutboundAck463 } from './ack463';
import { normalizeIncomingMessage } from './incoming';
import { ingestContacts } from './lid-map';
import { getDisconnectStatusCode, resolveWaVersion } from './session';
import { deriveSessionState, type WaSessionState } from './session-status';
import {
  BASE_RECONNECT_MS,
  EXHAUSTED_COOLDOWN_MS,
  WA_ACK_ERROR_ACCOUNT_RESTRICTION,
  waState,
} from './state';
import { getSessionId, jidToPhone, nextReconnectAction, pairedAccountJid } from './util';
import { processInboundMessageOnce } from '../../infra/inbound-message-dedup';

export type ManagedBotSession = {
  botId: string;
  sessionId: string;
  sock: WASocket | null;
  isReady: boolean;
  loggedOut: boolean;
  ownerLost: boolean;
  lastEventAt: number | null;
  adminPhone: string | null;
  reconnectAttempts: number;
  reconnectTimer: NodeJS.Timeout | null;
  reconnectBusy: boolean;
  reconnectCooldown: boolean;
  saveCredsRef: (() => Promise<void>) | null;
  phoneVerified: boolean;
  pendingCredsSave: boolean;
  lastPairingCode: string | null;
  lastPairingPhone: string | null;
  lastPairingGeneratedAt: string | null;
  lastQr: string | null;
  lastQrGeneratedAt: string | null;
  socketGeneration: number;
  lastIncident: string | null;
  lidToJidMap: Map<string, string>;
};

export type BotRuntimeSnapshot = {
  botId: string;
  state: WaSessionState;
  isReady: boolean;
  ownerLost?: boolean;
  lastIncident?: string | null;
};

export type BotQrRuntime = {
  botId: string;
  connected: boolean;
  qr: string | null;
  generatedAt: string | null;
  pairing: {
    enabled: boolean;
    phone: string | null;
    code: string | null;
    generatedAt: string | null;
  };
};

export type SimulatedBotRecord = {
  botId: string;
  sessionId: string;
  phone: string | null;
  isReady: boolean;
  state: WaSessionState;
  qr: string | null;
  qrGeneratedAt: string | null;
  pairingCode: string | null;
  pairingPhone: string | null;
  pairingGeneratedAt: string | null;
  ownerLost: boolean;
  lastIncident: string | null;
  disconnected: boolean;
};

export type CapturedBotSend = {
  botId: string;
  phone: string;
  content: string | AnyMessageContent;
  waMessageId: string;
};

export type CapturedBotEvent = {
  botId: string;
  type: 'incoming' | 'open' | 'owner_lost' | 'disconnect' | 'reconnect' | 'auth_rejected' | 'receipt';
  detail?: string;
};

const sessions = new Map<string, ManagedBotSession>();
const simulatedSessions = new Map<string, SimulatedBotRecord>();
const simulatedNextMsgIds = new Map<string, string[]>();
const capturedSends: CapturedBotSend[] = [];
const capturedEvents: CapturedBotEvent[] = [];
let multiBotDoubleActive = false;
let simulatedMsgSeq = 0;

function createManagedSession(botId: string, sessionId: string): ManagedBotSession {
  return {
    botId,
    sessionId,
    sock: null,
    isReady: false,
    loggedOut: false,
    ownerLost: false,
    lastEventAt: null,
    adminPhone: null,
    reconnectAttempts: 0,
    reconnectTimer: null,
    reconnectBusy: false,
    reconnectCooldown: false,
    saveCredsRef: null,
    phoneVerified: false,
    pendingCredsSave: false,
    lastPairingCode: null,
    lastPairingPhone: null,
    lastPairingGeneratedAt: null,
    lastQr: null,
    lastQrGeneratedAt: null,
    socketGeneration: 0,
    lastIncident: null,
    lidToJidMap: new Map(),
  };
}

export function isWorkerRole(): boolean {
  return env.REMINDER_ROLE === 'worker' || env.REMINDER_ROLE === 'all';
}

export function isDefaultBotSession(botId: string, sessionId?: string): boolean {
  return botId === DEFAULT_BOT_ID || sessionId === getSessionId();
}

export function getManagedSession(botId: string): ManagedBotSession | undefined {
  return sessions.get(botId);
}

export function getBotSocket(botId: string): { sock: WASocket | null; isReady: boolean } | null {
  if (multiBotDoubleActive) {
    const sim = simulatedSessions.get(botId);
    return sim ? { sock: null, isReady: sim.isReady } : null;
  }
  const managed = sessions.get(botId);
  if (managed) return { sock: managed.sock, isReady: managed.isReady };
  if (botId === DEFAULT_BOT_ID) return { sock: waState.sock, isReady: waState.isReady };
  return null;
}

export function getBotRuntimeSnapshot(botId: string, sessionId?: string): BotRuntimeSnapshot {
  if (multiBotDoubleActive) {
    const sim = simulatedSessions.get(botId);
    if (sim) {
      return {
        botId,
        state: sim.state,
        isReady: sim.isReady,
        ownerLost: sim.ownerLost,
        lastIncident: sim.lastIncident,
      };
    }
    return { botId, state: 'connecting', isReady: false, ownerLost: false, lastIncident: null };
  }

  const managed = sessions.get(botId);
  if (managed) {
    const state = deriveSessionState({
      isReady: managed.isReady,
      hasQr: Boolean(managed.lastQr),
      pairing: Boolean(managed.lastPairingCode),
      loggedOut: managed.loggedOut,
      exhausted: managed.reconnectCooldown,
    });
    return {
      botId,
      state,
      isReady: managed.isReady,
      ownerLost: managed.ownerLost,
      lastIncident: managed.lastIncident,
    };
  }

  if (isDefaultBotSession(botId, sessionId)) {
    const state = deriveSessionState({
      isReady: waState.isReady,
      hasQr: Boolean(waState.lastQr),
      pairing: Boolean(waState.lastPairingCode),
      loggedOut: false,
      exhausted: waState.reconnectCooldown,
    });
    return { botId, state, isReady: waState.isReady, ownerLost: false, lastIncident: null };
  }

  return { botId, state: 'connecting', isReady: false, ownerLost: false, lastIncident: null };
}

export function getBotQrRuntime(botId: string, sessionId?: string): BotQrRuntime {
  if (multiBotDoubleActive) {
    const sim = simulatedSessions.get(botId);
    if (sim) {
      return {
        botId,
        connected: sim.isReady,
        qr: sim.isReady ? null : sim.qr,
        generatedAt: sim.isReady ? null : sim.qrGeneratedAt,
        pairing: {
          enabled: Boolean(sim.pairingCode || sim.pairingPhone),
          phone: sim.pairingPhone,
          code: sim.isReady ? null : sim.pairingCode,
          generatedAt: sim.isReady ? null : sim.pairingGeneratedAt,
        },
      };
    }
    return {
      botId,
      connected: false,
      qr: null,
      generatedAt: null,
      pairing: { enabled: false, phone: null, code: null, generatedAt: null },
    };
  }

  const managed = sessions.get(botId);
  if (managed) {
    return {
      botId,
      connected: managed.isReady,
      qr: managed.lastQr,
      generatedAt: managed.lastQrGeneratedAt,
      pairing: {
        enabled: Boolean(managed.lastPairingCode || managed.lastPairingPhone),
        phone: managed.lastPairingPhone,
        code: managed.lastPairingCode,
        generatedAt: managed.lastPairingGeneratedAt,
      },
    };
  }

  if (isDefaultBotSession(botId, sessionId)) {
    return {
      botId,
      connected: waState.isReady,
      qr: waState.lastQr,
      generatedAt: waState.lastQrGeneratedAt,
      pairing: {
        enabled: env.BAILEYS_PAIRING_CODE,
        phone: waState.lastPairingPhone,
        code: waState.lastPairingCode,
        generatedAt: waState.lastPairingGeneratedAt,
      },
    };
  }

  return {
    botId,
    connected: false,
    qr: null,
    generatedAt: null,
    pairing: { enabled: false, phone: null, code: null, generatedAt: null },
  };
}

export function isBotReady(botId: string, sessionId?: string): boolean {
  return getBotRuntimeSnapshot(botId, sessionId).isReady;
}

export function listAllRuntimeSnapshots(): Record<string, BotRuntimeSnapshot> {
  const out: Record<string, BotRuntimeSnapshot> = {};
  if (multiBotDoubleActive) {
    for (const [botId] of simulatedSessions) {
      out[botId] = getBotRuntimeSnapshot(botId);
    }
    return out;
  }
  out[DEFAULT_BOT_ID] = getBotRuntimeSnapshot(DEFAULT_BOT_ID, getSessionId());
  for (const [botId, session] of sessions) {
    out[botId] = getBotRuntimeSnapshot(botId, session.sessionId);
  }
  return out;
}

function closeSocketQuietly(sock: WASocket | null, reason: string): void {
  if (!sock) return;
  if (sock.ev?.removeAllListeners) {
    sock.ev.removeAllListeners('creds.update');
    sock.ev.removeAllListeners('connection.update');
    sock.ev.removeAllListeners('messages.upsert');
    sock.ev.removeAllListeners('contacts.upsert');
    sock.ev.removeAllListeners('contacts.update');
    sock.ev.removeAllListeners('messages.update');
  }
  if (sock.end) {
    try {
      sock.end(new Error(reason));
    } catch {
      // Best-effort socket close.
    }
  }
}

function scheduleBotReconnect(session: ManagedBotSession): void {
  const action = nextReconnectAction({
    attempts: session.reconnectAttempts,
    busy: session.reconnectBusy,
    cooldown: session.reconnectCooldown,
  });
  if (action === 'skip') return;
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (action === 'cooldown') {
    session.reconnectCooldown = true;
    session.reconnectBusy = true;
    session.lastIncident = 'reconnect_exhausted';
    logger.error({ botId: session.botId }, '[WhatsApp] Bot reconnect exhausted; entering cooldown');
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      session.reconnectBusy = false;
      session.reconnectCooldown = false;
      session.reconnectAttempts = 0;
      void connectBotSession(session.botId).catch((error: unknown) => {
        logger.error({ error, botId: session.botId }, '[WhatsApp] Bot cooldown reconnect failed');
        scheduleBotReconnect(session);
      });
    }, EXHAUSTED_COOLDOWN_MS);
    session.reconnectTimer.unref();
    return;
  }

  session.reconnectCooldown = false;
  session.reconnectBusy = true;
  session.reconnectAttempts += 1;
  metrics.reconnectAttempts.inc();
  const exp = Math.min(6, Math.max(0, session.reconnectAttempts - 1));
  const delay = Math.min(5 * 60 * 1000, BASE_RECONNECT_MS * 2 ** exp);
  session.reconnectTimer = setTimeout(() => {
    session.reconnectTimer = null;
    session.reconnectBusy = false;
    void connectBotSession(session.botId).catch((error: unknown) => {
      logger.error({ error, botId: session.botId }, '[WhatsApp] Bot reconnect failed');
      metrics.reconnectFailures.inc();
      scheduleBotReconnect(session);
    });
  }, delay);
  session.reconnectTimer.unref();
}

/**
 * Connects one bot session independently in the worker/combined role.
 * Web and scheduler roles must never open sockets.
 */
export async function connectBotSession(botId: string): Promise<void> {
  if (!isWorkerRole()) {
    throw new Error(`Role "${env.REMINDER_ROLE}" cannot open WhatsApp sessions`);
  }
  const bot = await db.getWhatsappBotById(botId);
  if (!bot) throw new Error(`Bot ${botId} not found`);
  if (bot.status === 'disabled') {
    logger.info({ botId }, '[WhatsApp] Skipping connect for disabled bot');
    return;
  }

  if (multiBotDoubleActive) {
    const existing = simulatedSessions.get(botId);
    const sim: SimulatedBotRecord = existing ?? {
      botId: bot.id,
      sessionId: bot.sessionId,
      phone: bot.phone,
      isReady: false,
      state: 'connecting',
      qr: null,
      qrGeneratedAt: null,
      pairingCode: null,
      pairingPhone: null,
      pairingGeneratedAt: null,
      ownerLost: false,
      lastIncident: null,
      disconnected: false,
    };
    sim.disconnected = false;
    sim.ownerLost = false;
    if (!sim.isReady && !sim.qr) {
      sim.state = 'connecting';
    }
    simulatedSessions.set(botId, sim);
    capturedEvents.push({ botId, type: 'reconnect' });
    return;
  }

  if (isDefaultBotSession(bot.id, bot.sessionId)) {
    const { connectSocket } = await import('./session');
    await connectSocket();
    return;
  }

  let session = sessions.get(bot.id);
  if (!session) {
    session = createManagedSession(bot.id, bot.sessionId);
    sessions.set(bot.id, session);
  }

  await waitForSessionOwner(session.sessionId, (owner) => {
    logger.warn({ botId: bot.id, sessionId: session.sessionId, owner }, '[WhatsApp] Waiting for bot session owner lock');
  });
  startOwnerHeartbeat(session.sessionId, () => {
    logger.error({ botId: bot.id, sessionId: session.sessionId }, '[WhatsApp] Bot session owner lock lost; closing only this bot');
    session.ownerLost = true;
    session.lastIncident = 'owner_lost';
    session.isReady = false;
    session.lastQr = null;
    session.lastQrGeneratedAt = null;
    session.socketGeneration += 1;
    closeSocketQuietly(session.sock, 'Bot session owner lost');
    session.sock = null;
    scheduleBotReconnect(session); // waits for the lock, like the default bot
  });

  const { state, saveCreds } = await useDBAuthState(session.sessionId);
  session.saveCredsRef = saveCreds;
  session.phoneVerified = false;
  session.pendingCredsSave = false;
  const baileysLogger = logger.child({ lib: 'baileys', botId: bot.id });
  const { version } = await resolveWaVersion();
  const generation = session.socketGeneration + 1;
  session.socketGeneration = generation;
  session.loggedOut = false;
  session.ownerLost = false;

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  closeSocketQuietly(session.sock, 'Replacing bot socket');

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
    },
    logger: baileysLogger,
    printQRInTerminal: false,
    browser: ['Reminder Kegiatan BPS', 'Chrome', '1.0.0'],
  });
  session.sock = sock;

  const rejectAuthentication = (reason: string): void => {
    logger.error(
      { botId: bot.id, reason },
      '[WhatsApp] Rejecting authenticated number for bot without overwriting trusted credentials',
    );
    session.pendingCredsSave = false;
    session.lastIncident = reason;
    session.isReady = false;
    session.lastQr = null;
    session.lastQrGeneratedAt = null;
    session.socketGeneration += 1;
    closeSocketQuietly(sock, `Rejected authentication: ${reason}`);
    session.sock = null;
    stopOwnerHeartbeat(session.sessionId);
  };

  sock.ev.on('creds.update', async () => {
    if (generation !== session.socketGeneration) return;
    session.lastEventAt = Date.now();
    // A mismatched or duplicate pairing must never overwrite stored credentials, so check the number first.
    // This cannot wait for `open`: after pairing WhatsApp closes the socket (515) and the next one reads the database.
    if (!session.phoneVerified) {
      const pairedJid = pairedAccountJid(state.creds);
      if (!pairedJid) {
        session.pendingCredsSave = true;
        return;
      }
      const verification = await verifyAuthenticatedBotPhone(bot.id, jidToPhone(pairedJid));
      if (generation !== session.socketGeneration) return;
      if (!verification.ok) {
        rejectAuthentication(verification.error);
        return;
      }
      session.phoneVerified = true;
    }
    if (session.saveCredsRef) await session.saveCredsRef();
  });

  sock.ev.on('contacts.upsert', (contacts) => {
    if (generation !== session.socketGeneration) return;
    session.lastEventAt = Date.now();
    ingestContacts(contacts, bot.id);
  });

  sock.ev.on('contacts.update', (contacts) => {
    if (generation !== session.socketGeneration) return;
    session.lastEventAt = Date.now();
    ingestContacts(contacts, bot.id);
  });

  sock.ev.on('messages.update', (updates) => {
    if (generation !== session.socketGeneration) return;
    session.lastEventAt = Date.now();
    for (const { key, update } of updates) {
      const errorCode = update.messageStubParameters?.[0];
      if (update.status !== proto.WebMessageInfo.Status.ERROR || errorCode !== WA_ACK_ERROR_ACCOUNT_RESTRICTION) {
        continue;
      }
      void handleOutboundAck463({
        botId: bot.id,
        remoteJid: key.remoteJid,
        msgId: key.id,
      });
    }
  });

  sock.ev.on('connection.update', async (update) => {
    if (generation !== session.socketGeneration) return;
    session.lastEventAt = Date.now();
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      session.phoneVerified = false;
      session.lastQr = qr;
      session.lastQrGeneratedAt = new Date().toISOString();
    }

    if (connection === 'open') {
      const userJid = sock.user?.id;
      const authPhone = userJid ? jidToPhone(userJid) : null;
      const verification = await verifyAuthenticatedBotPhone(bot.id, authPhone);
      if (!verification.ok) {
        rejectAuthentication(verification.error);
        return;
      }

      session.phoneVerified = true;
      if (session.pendingCredsSave && session.saveCredsRef) {
        session.pendingCredsSave = false;
        await session.saveCredsRef();
      }
      session.isReady = true;
      session.adminPhone = verification.phone;
      session.lastQr = null;
      session.lastQrGeneratedAt = null;
      session.lastPairingCode = null;
      session.lastPairingGeneratedAt = null;
      session.reconnectAttempts = 0;
      session.reconnectBusy = false;
      session.reconnectCooldown = false;
      session.lastIncident = null;
      metrics.reconnectSuccess.inc();

      for (const callback of waState.readyCallbacks) {
        await callback();
      }
    }

    if (connection === 'close') {
      session.isReady = false;
      session.lastQr = null;
      session.lastQrGeneratedAt = null;
      const statusCode = getDisconnectStatusCode(lastDisconnect?.error);
      if (statusCode === DisconnectReason.restartRequired) {
        session.reconnectAttempts = 0;
        session.reconnectBusy = false;
        session.reconnectTimer = setTimeout(() => {
          session.reconnectTimer = null;
          void connectBotSession(bot.id).catch(() => scheduleBotReconnect(session));
        }, 1_000);
        session.reconnectTimer.unref();
        return;
      }
      if (statusCode === DisconnectReason.loggedOut) {
        session.loggedOut = true;
        session.lastIncident = 'logged_out';
        logger.error({ botId: bot.id, statusCode }, '[WhatsApp] Bot logged out (401)');
        try {
          await waAuthRepo.waAuthClear(session.sessionId);
        } catch {
          // Best-effort clear on 401 logout.
        }
        return;
      }
      scheduleBotReconnect(session);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (generation !== session.socketGeneration) return;
    if (type !== 'notify' && type !== 'append') return;
    session.lastEventAt = Date.now();
    // Recheck DB status: a disabled bot must ignore incoming messages.
    const latestBot = await db.getWhatsappBotById(bot.id).catch(() => null);
    if (!latestBot || latestBot.status !== 'active') return;
    for (const message of messages) {
      if (message.key.fromMe) continue;
      const messageId = message.key.id ?? '';
      await processInboundMessageOnce(
        messageId,
        async () => {
          const normalized = await normalizeIncomingMessage(message, bot.id, sock);
          for (const callback of waState.messageCallbacks) {
            await callback(normalized);
          }
        },
        bot.id,
      );
    }
  });
}

/** Disconnects only one bot session without touching other bots or stored credentials. */
export async function disconnectBotSession(botId: string, { shuttingDown = false } = {}): Promise<void> {
  if (multiBotDoubleActive) {
    const sim = simulatedSessions.get(botId);
    if (sim) {
      sim.isReady = false;
      sim.disconnected = true;
      sim.qr = null;
      sim.qrGeneratedAt = null;
      sim.pairingCode = null;
      sim.pairingGeneratedAt = null;
      sim.state = 'connecting';
    }
    capturedEvents.push({ botId, type: 'disconnect' });
    return;
  }

  const session = sessions.get(botId);
  if (!session) {
    if (botId === DEFAULT_BOT_ID) {
      if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
      waState.reconnectTimer = null;
      waState.reconnectBusy = false;
      waState.isReady = false;
      waState.lastQr = null;
      waState.lastQrGeneratedAt = null;
      waState.socketGeneration += 1;
      closeSocketQuietly(waState.sock, 'Bot disabled/disconnected');
      waState.sock = null;
      stopOwnerHeartbeat(getSessionId());
    }
    return;
  }

  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  session.reconnectBusy = false;
  session.isReady = false;
  session.lastQr = null;
  session.lastQrGeneratedAt = null;
  session.socketGeneration += 1;
  closeSocketQuietly(session.sock, 'Bot disabled/disconnected');
  session.sock = null;
  try {
    await Promise.race([
      releaseSessionOwner(session.sessionId, { abortWait: shuttingDown }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1_000).unref()),
    ]);
  } catch {
    // Bounded release; TTL expires if Redis is unreachable.
  }
}

export async function shutdownAllBotSessions(): Promise<void> {
  const ids = [...sessions.keys()];
  await Promise.all(ids.map((id) => disconnectBotSession(id, { shuttingDown: true })));
  sessions.clear();
}

export async function startAllEnabledBotSessions(): Promise<void> {
  if (!isWorkerRole()) return;
  const bots = await db.listWhatsappBots();
  for (const bot of bots) {
    if (bot.status === 'disabled') continue;
    if (isDefaultBotSession(bot.id, bot.sessionId)) continue;
    void connectBotSession(bot.id).catch((error: unknown) => {
      logger.error({ error, botId: bot.id }, '[WhatsApp] Secondary bot initial connect failed');
    });
  }
}

/**
 * Multi-bot test double transport hook (used by `outbound.ts` when enabled in integration tests).
 */
export async function sendViaMultiBotDouble(
  botId: string,
  phone: string,
  content: string | AnyMessageContent,
): Promise<{ key: { id: string } } | null> {
  const sim = simulatedSessions.get(botId);
  if (!sim || !sim.isReady) return null;
  simulatedMsgSeq += 1;
  const queuedIds = simulatedNextMsgIds.get(botId);
  const waMessageId = queuedIds?.shift() ?? `sim-${botId}-${simulatedMsgSeq}`;
  capturedSends.push({ botId, phone, content, waMessageId });
  return { key: { id: waMessageId } };
}

export function isMultiBotDoubleActive(): boolean {
  return multiBotDoubleActive;
}

/**
 * Multi-bot WhatsApp test double for isolated integration tests (#119–#129).
 * Represents independent accounts with controllable connection state, pairing,
 * owner loss, inbound events, and captured outbound sends per bot.
 */
export const multiBotTestDouble = {
  enable() {
    multiBotDoubleActive = true;
    simulatedSessions.clear();
    simulatedNextMsgIds.clear();
    capturedSends.length = 0;
    capturedEvents.length = 0;
    simulatedMsgSeq = 0;
  },
  disable() {
    multiBotDoubleActive = false;
    simulatedSessions.clear();
    simulatedNextMsgIds.clear();
    capturedSends.length = 0;
    capturedEvents.length = 0;
  },
  queueOutboundMessageId(botId: string, waMessageId: string) {
    const list = simulatedNextMsgIds.get(botId) ?? [];
    list.push(waMessageId);
    simulatedNextMsgIds.set(botId, list);
  },
  async emitAck463(botId: string, input: { remoteJid: string; msgId?: string | null }) {
    capturedEvents.push({ botId, type: 'receipt', detail: `463:${input.msgId ?? ''}` });
    return handleOutboundAck463({ botId, remoteJid: input.remoteJid, msgId: input.msgId });
  },
  registerBot(input: {
    botId: string;
    sessionId: string;
    phone?: string | null;
    isReady?: boolean;
    state?: WaSessionState;
    qr?: string | null;
    pairingCode?: string | null;
    pairingPhone?: string | null;
  }): SimulatedBotRecord {
    const isReady = input.isReady ?? false;
    const now = new Date().toISOString();
    const record: SimulatedBotRecord = {
      botId: input.botId,
      sessionId: input.sessionId,
      phone: input.phone ?? null,
      isReady,
      state: input.state ?? (isReady ? 'ready' : input.qr ? 'qr' : 'connecting'),
      qr: input.qr ?? null,
      qrGeneratedAt: input.qr ? now : null,
      pairingCode: input.pairingCode ?? null,
      pairingPhone: input.pairingPhone ?? null,
      pairingGeneratedAt: input.pairingCode ? now : null,
      ownerLost: false,
      lastIncident: null,
      disconnected: !isReady,
    };
    simulatedSessions.set(input.botId, record);
    return record;
  },
  setQr(botId: string, qr: string | null, pairingCode: string | null = null) {
    const sim = simulatedSessions.get(botId);
    if (!sim) throw new Error(`Simulated bot ${botId} not registered`);
    const now = new Date().toISOString();
    sim.qr = qr;
    sim.qrGeneratedAt = qr ? now : null;
    sim.pairingCode = pairingCode;
    sim.pairingGeneratedAt = pairingCode ? now : null;
    if (!sim.isReady) {
      sim.state = pairingCode ? 'pairing' : qr ? 'qr' : 'connecting';
    }
  },
  setReady(botId: string, ready: boolean, state?: WaSessionState) {
    const sim = simulatedSessions.get(botId);
    if (!sim) throw new Error(`Simulated bot ${botId} not registered`);
    sim.isReady = ready;
    sim.disconnected = !ready;
    sim.state = state ?? (ready ? 'ready' : 'connecting');
    if (ready) {
      sim.qr = null;
      sim.qrGeneratedAt = null;
      sim.pairingCode = null;
      sim.pairingGeneratedAt = null;
      sim.ownerLost = false;
    }
  },
  /** Simulates Baileys `connection === 'open'` with full authenticated-number verification. */
  async simulateOpen(
    botId: string,
    authenticatedPhone: string,
  ): Promise<{ ok: true; phone: string } | { ok: false; error: string }> {
    const sim = simulatedSessions.get(botId);
    if (!sim) throw new Error(`Simulated bot ${botId} not registered`);
    const result = await verifyAuthenticatedBotPhone(botId, authenticatedPhone);
    if (!result.ok) {
      sim.isReady = false;
      sim.state = 'connecting';
      sim.lastIncident = result.error;
      capturedEvents.push({ botId, type: 'auth_rejected', detail: result.error });
      return result;
    }
    sim.phone = result.phone;
    sim.isReady = true;
    sim.disconnected = false;
    sim.state = 'ready';
    sim.qr = null;
    sim.qrGeneratedAt = null;
    sim.pairingCode = null;
    sim.pairingGeneratedAt = null;
    sim.ownerLost = false;
    sim.lastIncident = null;
    capturedEvents.push({ botId, type: 'open', detail: result.phone });
    return result;
  },
  /** Simulates Redis session ownership loss for ONE bot; all other bots remain unaffected. */
  simulateOwnerLost(botId: string) {
    const sim = simulatedSessions.get(botId);
    if (!sim) throw new Error(`Simulated bot ${botId} not registered`);
    sim.isReady = false;
    sim.ownerLost = true;
    sim.lastIncident = 'owner_lost';
    sim.state = 'connecting';
    sim.qr = null;
    sim.qrGeneratedAt = null;
    capturedEvents.push({ botId, type: 'owner_lost' });
  },
  /** Simulates an incoming WhatsApp message on a specific bot account (with per-bot dedup). */
  async emitIncoming(
    botId: string,
    input: {
      id?: string;
      from: string;
      body: string;
      quotedMessageId?: string | null;
    },
  ): Promise<boolean> {
    const bot = await db.getWhatsappBotById(botId);
    if (!bot || bot.status !== 'active') {
      return false;
    }
    const sim = simulatedSessions.get(botId);
    if (!sim || !sim.isReady) return false;
    const messageId =
      input.id ?? `in-${botId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let processed = false;
    await processInboundMessageOnce(
      messageId,
      async () => {
        processed = true;
        capturedEvents.push({ botId, type: 'incoming', detail: input.from });
        const phoneDigits = jidToPhone(input.from);
        const msg: IncomingMessage = {
          id: messageId,
          botId,
          from: input.from.includes('@') ? input.from : `${phoneDigits}@s.whatsapp.net`,
          body: input.body,
          type: 'conversation',
          selectedButtonId: null,
          selectedRowId: null,
          quotedMessageId: input.quotedMessageId ?? null,
          raw: {},
          getContact: async () => ({ number: phoneDigits, id: { user: phoneDigits } }),
          reply: async (text: string) => {
            const { sendMessage } = await import('./outbound');
            return sendMessage(phoneDigits, text, { botId });
          },
        };
        for (const cb of waState.messageCallbacks) {
          await cb(msg);
        }
      },
      botId,
    );
    return processed;
  },
  getSent(botId?: string): CapturedBotSend[] {
    return botId ? capturedSends.filter((s) => s.botId === botId) : [...capturedSends];
  },
  getEvents(botId?: string): CapturedBotEvent[] {
    return botId ? capturedEvents.filter((e) => e.botId === botId) : [...capturedEvents];
  },
  getBot(botId: string): SimulatedBotRecord | undefined {
    return simulatedSessions.get(botId);
  },
  clearCaptures() {
    capturedSends.length = 0;
    capturedEvents.length = 0;
  },
};
