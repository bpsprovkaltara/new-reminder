import { isHostedPnUser, isPnUser, type Contact, type WAMessage } from '@whiskeysockets/baileys';

export function isPnJid(jid: string | null | undefined): boolean {
  if (!jid) return false;
  return isPnUser(jid) === true || isHostedPnUser(jid) === true;
}

export function isLidJid(jid: string | null | undefined): boolean {
  return !!jid && jid.endsWith('@lid');
}

export type SenderJids = {
  rawFrom: string;
  pnAlt: string | null;
};

/** Prefer Baileys `remoteJidAlt` / `participantAlt` when the primary sender JID is @lid. */
export function pickIncomingSenderJids(m: WAMessage): SenderJids {
  const remoteJid = m.key.remoteJid ?? '';
  const participantJid = m.key.participant ?? null;
  const remoteJidAlt = m.key.remoteJidAlt ?? null;
  const participantAlt = m.key.participantAlt ?? null;

  if (participantJid) {
    return {
      rawFrom: participantJid,
      pnAlt: isPnJid(participantAlt) ? participantAlt : null,
    };
  }

  return {
    rawFrom: remoteJid,
    pnAlt: isPnJid(remoteJidAlt) ? remoteJidAlt : null,
  };
}

export function ingestContactIntoLidMap(
  contact: Partial<Contact>,
  map: Map<string, string>,
): number {
  let added = 0;
  if (contact.lid && contact.id && isPnJid(contact.id)) {
    map.set(contact.lid, contact.id);
    added += 1;
  }
  if (contact.lid && contact.phoneNumber && isPnJid(contact.phoneNumber)) {
    map.set(contact.lid, contact.phoneNumber);
    added += 1;
  }
  if (contact.id && isLidJid(contact.id) && contact.phoneNumber && isPnJid(contact.phoneNumber)) {
    map.set(contact.id, contact.phoneNumber);
    added += 1;
  }
  return added;
}
