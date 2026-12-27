import type { WASocket } from '@whiskeysockets/baileys';
import { defaults } from '../../config/defaults';
import { env } from '../../config/env';
import * as db from '../../db/database';
import type { IncomingMessage } from '../../interfaces/whatsapp/incoming-message';
import { logWhatsapp as logger } from '../../logger';
import { resolveLidToPnJid, storeLidMapping } from './lid-map';
import { sendMessage, setSendMessageOverride } from './outbound';
import {
  connectBotSession,
  disconnectBotSession,
  isBotReady,
  isMultiBotDoubleActive,
  multiBotTestDouble,
  shutdownAllBotSessions,
  startAllEnabledBotSessions,
} from './registry';
import { createClient } from './session';
import { waState } from './state';
import { getPairingPhone, getSessionId, phoneToJid, reconnectDelayMs } from './util';
import { releaseSessionOwner } from '../../infra/wa-owner';

export async function sendToAdmins(text: string): Promise<void> {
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

export function onReady(callback: () => Promise<void> | void): () => void {
  waState.readyCallbacks.add(callback);
  return () => waState.readyCallbacks.delete(callback);
}

export function onMessage(callback: (message: IncomingMessage) => Promise<void> | void): () => void {
  waState.messageCallbacks.add(callback);
  return () => waState.messageCallbacks.delete(callback);
}

export async function sendStatus(text: string): Promise<unknown | null> {
  if (!waState.sock || !waState.isReady) return null;
  try {
    const users = await db.getAllActiveUsers();
    const statusJidList = users
      .filter((u) => u.phone && u.phone !== defaults.BOT_PHONE)
      .map((u) => phoneToJid(u.phone));
    return await waState.sock.sendMessage(
      'status@broadcast',
      { text },
      { statusJidList, backgroundColor: '#1f2937', font: 0 },
    );
  } catch (error) {
    logger.error({ error }, '[WhatsApp] Failed posting status');
    return null;
  }
}

export async function isRegisteredUser(phone: string): Promise<boolean | null> {
  if (!waState.sock || !waState.isReady) return null;
  try {
    const jid = phoneToJid(phone);
    const result = await waState.sock.onWhatsApp(jid);
    return Array.isArray(result) ? Boolean(result[0]?.exists) : false;
  } catch (error) {
    logger.warn({ error, phone }, '[WhatsApp] isRegisteredUser lookup failed');
    return null;
  }
}

export function getIsReady(): boolean {
  return waState.isReady;
}

export function getAdminPhone(): string | null {
  return waState.adminPhone;
}

export function getClient(): WASocket | null {
  return waState.sock;
}

export function getReconnectAttempts(): number {
  return waState.reconnectAttempts;
}

export function getOutboundQueueDepth(): number {
  return waState.outboundQueue.length;
}

export function getPairingStatus(): {
  enabled: boolean;
  phone: string | null;
  code: string | null;
  generatedAt: string | null;
} {
  return {
    enabled: env.BAILEYS_PAIRING_CODE,
    phone: waState.lastPairingPhone ?? getPairingPhone(),
    code: waState.lastPairingCode,
    generatedAt: waState.lastPairingGeneratedAt,
  };
}

export function getQr(): { qr: string | null; generatedAt: string | null } {
  return { qr: waState.lastQr, generatedAt: waState.lastQrGeneratedAt };
}

export async function shutdown(): Promise<void> {
  await shutdownAllBotSessions();
  if (waState.reconnectTimer) clearTimeout(waState.reconnectTimer);
  waState.reconnectTimer = null;
  waState.reconnectBusy = false;
  waState.isReady = false;
  waState.socketGeneration += 1;
  if (waState.sock?.ev?.removeAllListeners) {
    waState.sock.ev.removeAllListeners('creds.update');
    waState.sock.ev.removeAllListeners('connection.update');
    waState.sock.ev.removeAllListeners('messages.upsert');
    waState.sock.ev.removeAllListeners('contacts.upsert');
    waState.sock.ev.removeAllListeners('contacts.update');
    waState.sock.ev.removeAllListeners('messages.update');
  }
  if (waState.sock?.end) {
    waState.sock.end(new Error('Graceful shutdown'));
  }
  waState.sock = null;
  // Hand the session to a waiting replacement (rolling deploy) without waiting for the TTL.
  // Bounded: an unreachable Redis must not stall shutdown; the lock then expires by TTL.
  try {
    await Promise.race([
      releaseSessionOwner(getSessionId()),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 1_000).unref()),
    ]);
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Releasing the session owner lock failed; it expires on its own');
  }
}


export const wa = {
  createClient,
  startAllEnabledBotSessions,
  connectBotSession,
  disconnectBotSession,
  onReady,
  onMessage,
  getClient,
  getIsReady,
  isBotReady: (botId: string): boolean => {
    if (isMultiBotDoubleActive()) return isBotReady(botId);
    if (botId === 'bot_default') return wa.getIsReady();
    return isBotReady(botId);
  },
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
  getSocketGeneration: () => waState.socketGeneration,
  resolveLidToPnJid,
  storeLidMapping,
  getLidMapSize: () => waState.lidToJidMap.size,
  setSendMessageOverride,
  setIsReady: (ready: boolean) => {
    waState.isReady = ready;
  },
  multiBot: multiBotTestDouble,
};
