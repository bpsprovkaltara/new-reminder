/**
 * Import a WhatsApp Web session captured by scripts/wa-browser-capture.cjs into the
 * DB auth state, for accounts whose QR/pairing-code link stalls on the passkey step.
 * Replaces every auth row of the session. Stop the bot (roles all/worker) first.
 *
 * Usage: bun apps/api/src/domain/scripts/wa-import-browser.ts <capture.json>
 */
import 'dotenv/config';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import { BufferJSON, Curve, initAuthCreds, jidDecode, jidEncode } from '@whiskeysockets/baileys';
import type { AuthenticationCreds, KeyPair } from '@whiskeysockets/baileys';
import { disconnectPrisma, getPrisma } from '../infra/prisma';
import { getSessionId } from '../modules/whatsapp/util';

type B64 = { __b64: string };
type Candidate = { ivIndex: number; value: string };
type RawKeyPair = { keyId: number; keyPair: { privKey: B64; pubKey: B64 } };
export type BrowserAuthExtract = {
  localStorage: { lastWidMd: string; waLid: string };
  noise: { privateKeyCandidates: Candidate[]; publicKeyCandidates: Candidate[]; recoveryTokenCandidates: Candidate[] };
  signal: {
    registrationId: number;
    nextPreKeyId: number;
    firstUnuploadedPreKeyId: number;
    lastSignedPreKeyId?: number;
    signedIdentityKey: { private: string; public: string };
    advSignedIdentity: { details: B64; accountSignatureKey: B64; accountSignature: B64; deviceSignature: B64 };
    preKeys: RawKeyPair[];
    signedPreKeys: RawKeyPair[];
  };
};

const b64 = (v: string) => Buffer.from(v, 'base64');
const buf = (v: B64) => b64(v.__b64);
const toKeyPair = (kp: RawKeyPair['keyPair']): KeyPair => ({ private: buf(kp.privKey), public: buf(kp.pubKey) });
// Signal public keys carry a 0x05 type byte; WhatsApp stores the raw 32 bytes.
const signalPub = (key: Uint8Array) => Buffer.from(key.length === 33 ? key : Buffer.concat([Buffer.from([5]), key]));

/** X25519 public key from a raw 32-byte private key (stdlib; Baileys' Curve has no such helper). */
export function x25519Public(priv: Buffer): Buffer {
  const key = createPrivateKey({ key: { kty: 'OKP', crv: 'X25519', d: priv.toString('base64url'), x: '' }, format: 'jwk' });
  return Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x as string, 'base64url');
}

function browserJidToBaileys(jid: string): string {
  const d = jidDecode(jid);
  if (!d) throw new Error('Could not decode the captured phone JID');
  return jidEncode(d.user, d.server === 'c.us' ? 's.whatsapp.net' : d.server, d.device);
}

/** Port of makeBrowserAuthImport from WhiskeySockets/Baileys PR #2676 (commit bfaaafb). */
export function makeBrowserAuthImport(extract: BrowserAuthExtract) {
  const { noise, signal } = extract;
  let noiseKey: KeyPair | undefined;
  const used = new Set<number>();
  outer: for (const pc of noise.privateKeyCandidates) {
    const priv = b64(pc.value);
    let derived: Buffer;
    try { derived = x25519Public(priv); } catch { continue; }
    for (const uc of noise.publicKeyCandidates) {
      if (derived.equals(b64(uc.value))) {
        noiseKey = { private: priv, public: b64(uc.value) };
        used.add(pc.ivIndex).add(uc.ivIndex);
        break outer;
      }
    }
  }
  if (!noiseKey) throw new Error('Could not match the Noise private/public key candidates');
  const recovery = noise.recoveryTokenCandidates.find((c) => !used.has(c.ivIndex)) ?? noise.recoveryTokenCandidates[0];
  if (!recovery) throw new Error('Capture has no recovery token');

  const spk = signal.lastSignedPreKeyId === undefined
    ? signal.signedPreKeys[0]
    : signal.signedPreKeys.find((k) => k.keyId === signal.lastSignedPreKeyId);
  if (!spk) throw new Error('Capture has no signed pre-key');

  const signedIdentityKey = { private: b64(signal.signedIdentityKey.private), public: b64(signal.signedIdentityKey.public) };
  const spkPair = toKeyPair(spk.keyPair);
  const phoneJid = browserJidToBaileys(extract.localStorage.lastWidMd);
  const lid = extract.localStorage.waLid;

  const creds: AuthenticationCreds = {
    ...initAuthCreds(),
    noiseKey,
    signedIdentityKey,
    signedPreKey: { keyPair: spkPair, signature: Curve.sign(signedIdentityKey.private, signalPub(spkPair.public)), keyId: spk.keyId },
    registrationId: signal.registrationId,
    advSecretKey: recovery.value,
    processedHistoryMessages: [],
    nextPreKeyId: signal.nextPreKeyId,
    firstUnuploadedPreKeyId: signal.firstUnuploadedPreKeyId,
    accountSyncCounter: 0,
    accountSettings: { unarchiveChats: false },
    registered: false,
    account: {
      details: buf(signal.advSignedIdentity.details),
      accountSignatureKey: buf(signal.advSignedIdentity.accountSignatureKey),
      accountSignature: buf(signal.advSignedIdentity.accountSignature),
      deviceSignature: buf(signal.advSignedIdentity.deviceSignature),
    },
    me: { id: phoneJid, lid },
    signalIdentities: [{ identifier: { name: lid, deviceId: 0 }, identifierKey: signalPub(signedIdentityKey.public) }],
    platform: 'web',
  };

  const keys: Record<string, unknown> = {};
  for (const pk of signal.preKeys) keys[`pre-key-${pk.keyId}`] = toKeyPair(pk.keyPair);
  const pnUser = jidDecode(phoneJid)!.user;
  const lidUser = jidDecode(lid)?.user;
  if (lidUser) {
    keys[`lid-mapping-${pnUser}`] = lidUser;
    keys[`lid-mapping-${lidUser}_reverse`] = pnUser;
  }
  return { creds, keys };
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error('usage: wa-import-browser.ts <capture.json>');
  const { creds, keys } = makeBrowserAuthImport(JSON.parse(fs.readFileSync(file, 'utf8')) as BrowserAuthExtract);
  const sessionId = getSessionId();
  const rows = [['creds', creds] as const, ...Object.entries(keys)].map(([key, value]) => ({
    sessionId,
    key,
    data: JSON.stringify(value, BufferJSON.replacer),
  }));
  await getPrisma().$transaction([
    getPrisma().whatsappAuthState.deleteMany({ where: { sessionId } }),
    getPrisma().whatsappAuthState.createMany({ data: rows }),
  ]);
  console.log(`Imported session "${sessionId}": ${rows.length} auth rows (${Object.keys(keys).length} keys).`);
}

if (require.main === module) {
  main()
    .catch((err: unknown) => {
      console.error(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    })
    .finally(() => disconnectPrisma());
}
