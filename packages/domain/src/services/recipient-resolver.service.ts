import { env } from '../config/env';
import { getPrisma } from '../infra/prisma';
import { getRedisConnection } from '../infra/redis';
import { logger as rootLogger } from '../logger';
import {
  isMenaraSyncConfigured,
  runMenaraIncremental,
} from './menara-sync.service';
import { normalizePhone } from './user-import.service';

const logger = rootLogger.child({ module: 'recipient-resolver' });

export const ON_DEMAND_SYNC_COOLDOWN_MS = 30_000;
const COOLDOWN_KEY = () => `${env.REDIS_KEY_PREFIX}menara:ondemand-sync:cooldown`;

let inFlightSync: Promise<boolean> | null = null;
let lastSyncAttemptAtMs = 0;

export type NormalizedRecipientSelector =
  | { kind: 'menaraPegawaiId'; value: string }
  | { kind: 'nip'; value: string }
  | { kind: 'phone'; value: string };

export type ResolvedRecipientUser = {
  phone: string;
  name: string;
  isActive: boolean;
  contactTrust: 'cold' | 'verified';
  menaraPegawaiId: string | null;
};

export function parseRecipientSelector(input: {
  phone?: unknown;
  recipient?: unknown;
}):
  | { ok: true; selector: NormalizedRecipientSelector }
  | { ok: false; error: 'phone_message_required' | 'invalid_recipient' | 'invalid_phone' } {
  const hasTopLevelPhone =
    typeof input.phone === 'string' && input.phone.trim().length > 0;
  const hasRecipient = input.recipient !== undefined && input.recipient !== null;

  if (hasTopLevelPhone && hasRecipient) {
    return { ok: false, error: 'invalid_recipient' };
  }

  if (hasTopLevelPhone) {
    const normalized = normalizePhone((input.phone as string).trim());
    if (!normalized) return { ok: false, error: 'invalid_phone' };
    return { ok: true, selector: { kind: 'phone', value: normalized } };
  }

  if (!hasRecipient) {
    return { ok: false, error: 'phone_message_required' };
  }

  if (typeof input.recipient !== 'object' || Array.isArray(input.recipient)) {
    return { ok: false, error: 'invalid_recipient' };
  }

  const r = input.recipient as Record<string, unknown>;
  const menaraPegawaiId =
    typeof r.menaraPegawaiId === 'string' ? r.menaraPegawaiId.trim() : '';
  const nip = typeof r.nip === 'string' ? r.nip.trim() : '';
  const phone = typeof r.phone === 'string' ? r.phone.trim() : '';

  const provided = [
    menaraPegawaiId ? 'menaraPegawaiId' : null,
    nip ? 'nip' : null,
    phone ? 'phone' : null,
  ].filter(Boolean);

  if (provided.length !== 1) {
    return { ok: false, error: 'invalid_recipient' };
  }

  if (menaraPegawaiId) {
    return { ok: true, selector: { kind: 'menaraPegawaiId', value: menaraPegawaiId } };
  }
  if (nip) {
    return { ok: true, selector: { kind: 'nip', value: nip } };
  }
  const normalized = normalizePhone(phone);
  if (!normalized) return { ok: false, error: 'invalid_phone' };
  return { ok: true, selector: { kind: 'phone', value: normalized } };
}

export function formatNotificationEnvelope(
  message: string,
  appLabel?: string | null,
  topic?: string | null,
): string {
  const label = appLabel?.trim() || '';
  const cleanTopic = topic?.trim() || '';
  if (label && cleanTopic) {
    return `*[${label} · ${cleanTopic}]*\n${message}`;
  }
  if (label) {
    return `*[${label}]*\n${message}`;
  }
  if (cleanTopic) {
    return `*[${cleanTopic}]*\n${message}`;
  }
  return message;
}

async function acquireCooldownSlot(): Promise<boolean> {
  const now = Date.now();
  if (now - lastSyncAttemptAtMs < ON_DEMAND_SYNC_COOLDOWN_MS) {
    return false;
  }
  try {
    const res = await getRedisConnection().set(
      COOLDOWN_KEY(),
      String(now),
      'PX',
      ON_DEMAND_SYNC_COOLDOWN_MS,
      'NX',
    );
    if (res !== 'OK') return false;
  } catch {
    // Fall back to in-memory cooldown when Redis is unavailable.
  }
  lastSyncAttemptAtMs = now;
  return true;
}

/**
 * Runs a single-flight, 30-second-cooldown on-demand incremental Menara sync.
 * Returns true if a sync ran (or was joined in-flight), false if skipped due to
 * configuration or active cooldown.
 */
export async function triggerOnDemandMenaraSync(): Promise<boolean> {
  if (!isMenaraSyncConfigured()) return false;
  if (inFlightSync) return inFlightSync;

  const acquired = await acquireCooldownSlot();
  if (!acquired) return false;

  const run = (async () => {
    try {
      await runMenaraIncremental();
      return true;
    } catch (err) {
      logger.warn(
        { err },
        '[RecipientResolver] On-demand Menara incremental sync failed',
      );
      return false;
    } finally {
      inFlightSync = null;
    }
  })();

  inFlightSync = run;
  return run;
}

async function findLocalRecipient(
  selector: NormalizedRecipientSelector,
): Promise<
  | { ok: true; user: ResolvedRecipientUser }
  | { ok: false; error: 'unknown_user' | 'recipient_missing_phone' }
> {
  const prisma = getPrisma();

  if (selector.kind === 'phone') {
    const user = await prisma.user.findUnique({
      where: { phone: selector.value },
      select: {
        phone: true,
        name: true,
        isActive: true,
        contactTrust: true,
        menaraPegawaiId: true,
      },
    });
    if (user) return { ok: true, user };
    return { ok: false, error: 'unknown_user' };
  }

  if (selector.kind === 'menaraPegawaiId') {
    const user = await prisma.user.findUnique({
      where: { menaraPegawaiId: selector.value },
      select: {
        phone: true,
        name: true,
        isActive: true,
        contactTrust: true,
        menaraPegawaiId: true,
      },
    });
    if (user) return { ok: true, user };

    const roster = await prisma.menaraPegawai.findUnique({
      where: { id: selector.value },
      select: { id: true, deleted: true, nomorHp: true },
    });
    if (roster && !roster.deleted && (!roster.nomorHp || !normalizePhone(roster.nomorHp))) {
      return { ok: false, error: 'recipient_missing_phone' };
    }
    return { ok: false, error: 'unknown_user' };
  }

  // selector.kind === 'nip'
  const roster = await prisma.menaraPegawai.findFirst({
    where: { nip: selector.value, deleted: false },
    select: {
      id: true,
      nomorHp: true,
      user: {
        select: {
          phone: true,
          name: true,
          isActive: true,
          contactTrust: true,
          menaraPegawaiId: true,
        },
      },
    },
  });
  if (roster?.user) {
    return { ok: true, user: roster.user };
  }
  if (roster && (!roster.nomorHp || !normalizePhone(roster.nomorHp))) {
    return { ok: false, error: 'recipient_missing_phone' };
  }
  return { ok: false, error: 'unknown_user' };
}

export async function resolveNotificationRecipient(
  selector: NormalizedRecipientSelector,
): Promise<
  | { ok: true; user: ResolvedRecipientUser }
  | { ok: false; error: 'unknown_user' | 'recipient_missing_phone' }
> {
  const first = await findLocalRecipient(selector);
  if (first.ok) return first;

  if (isMenaraSyncConfigured()) {
    const synced = await triggerOnDemandMenaraSync();
    if (synced) {
      return findLocalRecipient(selector);
    }
  }
  return first;
}

/** Test-only helper to reset the 30-second cooldown between test cases. */
export async function _resetOnDemandSyncCooldown(): Promise<void> {
  lastSyncAttemptAtMs = 0;
  inFlightSync = null;
  try {
    await getRedisConnection().del(COOLDOWN_KEY());
  } catch {
    // ignore in unit tests
  }
}
