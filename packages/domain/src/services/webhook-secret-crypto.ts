import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { env } from '../config/env';

const VERSION_PREFIX = 'v1';
const IV_BYTES = 12;
const KEY_CONTEXT = 'new-reminder:api-key-webhook-secret:v1';

/** The stored secret cannot be decrypted, usually because the encryption key changed; rotating the secret fixes it. */
export class WebhookSecretUnreadableError extends Error {
  override readonly name = 'WebhookSecretUnreadableError';
}

function deriveEncryptionKey(): Buffer {
  const material =
    env.WEBHOOK_SECRET_ENCRYPTION_KEY.trim() ||
    env.WEB_JWT_ACCESS_SECRET.trim() ||
    env.NOTIFY_WEBHOOK_SECRET.trim();
  if (!material) {
    throw new Error(
      'Cannot encrypt/decrypt webhook secret: WEBHOOK_SECRET_ENCRYPTION_KEY or WEB_JWT_ACCESS_SECRET must be set',
    );
  }
  return createHmac('sha256', KEY_CONTEXT).update(material, 'utf8').digest();
}

export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}

export function encryptWebhookSecret(plaintext: string): string {
  const key = deriveEncryptionKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    VERSION_PREFIX,
    iv.toString('base64url'),
    tag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join(':');
}

export function decryptWebhookSecret(encoded: string): string {
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
    throw new Error('Malformed encrypted webhook secret');
  }
  const key = deriveEncryptionKey();
  const iv = Buffer.from(parts[1], 'base64url');
  const tag = Buffer.from(parts[2], 'base64url');
  const ciphertext = Buffer.from(parts[3], 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return plain.toString('utf8');
}
