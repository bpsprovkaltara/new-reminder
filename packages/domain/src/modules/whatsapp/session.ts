import qrcode from 'qrcode-terminal';
import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
  proto,
  type WASocket,
} from '@whiskeysockets/baileys';
import { Boom } from '@hapi/boom';
import { useDBAuthState } from '../../adapters/messaging/db-auth-state';
import * as waAuthRepo from '../../repositories/wa-auth.repository';
import { defaults } from '../../config/defaults';
import { env } from '../../config/env';
import { getCurrentTime } from '../../config/time';
import * as db from '../../db/database';
import { getRedisConnection, REDIS_KEY_PREFIX } from '../../infra/redis';
import { takeNotificationMsgId } from '../../infra/notification-msgid-map';
import { processInboundMessageOnce } from '../../infra/inbound-message-dedup';
import { blockReachOut } from '../../infra/reachout-suppression';
import { startOwnerHeartbeat, waitForSessionOwner } from '../../infra/wa-owner';
import { logWhatsapp as logger } from '../../logger';
import { metrics } from '../../metrics';
import {
  formatOutageDuration,
  noteDisconnected,
  noteReady,
  restoreDisconnected,
  touchReady,
} from '../../infra/wa-connection-state';
import { operationalSettings } from '../../services/operational-settings.service';
import { normalizeIncomingMessage } from './incoming';
import { ingestContacts, prefetchLidMappingsForKnownUsers } from './lid-map';
import { sendMessage } from './outbound';
import {
  MAX_RECONNECT_ATTEMPTS,
  MAX_PAIRING_CODE_FAILURES,
  POST_CONNECT_SYNC_DELAY_MS,
  WA_ZOMBIE_EVENT_TIMEOUT_MS,
  WA_ZOMBIE_WATCHDOG_INTERVAL_MS,
  WA_ACK_ERROR_ACCOUNT_RESTRICTION,
  waState,
  type WaVersion,
} from './state';
import {
  armPairingWaitAlert,
  clearPairingWaitTimer,
  exhaustedCooldownDelayMs,
  getPairingPhone,
  getSessionId,
  jidToPhone,
  postAlert,
  postLogoutAlert,
  reconnectDelayMs,
  shouldRequestPairingCode,
  sleep,
  nextReconnectAction,
} from './util';

export function isZombieConnection(
  isReady: boolean,
  socketOpen: boolean,
  lastEventAt: number | null,
  now = Date.now(),
): 'socket_not_open' | 'stale_event' | null {
  if (!isReady) return null;
  if (!socketOpen) return 'socket_not_open';
  if (lastEventAt === null || now - lastEventAt > WA_ZOMBIE_EVENT_TIMEOUT_MS) return 'stale_event';
  return null;
}

function startZombieWatchdog(generation: number): void {
  if (waState.zombieWatchdog) clearInterval(waState.zombieWatchdog);
  waState.zombieWatchdog = setInterval(() => {
    if (generation !== waState.socketGeneration || !waState.isReady) return;
    const reason = isZombieConnection(
      waState.isReady,
      waState.sock?.ws.isOpen ?? false,
      waState.lastEventAt,
    );
    if (!reason) {
      void touchReady();
      return;
    }
    metrics.zombieConnections.inc({ reason });
    logger.warn({ reason }, '[WhatsApp] Ready connection appears unresponsive');
  }, WA_ZOMBIE_WATCHDOG_INTERVAL_MS);
  waState.zombieWatchdog.unref();
}

export async function clearFailedPairingCredentials(currentSock: WASocket): Promise<void> {
  if (currentSock.authState.creds.registered) return;
  currentSock.authState.creds.pairingCode = undefined;
  delete currentSock.authState.creds.me;
  waState.lastPairingCode = null;
  waState.lastPairingGeneratedAt = null;
  waState.pairingRequestGeneration = 0;
  if (waState.saveCredsRef) await waState.saveCredsRef();
}

export function shouldCountPairingCloseFailure(statusCode: number | undefined): boolean {
  return statusCode !== DisconnectReason.restartRequired;
}

export async function recordPairingCodeFailure(currentSock: WASocket): Promise<void> {
  waState.pairingCodeFailures += 1;
  await clearFailedPairingCredentials(currentSock);
  if (waState.pairingCodeFailures === MAX_PAIRING_CODE_FAILURES) {
    await postAlert(
      'pairing_wait',
      `WhatsApp pairing code failed ${MAX_PAIRING_CODE_FAILURES} consecutive times. Pairing code requests stopped; scan the QR from the dashboard.`,
    );
  }
}

export async function requestPairingCodeForSocket(generation: number): Promise<void> {
  const currentSock = waState.sock;
  if (!currentSock || generation !== waState.socketGeneration || currentSock.authState.creds.registered) return;
  if (!env.BAILEYS_PAIRING_CODE || waState.pairingCodeFailures >= MAX_PAIRING_CODE_FAILURES || waState.pairingRequestGeneration === generation) return;

  const phone = getPairingPhone();
  if (!phone) {
    waState.pairingRequestGeneration = generation;
    logger.warn(
      '[WhatsApp] BAILEYS_PAIRING_CODE enabled but BAILEYS_PAIRING_PHONE/BOT_PHONE is empty; QR login remains available when enabled',
    );
    return;
  }

  waState.pairingRequestGeneration = generation;
  waState.lastPairingPhone = phone;
  try {
    const pairingCode = await currentSock.requestPairingCode(phone);
    if (generation !== waState.socketGeneration) return;
    waState.lastPairingCode = pairingCode;
    waState.lastPairingGeneratedAt = new Date().toISOString();
    logger.warn('[WhatsApp] Pairing code generated; open WhatsApp Linked Devices > Link with phone number');
  } catch {
    if (generation !== waState.socketGeneration) return;
    await recordPairingCodeFailure(currentSock);
    logger.error('[WhatsApp] Failed requesting pairing code; QR login remains available when enabled');
  }
}

export function getDisconnectStatusCode(error: unknown): number | undefined {
  return error instanceof Boom
    ? error.output?.statusCode
    : (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
}

export async function notifyAdmins(
  type: keyof typeof defaults.MESSAGES,
  vars: Record<string, string> = {},
): Promise<void> {
  const template = defaults.MESSAGES[type];
  if (!template) return;

  let message = template.replace('{time}', getCurrentTime());
  for (const [name, value] of Object.entries(vars)) message = message.replaceAll(`{${name}}`, value);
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

/**
 * A routine reconnect (the WebSocket rotates about hourly) stays silent. Only a recovery that
 * follows an outage of at least `botHealth.minOutageMinutes` messages the administrators;
 * 0 disables recovery notices entirely.
 */
async function announceRecoveryIfOutage(generation: number): Promise<void> {
  const { outageMs, startedAt } = await noteReady(Date.now());
  if (outageMs === null || startedAt === null) return;
  let minOutageMinutes: number;
  try {
    minOutageMinutes = await operationalSettings.get('botHealth.minOutageMinutes');
  } catch {
    minOutageMinutes = 30;
  }
  const routine = minOutageMinutes <= 0 || outageMs < minOutageMinutes * 60_000;
  if (routine) {
    logger.info({ outageMs }, '[WhatsApp] Reconnected after a short interruption; admins not notified');
    return;
  }
  await sleep(POST_CONNECT_SYNC_DELAY_MS);
  if (generation !== waState.socketGeneration || !waState.isReady) {
    // Dropped again before the notice could go out: the outage is still the original one.
    await restoreDisconnected(startedAt);
    return;
  }
  await notifyAdmins('BOT_RECOVERED', { duration: formatOutageDuration(outageMs) });
}

const WA_VERSION_CACHE_KEY = `${REDIS_KEY_PREFIX}whatsapp:wa-web-version`;

export async function resolveWaVersion(): Promise<{ version?: WaVersion; source: string }> {
  let redis: ReturnType<typeof getRedisConnection> | null = null;
  try {
    redis = getRedisConnection();
  } catch {
    // Redis may be unavailable during startup; live version discovery still works.
  }

  const remember = async (version: WaVersion): Promise<void> => {
    try {
      await redis?.set(WA_VERSION_CACHE_KEY, JSON.stringify(version));
    } catch {
      // A cache write must not change the socket's version selection.
    }
  };

  try {
    const waWeb = await fetchLatestWaWebVersion();
    if (waWeb.version && waWeb.version.length === 3) {
      const version = waWeb.version as WaVersion;
      await remember(version);
      return { version, source: 'wa_web' };
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed fetching latest WA Web version');
  }

  try {
    const baileys = await fetchLatestBaileysVersion();
    if (baileys.version && baileys.version.length === 3) {
      const version = baileys.version as WaVersion;
      await remember(version);
      return { version, source: 'baileys_latest' };
    }
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Failed fetching latest Baileys version');
  }

  try {
    const cached = await redis?.get(WA_VERSION_CACHE_KEY);
    if (cached) {
      const parsed: unknown = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length === 3 && parsed.every(Number.isInteger)) {
        return { version: parsed as WaVersion, source: 'redis_cache' };
      }
    }
  } catch {
    // Invalid cache data or Redis failure falls through to Baileys' default.
  }

  return { source: 'default' };
}

/** Another process took the session lock: close our socket; the reconnect path waits for the lock. */
function onSessionOwnerLost(): void {
  logger.error({ sessionId: getSessionId() }, '[WhatsApp] Session owner lock lost to another process; closing socket');
  try {
    waState.sock?.end(new Error('WhatsApp session owner lost'));
  } catch {
    // Ignore best-effort socket shutdown failures.
  }
}

export async function connectSocket(): Promise<WASocket> {
  // Never open a second socket for the same account (e.g. during a rolling deploy).
  await waitForSessionOwner(getSessionId(), (owner) => {
    logger.warn({ sessionId: getSessionId(), owner }, '[WhatsApp] Waiting for the session owner lock');
  });
  startOwnerHeartbeat(getSessionId(), onSessionOwnerLost);
  const { state, saveCreds } = await useDBAuthState(getSessionId());
  waState.saveCredsRef = saveCreds;
  const baileysLogger = logger.child({ lib: 'baileys' });
  const { version, source } = await resolveWaVersion();
  logger.info({ version, source }, '[WhatsApp] Using WA version');
  const generation = waState.socketGeneration + 1;
  waState.socketGeneration = generation;

  const previousSock = waState.sock;
  if (waState.reconnectTimer) {
    clearTimeout(waState.reconnectTimer);
    waState.reconnectTimer = null;
  }
  if (waState.isReady && previousSock) {
    // Replacing a socket that never reported `close` (e.g. the owner lock moved): still a drop.
    waState.isReady = false;
    await noteDisconnected(Date.now());
  }
  if (waState.zombieWatchdog) {
    clearInterval(waState.zombieWatchdog);
    waState.zombieWatchdog = null;
  }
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

  waState.sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
    },
    logger: baileysLogger,
    printQRInTerminal: false,
    browser: ['Reminder Kegiatan BPS', 'Chrome', '1.0.0'],
  });

  waState.sock.ev.on('creds.update', async () => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
    if (waState.saveCredsRef) await waState.saveCredsRef();
  });

  waState.sock.ev.on('contacts.upsert', (contacts) => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
    const withLid = contacts.filter((c) => c.lid).length;
    logger.info(
      { total: contacts.length, withLid },
      '[WhatsApp] contacts.upsert',
    );
    ingestContacts(contacts);
  });

  waState.sock.ev.on('contacts.update', (contacts) => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
    ingestContacts(contacts);
  });

  waState.sock.ev.on('messages.update', (updates) => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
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
      void operationalSettings
        .get('antiBan.reachoutBlockTtlHours')
        .then((hours) => hours * 3_600_000)
        .catch(() => env.REACHOUT_BLOCK_TTL_MS)
        .then((ttlMs) => blockReachOut(blockedPhone, ttlMs))
        .then(() =>
          postAlert(
            'reachout_restricted',
            'WhatsApp ack 463: outreach suppression is active. Wait for an inbound reply. Do not restart, logout, or re-pair.',
          ),
        )
        .catch((e: unknown) => {
          logger.warn({ e }, '[WhatsApp] blockReachOut failed');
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
              const { enqueueNotificationWebhook } = await import('../../queues/notification-queue');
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

  waState.sock.ev.on('connection.update', async (update) => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      waState.lastQr = qr;
      waState.lastQrGeneratedAt = new Date().toISOString();
      armPairingWaitAlert();
      if (shouldRequestPairingCode() && waState.pairingCodeFailures < MAX_PAIRING_CODE_FAILURES) {
        void requestPairingCodeForSocket(generation);
      } else if (env.BAILEYS_PRINT_QR_IN_TERMINAL) {
        qrcode.generate(qr, { small: true });
      }
    }

    if (connection === 'open') {
      waState.isReady = true;
      waState.lastEventAt = Date.now();
      startZombieWatchdog(generation);
      waState.lastQr = null;
      waState.lastQrGeneratedAt = null;
      waState.lastPairingCode = null;
      waState.lastPairingPhone = null;
      waState.lastPairingGeneratedAt = null;
      waState.pairingRequestGeneration = 0;
      waState.pairingCodeFailures = 0;
      waState.reconnectAttempts = 0;
      waState.reconnectBusy = false;
      waState.reconnectCooldown = false;
      if (waState.reconnectTimer) {
        clearTimeout(waState.reconnectTimer);
        waState.reconnectTimer = null;
      }
      clearPairingWaitTimer();
      metrics.reconnectSuccess.inc();
      const userJid = waState.sock?.user?.id;
      waState.adminPhone = userJid ? jidToPhone(userJid) : null;
      void import('../../services/whatsapp-bot.service')
        .then(({ adoptOriginalWhatsappBot }) =>
          adoptOriginalWhatsappBot({
            sessionId: getSessionId(),
            fallbackPhone: waState.adminPhone,
          }),
        )
        .catch((error: unknown) => {
          logger.warn({ error }, '[WhatsApp] Bot adoption sync skipped');
        });
      try {
        const { resumeReminderWorker } = await import('../../queues/reminder-queue');
        await resumeReminderWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] resumeReminderWorker skipped');
      }
      try {
        const { resumeNotificationWorker } = await import('../../queues/notification-queue');
        await resumeNotificationWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] resumeNotificationWorker skipped');
      }
      if (waState.sock) {
        void prefetchLidMappingsForKnownUsers(waState.sock);
      }
      void announceRecoveryIfOutage(generation).catch((error: unknown) => {
        logger.warn({ error }, '[WhatsApp] recovery notice skipped');
      });
      for (const callback of waState.readyCallbacks) {
        await callback();
      }
    }

    if (connection === 'close') {
      const wasReady = waState.isReady;
      waState.isReady = false;
      // A QR belongs to the socket that issued it; never show it after that socket closes.
      waState.lastQr = null;
      waState.lastQrGeneratedAt = null;
      if (waState.zombieWatchdog) {
        clearInterval(waState.zombieWatchdog);
        waState.zombieWatchdog = null;
      }
      // Record the drop; nothing is sent now (the socket is down and a routine reconnect is silent).
      if (wasReady) await noteDisconnected(Date.now());

      try {
        const { pauseReminderWorker } = await import('../../queues/reminder-queue');
        await pauseReminderWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] pauseReminderWorker skipped');
      }
      try {
        const { pauseNotificationWorker } = await import('../../queues/notification-queue');
        await pauseNotificationWorker();
      } catch (error) {
        logger.warn({ error }, '[WhatsApp] pauseNotificationWorker skipped');
      }

      const statusCode = getDisconnectStatusCode(lastDisconnect?.error);
      if (shouldCountPairingCloseFailure(statusCode) && waState.sock && !waState.sock.authState.creds.registered && waState.lastPairingCode) {
        await recordPairingCodeFailure(waState.sock);
      }
      // Saat Baileys meminta "restart required", pairing biasanya perlu restart cepat.
      // Backoff reconnect yang panjang bisa bikin sesi jadi invalid hingga butuh re-auth.
      if (statusCode === DisconnectReason.restartRequired) {
        logger.info({ statusCode }, '[WhatsApp] Restart required; reconnect quickly');
        if (waState.reconnectTimer) {
          clearTimeout(waState.reconnectTimer);
          waState.reconnectTimer = null;
        }
        waState.reconnectAttempts = 0;
        waState.reconnectBusy = false;
        waState.reconnectTimer = setTimeout(() => {
          waState.reconnectTimer = null;
          waState.reconnectBusy = false;
          void connectSocket().catch((error: unknown) => {
            logger.error({ error }, '[WhatsApp] Quick reconnect failed');
            metrics.reconnectFailures.inc();
            scheduleReconnect();
          });
        }, 1000);
        return;
      }
      if (statusCode === DisconnectReason.loggedOut) {
        if (env.BAILEYS_PAIRING_CODE && waState.sock && !waState.sock.authState.creds.registered) {
          logger.warn({ statusCode }, '[WhatsApp] Pairing session rejected before registration; clearing stale pairing state');
          await clearFailedPairingCredentials(waState.sock);
          scheduleReconnect();
          return;
        }
        logger.error({ statusCode }, '[WhatsApp] Logged out (401); queue worker paused; alerting');
        waState.lastQr = null;
        waState.lastQrGeneratedAt = null;
        clearPairingWaitTimer();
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
      if (env.BAILEYS_PAIRING_CODE && waState.sock && !waState.sock.authState.creds.registered) {
        await clearFailedPairingCredentials(waState.sock);
      }
      // An unpaired socket closes with timedOut when its QR refs run out. That is
      // the operator not scanning yet, not an outage, so the next QR comes at the base delay.
      if (statusCode === DisconnectReason.timedOut && waState.sock && !waState.sock.authState.creds.registered) {
        waState.reconnectAttempts = 0;
      }
      scheduleReconnect();
    }
  });

  waState.sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (generation !== waState.socketGeneration) return;
    waState.lastEventAt = Date.now();
    // Baileys can emit different upsert types depending on the source (new message vs append/history-like events).
    // We only handle user-facing incoming messages, but both `notify` and `append` are relevant.
    if (type !== 'notify' && type !== 'append') return;
    for (const message of messages) {
      if (message.key.fromMe) continue;
      const messageId = message.key.id ?? '';
      await processInboundMessageOnce(messageId, async () => {
        const normalized = await normalizeIncomingMessage(message);
        for (const callback of waState.messageCallbacks) {
          await callback(normalized);
        }
      });
    }
  });

  return waState.sock;
}

export function scheduleReconnect(): void {
  const action = nextReconnectAction({
    attempts: waState.reconnectAttempts,
    busy: waState.reconnectBusy,
    cooldown: waState.reconnectCooldown,
  });
  if (action === 'skip') return;
  if (waState.reconnectTimer) {
    clearTimeout(waState.reconnectTimer);
    waState.reconnectTimer = null;
  }
  if (action === 'cooldown') {
    scheduleExhaustedCooldown();
    return;
  }

  waState.reconnectCooldown = false;
  waState.reconnectBusy = true;
  waState.reconnectAttempts += 1;
  metrics.reconnectAttempts.inc();
  const delay = reconnectDelayMs();
  waState.reconnectTimer = setTimeout(() => {
    waState.reconnectTimer = null;
    waState.reconnectBusy = false;
    void connectSocket().catch((error: unknown) => {
      logger.error({ error }, '[WhatsApp] Reconnect failed');
      metrics.reconnectFailures.inc();
      scheduleReconnect();
    });
  }, delay);
}

function scheduleExhaustedCooldown(): void {
  metrics.messagesFailed.inc({ stage: 'reconnect_exhausted' });
  const delay = exhaustedCooldownDelayMs();
  // Do not process.exit. Role `all` would take web and scheduler down with the socket.
  logger.error(
    { delayMs: delay, attempts: waState.reconnectAttempts },
    '[WhatsApp] Reconnect exhausted; cooldown retry scheduled',
  );
  void postAlert(
    'reconnect_exhausted',
    `WhatsApp reconnect exhausted after ${MAX_RECONNECT_ATTEMPTS} attempts at ${getCurrentTime()}. A cooldown retry is scheduled. Do not restart or re-pair while ack 463/475 is active.`,
  );
  waState.reconnectCooldown = true;
  waState.reconnectBusy = true;
  waState.reconnectTimer = setTimeout(() => {
    waState.reconnectTimer = null;
    waState.reconnectBusy = false;
    waState.reconnectCooldown = false;
    waState.reconnectAttempts = 0;
    void connectSocket().catch((error: unknown) => {
      logger.error({ error }, '[WhatsApp] Cooldown reconnect failed');
      metrics.reconnectFailures.inc();
      scheduleReconnect();
    });
  }, delay);
}

export function createClient(): void {
  void connectSocket().catch((error: unknown) => {
    logger.error({ error }, '[WhatsApp] Initial connect failed');
    metrics.reconnectFailures.inc();
    scheduleReconnect();
  });
}

