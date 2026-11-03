import { test, afterAll, vi } from 'vitest';
import assert from 'node:assert/strict';

// Characterization tests for blast recipient selection extracted from
// message.controller.ts cmdBroadcast (audit C1). Behavior must be identical:
// sender/bot excluded, hard cap applied, 463-blocked and cold contacts skipped.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

import { selectBlastRecipients } from '../../src/services/blast.service';
import { closeRedis } from '../../src/infra/redis';

afterAll(async () => {
  // The 463-block case touches the real reachout-suppression Redis keys.
  await closeRedis();
});

const base = {
  senderPhone: '628111111111',
  botPhone: '628000000000',
  maxRecipients: 100,
  skipColdContacts: false,
  getPhonesWithInteraction: async (phones: string[]) => new Set(phones),
};

test('sender dan nomor bot dikecualikan dari kandidat', async () => {
  const sel = await selectBlastRecipients({
    ...base,
    allPhones: ['628111111111', '628000000000', '628222222222'],
  });
  assert.deepEqual(sel.validPhones, ['628222222222']);
  assert.equal(sel.candidatesCount, 1);
});

test('hard cap memotong kandidat dan menandai truncated', async () => {
  const sel = await selectBlastRecipients({
    ...base,
    maxRecipients: 2,
    allPhones: ['6281', '6282', '6283', '6284'],
  });
  assert.deepEqual(sel.validPhones, ['6281', '6282']);
  assert.equal(sel.candidatesCount, 4);
  assert.equal(sel.truncated, true);
});

test('nomor terblokir 463 dilewati dengan hitungan skippedBlocked', async () => {
  const { blockReachOut, clearReachOut } = await import('../../src/infra/reachout-suppression');
  await blockReachOut('6281', 60_000);
  try {
    const sel = await selectBlastRecipients({
      ...base,
      allPhones: ['6281', '6282'],
    });
    assert.deepEqual(sel.validPhones, ['6282']);
    assert.equal(sel.skippedBlocked, 1);
  } finally {
    await clearReachOut('6281');
  }
});

test('kontak dingin dilewati bila skipColdContacts aktif', async () => {
  const sel = await selectBlastRecipients({
    ...base,
    skipColdContacts: true,
    // Hanya 6282 yang pernah berinteraksi (warm).
    getPhonesWithInteraction: async () => new Set(['6282']),
    allPhones: ['6281', '6282', '6283'],
  });
  assert.deepEqual(sel.validPhones, ['6282']);
  assert.equal(sel.skippedCold, 2);
});

test('semua penerima tersaring → validPhones kosong tanpa error', async () => {
  const sel = await selectBlastRecipients({
    ...base,
    skipColdContacts: true,
    getPhonesWithInteraction: async () => new Set<string>(),
    allPhones: ['6281'],
  });
  assert.deepEqual(sel.validPhones, []);
});
