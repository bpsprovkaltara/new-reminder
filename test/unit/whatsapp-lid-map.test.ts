import { test, vi, beforeEach, afterEach } from 'vitest';
import assert from 'node:assert/strict';

vi.hoisted(() => {
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

import { getPrisma } from '../../src/infra/prisma';
import { waState } from '../../src/modules/whatsapp/state';
import {
  ingestContacts,
  persistLidMapping,
  prefetchLidMappingsForKnownUsers,
  resolveLidToPnJid,
  resolveLidViaUSync,
  storeLidMapping,
} from '../../src/modules/whatsapp/lid-map';

const LID = '196554950504542@lid';
const PN = '6281234567890@s.whatsapp.net';

beforeEach(() => {
  waState.lidToJidMap.clear();
  waState.sock = null;
});

afterEach(() => {
  waState.sock = null;
});

test('storeLidMapping ignores non-LID JIDs', () => {
  storeLidMapping(PN, LID);
  assert.equal(waState.lidToJidMap.size, 0);
  storeLidMapping(LID, PN);
  assert.equal(waState.lidToJidMap.get(LID), PN);
});

test('ingestContacts batches contact updates', () => {
  ingestContacts([
    { id: PN, lid: LID, phoneNumber: PN },
    { id: 'ignored' },
  ]);
  assert.equal(waState.lidToJidMap.get(LID), PN);
});

test('persistLidMapping stores in Baileys when socket is present', async () => {
  const store = vi.fn(async () => {});
  waState.sock = {
    signalRepository: { lidMapping: { storeLIDPNMappings: store } },
  } as never;
  await persistLidMapping(LID, PN);
  assert.equal(waState.lidToJidMap.get(LID), PN);
  assert.equal(store.mock.calls.length, 1);
});

test('resolveLidToPnJid uses memory cache before socket lookups', async () => {
  waState.lidToJidMap.set(LID, PN);
  const result = await resolveLidToPnJid(LID);
  assert.equal(result, PN);
});

test('resolveLidToPnJid reads signal store then USync', async () => {
  const getPN = vi.fn(async () => PN);
  const executeUSyncQuery = vi.fn(async () => ({
    list: [{ id: '6281234567890', lid: LID }],
  }));
  waState.sock = {
    signalRepository: { lidMapping: { getPNForLID: getPN, storeLIDPNMappings: vi.fn() } },
    executeUSyncQuery,
  } as never;
  waState.lidToJidMap.delete(LID);
  const fromStore = await resolveLidToPnJid(LID);
  assert.equal(fromStore, PN);
  assert.equal(executeUSyncQuery.mock.calls.length, 0);

  getPN.mockResolvedValueOnce(null);
  const fromSync = await resolveLidViaUSync(LID);
  assert.ok(fromSync?.endsWith('@s.whatsapp.net'));
});

test('prefetchLidMappingsForKnownUsers loads DB phones into map', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.user = {
    findMany: async ({ where }: { where?: { isActive?: boolean; role?: string } }) => {
      if (where?.isActive) return [{ phone: '628111' }];
      if (where?.role === 'admin') return [{ phone: '628222' }];
      return [];
    },
  };

  const getLIDs = vi.fn(async () => [
    { lid: LID, pn: PN },
  ]);
  const sock = {
    signalRepository: { lidMapping: { getLIDsForPNs: getLIDs } },
  } as never;

  await prefetchLidMappingsForKnownUsers(sock);
  assert.equal(waState.lidToJidMap.get(LID), PN);
  assert.ok(getLIDs.mock.calls[0]![0].length >= 1);
});

test('persistLidMapping swallows store failures', async () => {
  const store = vi.fn(async () => {
    throw new Error('store-down');
  });
  waState.sock = {
    signalRepository: { lidMapping: { storeLIDPNMappings: store } },
  } as never;
  await persistLidMapping(LID, PN);
  assert.equal(waState.lidToJidMap.get(LID), PN);
  assert.equal(store.mock.calls.length, 1);
});

test('resolveLidViaUSync returns null without socket, empty list, or query error', async () => {
  waState.sock = null;
  assert.equal(await resolveLidViaUSync(LID), null);

  waState.sock = {
    executeUSyncQuery: async () => ({ list: [] }),
  } as never;
  assert.equal(await resolveLidViaUSync(LID), null);

  waState.sock = {
    executeUSyncQuery: async () => {
      throw new Error('usync-down');
    },
  } as never;
  assert.equal(await resolveLidViaUSync(LID), null);
});

test('resolveLidViaUSync keeps a JID that already includes @', async () => {
  const store = vi.fn(async () => {});
  waState.sock = {
    executeUSyncQuery: async () => ({ list: [{ id: PN, lid: LID }] }),
    signalRepository: { lidMapping: { storeLIDPNMappings: store } },
  } as never;
  const resolved = await resolveLidViaUSync(LID);
  assert.equal(resolved, PN);
});

test('resolveLidToPnJid falls through to USync when store lookup throws', async () => {
  waState.sock = {
    signalRepository: {
      lidMapping: {
        getPNForLID: async () => {
          throw new Error('store-read');
        },
      },
    },
    executeUSyncQuery: async () => ({ list: [] }),
  } as never;
  assert.equal(await resolveLidToPnJid(LID), null);
});

test('prefetchLidMappingsForKnownUsers no-ops on empty phones, empty mappings, and throw', async () => {
  const prisma = getPrisma() as unknown as Record<string, any>;
  prisma.user = { findMany: async () => [] };
  const getLIDs = vi.fn(async () => []);
  const sock = {
    signalRepository: { lidMapping: { getLIDsForPNs: getLIDs } },
  } as never;
  await prefetchLidMappingsForKnownUsers(sock);

  prisma.user = {
    findMany: async ({ where }: { where?: { isActive?: boolean; role?: string } }) => {
      if (where?.isActive) return [{ phone: '628111' }];
      return [];
    },
  };
  await prefetchLidMappingsForKnownUsers(sock);
  assert.ok(getLIDs.mock.calls.length >= 1);

  getLIDs.mockResolvedValueOnce([{ lid: '', pn: PN }, { lid: LID, pn: '' }]);
  await prefetchLidMappingsForKnownUsers(sock);

  getLIDs.mockRejectedValueOnce(new Error('prefetch-down'));
  await prefetchLidMappingsForKnownUsers(sock);
});

test('ingestContacts ignores contacts without a LID', () => {
  ingestContacts([{ id: PN }]);
  assert.equal(waState.lidToJidMap.size, 0);
});