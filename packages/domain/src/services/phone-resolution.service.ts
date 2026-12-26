import type { IncomingMessage } from '../interfaces/whatsapp/incoming-message';

/**
 * Inbound phone identity resolution, extracted verbatim from
 * message.controller.ts (audit C1) — behavior must not change.
 */

export function normalizePhone(rawPhone: string): string {
  if (rawPhone.startsWith('0')) return `62${rawPhone.slice(1)}`;
  return rawPhone;
}

export function isLikelyPhone(raw: string): boolean {
  if (!raw) return false;
  if (raw.includes('@')) return false;
  // Business identity must be a normal phone-like identifier, not LID/internal ids.
  return /^(?:0|62)\d{7,15}$/.test(raw);
}

export async function resolvePhone(msg: IncomingMessage): Promise<string> {
  const fromParts = msg.from.split('@');
  const fromUser = fromParts[0]?.includes(':')
    ? fromParts[0].split(':')[0]
    : fromParts[0] || '';
  const fromDomain = fromParts[1] || '';

  if (
    (fromDomain === 's.whatsapp.net' || fromDomain === 'hosted') &&
    isLikelyPhone(fromUser)
  ) {
    return normalizePhone(fromUser);
  }

  const contact = await msg.getContact();
  const candidates = [contact.number || '', fromUser, contact.id?.user || ''];
  for (const candidate of candidates) {
    if (!isLikelyPhone(candidate)) continue;
    return normalizePhone(candidate);
  }
  // Keep unresolved raw identifier (e.g. LID) for optional fallback mapping in handler.
  return fromUser || '';
}
