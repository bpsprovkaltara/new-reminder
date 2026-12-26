import { USyncQuery, USyncUser, type Contact, type WASocket } from '@whiskeysockets/baileys';
import { defaults } from '../../config/defaults';
import * as db from '../../db/database';
import { logWhatsapp as logger } from '../../logger';
import { ingestContactIntoLidMap, isLidJid } from '../whatsapp-lid';
import { waState } from './state';
import { phoneToJid } from './util';

export function storeLidMapping(lidJid: string, pnJid: string): void {
  if (!isLidJid(lidJid)) return;
  waState.lidToJidMap.set(lidJid, pnJid);
}

export function ingestContacts(contacts: Array<Partial<Contact>>): void {
  let added = 0;
  for (const contact of contacts) {
    added += ingestContactIntoLidMap(contact, waState.lidToJidMap);
  }
  if (added > 0) {
    logger.debug({ added, mapSize: waState.lidToJidMap.size }, '[WhatsApp] LID map updated from contacts');
  }
}

export async function persistLidMapping(lidJid: string, pnJid: string): Promise<void> {
  storeLidMapping(lidJid, pnJid);
  const currentSock = waState.sock;
  if (!currentSock) return;
  try {
    await currentSock.signalRepository.lidMapping.storeLIDPNMappings([{ lid: lidJid, pn: pnJid }]);
  } catch (error) {
    logger.warn({ error, lidJid, pnJid }, '[WhatsApp] Failed persisting LID mapping');
  }
}

export async function resolveLidViaUSync(lidJid: string): Promise<string | null> {
  const currentSock = waState.sock;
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

export async function resolveLidToPnJid(lidJid: string): Promise<string | null> {
  const cached = waState.lidToJidMap.get(lidJid);
  if (cached) return cached;

  const currentSock = waState.sock;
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

export async function prefetchLidMappingsForKnownUsers(currentSock: WASocket): Promise<void> {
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
      { userCount: jids.length, mapped: mappings.length, mapSize: waState.lidToJidMap.size },
      '[WhatsApp] Prefetched LID mappings for known users',
    );
  } catch (error) {
    logger.warn({ error }, '[WhatsApp] Prefetch LID mappings failed');
  }
}

