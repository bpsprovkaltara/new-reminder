import path from 'node:path';
import { jidDecode } from '@whiskeysockets/baileys';
import { env } from '../../config/env';
import { logWhatsapp as logger } from '../../logger';
import { waState, BASE_RECONNECT_MS } from './state';

export async function postLogoutAlert(message: string): Promise<void> {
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

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function reconnectDelayMs(): number {
  const exp = Math.min(6, Math.max(0, waState.reconnectAttempts - 1));
  return Math.min(5 * 60 * 1000, BASE_RECONNECT_MS * 2 ** exp);
}

export function outboundJitterMs(): number {
  const max = Math.max(0, env.OUTBOUND_JITTER_MS);
  if (max === 0) return 0;
  return Math.floor(Math.random() * (max + 1));
}

export function normalizePairingPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  return digits;
}

export function getPairingPhone(): string | null {
  return normalizePairingPhone(env.BAILEYS_PAIRING_PHONE || env.BOT_PHONE);
}

export function shouldRequestPairingCode(): boolean {
  return env.BAILEYS_PAIRING_CODE && getPairingPhone() !== null;
}

export function getAuthDir(): string {
  return path.resolve(__dirname, '..', '..', env.BAILEYS_AUTH_DIR || '.baileys_auth');
}

export function getSessionId(): string {
  return env.BAILEYS_SESSION_ID || 'default';
}

export function phoneToJid(phone: string): string {
  if (phone.includes('@')) return phone;
  return `${phone}@s.whatsapp.net`;
}

export function jidToPhone(jid: string): string {
  const decoded = jidDecode(jid);
  const user = decoded?.user ?? jid.split('@')[0] ?? '';
  const phoneUser = user.includes(':') ? user.split(':')[0] : user;
  return phoneUser.startsWith('0') ? `62${phoneUser.slice(1)}` : phoneUser;
}

