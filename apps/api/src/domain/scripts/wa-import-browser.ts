/**
 * Import a WhatsApp Web session captured by scripts/wa-browser-capture.cjs into the
 * DB auth state, for accounts whose QR/pairing-code link stalls on the passkey step.
 *
 * Refuses while a bot process owns the session. Backs up the current rows, writes the
 * new ones, opens a short verification socket, and restores the backup if WhatsApp
 * does not accept the session.
 *
 * Usage: bun run wa:import-browser -- <capture.json | -> [--dry-run] [--force] [--no-verify]
 *        bun run wa:import-browser -- --check   (preflight: is the session free?)
 *   `-` reads stdin; scripts/wa-relink.sh pipes the capture in over SSH.
 */
import 'dotenv/config';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import makeWASocket, {
  BufferJSON,
  Curve,
  DisconnectReason,
  fetchLatestWaWebVersion,
  initAuthCreds,
  jidDecode,
  jidEncode,
} from '@whiskeysockets/baileys';
import type { AuthenticationCreds, KeyPair } from '@whiskeysockets/baileys';
import pino from 'pino';
import { useDBAuthState } from '../adapters/messaging/db-auth-state';
import { disconnectPrisma, getPrisma } from '../infra/prisma';
import { getRedisConnection } from '../infra/redis';
import { getSessionOwner } from '../infra/wa-owner';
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

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
/** X25519 public key from a raw 32-byte private key (stdlib; Baileys' Curve has no such helper). */
export function x25519Public(priv: Buffer): Buffer {
  // PKCS#8 DER: a JWK with an empty x is rejected by Node 24 (ERR_CRYPTO_INVALID_JWK).
  const key = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, priv]), format: 'der', type: 'pkcs8' });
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
    if (priv.length !== 32) continue;
    // No catch: a crypto failure here must surface, not pose as a key mismatch.
    const derived = x25519Public(priv);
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

type VerifyResult = { ok: true } | { ok: false; reason: string };

/** Open the imported session once and close it without logging out. */
async function verifyConnection(sessionId: string, timeoutMs = 60_000): Promise<VerifyResult> {
  const { version } = await fetchLatestWaWebVersion().catch(() => ({ version: undefined }));
  const deadline = Date.now() + timeoutMs;
  // 515 restartRequired is the normal first-connect handshake; allow a few rounds.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { state, saveCreds } = await useDBAuthState(sessionId);
    const sock = makeWASocket({
      ...(version ? { version: version as [number, number, number] } : {}),
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Reminder Kegiatan BPS', 'Chrome', '1.0.0'],
    });
    sock.ev.on('creds.update', () => void saveCreds());
    const outcome = await new Promise<VerifyResult | 'restart'>((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, reason: 'timed out waiting for the connection' }), Math.max(1, deadline - Date.now()));
      sock.ev.on('connection.update', ({ connection, lastDisconnect, qr }) => {
        if (qr) { clearTimeout(timer); resolve({ ok: false, reason: 'WhatsApp asked for a new QR (session not accepted)' }); }
        if (connection === 'open') { clearTimeout(timer); resolve({ ok: true }); }
        if (connection === 'close') {
          clearTimeout(timer);
          const code = (lastDisconnect?.error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;
          resolve(code === DisconnectReason.restartRequired ? 'restart' : { ok: false, reason: `connection closed (status ${code ?? 'unknown'})` });
        }
      });
    });
    if (outcome !== 'restart' && outcome.ok) await new Promise((r) => setTimeout(r, 3_000)); // let creds.update land
    sock.ev.removeAllListeners('connection.update');
    sock.end(undefined);
    if (outcome !== 'restart') return outcome;
  }
  return { ok: false, reason: 'restart required too many times' };
}

function parseArgs(argv: string[]) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  const file = argv.find((a) => !a.startsWith('--'));
  const check = flags.has('--check');
  if (!file && !check) throw new Error('usage: wa:import-browser -- <capture.json | -> [--dry-run] [--force] [--no-verify] | --check');
  return { file, check, dryRun: flags.has('--dry-run'), force: flags.has('--force'), verify: !flags.has('--no-verify') };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const sessionId = getSessionId();
  const prisma = getPrisma();

  // Fail fast, before the operator spends a login on a capture we would refuse.
  if (!args.dryRun) {
    const owner = await getSessionOwner(sessionId);
    if (owner && !args.force) {
      throw new Error(`session "${sessionId}" is held by a running bot (${owner}); stop roles all/worker first, or pass --force`);
    }
  }
  if (args.check) {
    console.log(`Session "${sessionId}" is free; ready to import.`);
    return;
  }

  const raw = args.file === '-' ? fs.readFileSync(0, 'utf8') : fs.readFileSync(args.file!, 'utf8');
  const { creds, keys } = makeBrowserAuthImport(JSON.parse(raw) as BrowserAuthExtract);
  const rows = [['creds', creds] as const, ...Object.entries(keys)].map(([key, value]) => ({
    sessionId,
    key,
    data: JSON.stringify(value, BufferJSON.replacer),
  }));
  console.log(`Capture is valid: ${rows.length} auth rows for session "${sessionId}".`);
  if (args.dryRun) return;

  const backupId = `${sessionId}.bak-${Date.now()}`;
  const backedUp = await prisma.$transaction(async (tx) => {
    const moved = await tx.whatsappAuthState.updateMany({ where: { sessionId }, data: { sessionId: backupId } });
    await tx.whatsappAuthState.createMany({ data: rows });
    return moved.count;
  });
  console.log(`Imported. Previous session (${backedUp} rows) kept as "${backupId}".`);

  if (args.verify) {
    const result = await verifyConnection(sessionId);
    if (!result.ok) {
      await prisma.$transaction([
        prisma.whatsappAuthState.deleteMany({ where: { sessionId } }),
        prisma.whatsappAuthState.updateMany({ where: { sessionId: backupId }, data: { sessionId } }),
      ]);
      throw new Error(`WhatsApp did not accept the session: ${result.reason}. Previous session restored.`);
    }
    console.log('Verified: WhatsApp accepted the session (connection open).');
  }
  // Keep only the newest backup.
  await prisma.whatsappAuthState.deleteMany({
    where: { sessionId: { startsWith: `${sessionId}.bak-`, not: backupId } },
  });
  console.log('Start the bot (role all or worker) now.');
}

if (require.main === module) {
  main()
    .catch((err: unknown) => {
      console.error(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await disconnectPrisma().catch(() => {});
      try { getRedisConnection().disconnect(); } catch { /* never connected */ }
    });
}
