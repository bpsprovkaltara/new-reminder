import { describe, expect, test } from 'vitest';
import {
  decryptWebhookSecret,
  encryptWebhookSecret,
  generateWebhookSecret,
} from '../../apps/api/src/domain/services/webhook-secret-crypto';

describe('webhook-secret-crypto', () => {
  test('generates whsec_-prefixed random secrets', () => {
    const a = generateWebhookSecret();
    const b = generateWebhookSecret();
    expect(a.startsWith('whsec_')).toBe(true);
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(a).not.toBe(b);
  });

  test('encrypts and decrypts round-trip with unique IVs per call', () => {
    const plain = generateWebhookSecret();
    const enc1 = encryptWebhookSecret(plain);
    const enc2 = encryptWebhookSecret(plain);

    expect(enc1).not.toContain(plain);
    expect(enc1).not.toBe(enc2);
    expect(enc1.startsWith('v1:')).toBe(true);
    expect(decryptWebhookSecret(enc1)).toBe(plain);
    expect(decryptWebhookSecret(enc2)).toBe(plain);
  });

  test('rejects tampered ciphertext', () => {
    const enc = encryptWebhookSecret('whsec_secret_value_12345');
    const parts = enc.split(':');
    const flipped = parts[3][0] === 'A' ? `B${parts[3].slice(1)}` : `A${parts[3].slice(1)}`;
    parts[3] = flipped;
    expect(() => decryptWebhookSecret(parts.join(':'))).toThrow();
  });

  test('rejects malformed format', () => {
    expect(() => decryptWebhookSecret('not-encrypted')).toThrow();
  });
});
