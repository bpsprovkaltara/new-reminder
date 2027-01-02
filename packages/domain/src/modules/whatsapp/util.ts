import path from 'node:path';
import { jidDecode, type AuthenticationCreds } from '@whiskeysockets/baileys';
import { env } from '../../config/env';
import { tryAcquireOperatorAlertCooldown } from '../../infra/failure-alert-cooldown';
import { logWhatsapp as logger } from '../../logger';
import { assertPublicHttpUrl } from '../../services/notification-webhook.service';
import { operationalSettings } from '../../services/operational-settings.service';
import {
  BASE_RECONNECT_MS,
  EXHAUSTED_COOLDOWN_JITTER_MS,
  EXHAUSTED_COOLDOWN_MS,
  MAX_RECONNECT_ATTEMPTS,
  PAIRING_WAIT_ALERT_MS,
  waState,
} from './state';

export const ALERT_FETCH_TIMEOUT_MS = 5_000;

export type OperatorAlertKind =
  | 'logged_out'
  | 'reconnect_exhausted'
  | 'pairing_wait'
  | 'reachout_restricted';

type AlertOverride = {
  url: string;
  cooldownMs: number;
  fetchImpl: typeof fetch;
};

let alertOverride: AlertOverride | null = null;

/** Test seam. Production leaves this null and reads env. */
export const _test = {
  setAlertOverride(next: AlertOverride | null) {
    alertOverride = next;
  },
};

/**
 * Operator webhook outside WhatsApp. Payload is `{ text, source, kind }` only —
 * callers must not put phone numbers, message bodies, pairing codes, or QR data in `message`.
 * One retry. Cooldown is per kind in Redis so a restart does not re-spam.
 */
async function resolveAlertConfig(): Promise<{ url: string; cooldownMs: number; enforceSsrf: boolean }> {
  if (alertOverride) {
    return {
      url: alertOverride.url.trim(),
      cooldownMs: alertOverride.cooldownMs,
      enforceSsrf: false,
    };
  }
  let url = env.ALERT_WEBHOOK_URL.trim();
  let cooldownMs = env.FAILURE_ALERT_COOLDOWN_MS;
  try {
    url = (await operationalSettings.get('botHealth.alertWebhookUrl')).trim();
  } catch {
    // Fall back to environment default when settings store is unavailable.
  }
  try {
    const minutes = await operationalSettings.get('botHealth.failureAlertCooldownMinutes');
    cooldownMs = Math.max(0, minutes * 60_000);
  } catch {
    // Fall back to environment default.
  }
  return { url, cooldownMs, enforceSsrf: true };
}

export async function postAlert(kind: OperatorAlertKind, message: string): Promise<void> {
  const { url, cooldownMs, enforceSsrf } = await resolveAlertConfig();
  if (!url) return;
  if (enforceSsrf) {
    try {
      await assertPublicHttpUrl(url, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
    } catch (error) {
      logger.warn({ error, kind }, '[WhatsApp] operator alert webhook blocked by SSRF guard');
      return;
    }
  }
  const fetchImpl = alertOverride?.fetchImpl ?? fetch;
  let acquired = true;
  try {
    acquired = await tryAcquireOperatorAlertCooldown(kind, cooldownMs);
  } catch (error) {
    logger.warn({ error, kind }, '[WhatsApp] operator alert cooldown check failed; sending anyway');
  }
  if (!acquired) return;

  const body = JSON.stringify({ text: message, source: 'new-reminder', kind });
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(ALERT_FETCH_TIMEOUT_MS),
      });
      if (response.ok) return;
      lastError = new Error(`alert webhook status ${response.status}`);
    } catch (error) {
      lastError = error;
    }
  }
  logger.warn({ error: lastError, kind }, '[WhatsApp] ALERT_WEBHOOK_URL request failed');
}

export async function postLogoutAlert(message: string): Promise<void> {
  return postAlert('logged_out', message);
}

export function clearPairingWaitTimer(): void {
  if (!waState.pairingWaitTimer) return;
  clearTimeout(waState.pairingWaitTimer);
  waState.pairingWaitTimer = null;
}

/** Arms once. A later QR refresh must not postpone the alert. */
export function armPairingWaitAlert(): void {
  if (waState.pairingWaitTimer || waState.isReady) return;
  waState.pairingWaitTimer = setTimeout(() => {
    waState.pairingWaitTimer = null;
    if (waState.isReady) return;
    void postAlert(
      'pairing_wait',
      `WhatsApp QR/pairing has been waiting longer than ${PAIRING_WAIT_ALERT_MS / 60_000} minutes at the worker. Scan the QR from the dashboard. Do not restart or re-pair repeatedly.`,
    );
  }, PAIRING_WAIT_ALERT_MS);
  waState.pairingWaitTimer.unref?.();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function reconnectDelayMs(): number {
  const exp = Math.min(6, Math.max(0, waState.reconnectAttempts - 1));
  return Math.min(5 * 60 * 1000, BASE_RECONNECT_MS * 2 ** exp);
}

/** Bounded long retry after the fast budget. Jitter avoids a fleet reconnecting together. */
export function exhaustedCooldownDelayMs(random: () => number = Math.random): number {
  const unit = Math.min(1, Math.max(0, random()));
  return EXHAUSTED_COOLDOWN_MS + Math.floor(unit * (EXHAUSTED_COOLDOWN_JITTER_MS + 1));
}

/**
 * Fast backoff until `MAX_RECONNECT_ATTEMPTS`, then one cooldown timer.
 * Never `process.exit`: role `all` would also kill web and scheduler.
 * Logout 401 is not this path.
 */
export function nextReconnectAction(input: {
  attempts: number;
  busy: boolean;
  cooldown: boolean;
}): 'skip' | 'fast' | 'cooldown' {
  if (input.attempts >= MAX_RECONNECT_ATTEMPTS) {
    return input.cooldown ? 'skip' : 'cooldown';
  }
  if (input.busy) return 'skip';
  return 'fast';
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

/** The account these credentials belong to, or null before pairing succeeds (a pairing code sets `me` early, `account` does not). */
export function pairedAccountJid(creds: Pick<AuthenticationCreds, 'me' | 'account'>): string | null {
  return creds.account ? (creds.me?.id ?? null) : null;
}

export function jidToPhone(jid: string): string {
  const decoded = jidDecode(jid);
  const user = decoded?.user ?? jid.split('@')[0] ?? '';
  const phoneUser = user.includes(':') ? user.split(':')[0] : user;
  return phoneUser.startsWith('0') ? `62${phoneUser.slice(1)}` : phoneUser;
}

