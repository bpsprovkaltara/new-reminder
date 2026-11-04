import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

// Characterization tests for the inbound phone resolution extracted from
// message.controller.ts (audit C1). Behavior must remain identical.
// vi.hoisted: env.ts reads process.env at import time, and imports are hoisted.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
  process.env.REDIS_URL ??= 'redis://localhost:6379';
  process.env.WEB_JWT_ACCESS_SECRET ??= 'x'.repeat(32);
});

import { isLikelyPhone, normalizePhone, resolvePhone } from '../../src/services/phone-resolution.service';

function msgFrom(from: string, contactNumber = '', contactUser = '') {
  return {
    from,
    getContact: async () => ({ number: contactNumber, id: { user: contactUser } }),
  };
}

test('isLikelyPhone menolak JID/LID dan nomor pendek', () => {
  assert.equal(isLikelyPhone('628123456789'), true);
  assert.equal(isLikelyPhone('0812345678'), true);
  assert.equal(isLikelyPhone('6281234567@lid'), false);
  assert.equal(isLikelyPhone(''), false);
  assert.equal(isLikelyPhone('1234567'), false);
});

test('normalizePhone mengonversi awalan 0 ke 62', () => {
  assert.equal(normalizePhone('0812345678'), '62812345678');
  assert.equal(normalizePhone('62812345678'), '62812345678');
});

test('JID s.whatsapp.net dengan nomor valid langsung diresolusi', async () => {
  const phone = await resolvePhone(msgFrom('628123456789@s.whatsapp.net') as never);
  assert.equal(phone, '628123456789');
});

test('nomor dengan device suffix (0:1) dibersihkan', async () => {
  const phone = await resolvePhone(msgFrom('628123456789:12@s.whatsapp.net') as never);
  assert.equal(phone, '628123456789');
});

test('LID tanpa kandidat valid mengembalikan raw identifier', async () => {
  const phone = await resolvePhone(msgFrom('987654321@lid') as never);
  assert.equal(phone, '987654321');
});

test('fallback ke contact.number bila from tidak valid', async () => {
  const phone = await resolvePhone(
    msgFrom('987654321@lid', '08123456789', '') as never,
  );
  assert.equal(phone, '628123456789');
});
