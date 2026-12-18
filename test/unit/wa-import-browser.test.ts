import assert from 'node:assert/strict';
import { test } from 'vitest';
import { BufferJSON, Curve } from '@whiskeysockets/baileys';
import {
  makeBrowserAuthImport,
  x25519Public,
  type BrowserAuthExtract,
} from '../../src/scripts/wa-import-browser';

const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const kp = () => Curve.generateKeyPair();
const raw = (keyId: number, k = kp()) => ({ keyId, keyPair: { privKey: { __b64: b64(k.private) }, pubKey: { __b64: b64(k.public) } } });

function fixture(over: Partial<BrowserAuthExtract['noise']> = {}) {
  const noise = kp();
  const decoy = kp();
  const identity = kp();
  const extract: BrowserAuthExtract = {
    localStorage: { lastWidMd: '628111222333:7@c.us', waLid: '99887766@lid' },
    noise: {
      // The browser decrypts each field with every IV; only one pair matches.
      privateKeyCandidates: [{ ivIndex: 0, value: b64(decoy.private) }, { ivIndex: 1, value: b64(noise.private) }],
      publicKeyCandidates: [{ ivIndex: 2, value: b64(kp().public) }, { ivIndex: 3, value: b64(noise.public) }],
      recoveryTokenCandidates: [{ ivIndex: 1, value: 'used-iv' }, { ivIndex: 0, value: 'adv-secret' }],
      ...over,
    },
    signal: {
      registrationId: 4242,
      nextPreKeyId: 31,
      firstUnuploadedPreKeyId: 31,
      lastSignedPreKeyId: 5,
      signedIdentityKey: { private: b64(identity.private), public: b64(identity.public) },
      advSignedIdentity: {
        details: { __b64: b64(Buffer.from('details')) },
        accountSignatureKey: { __b64: b64(Buffer.from('ask')) },
        accountSignature: { __b64: b64(Buffer.from('as')) },
        deviceSignature: { __b64: b64(Buffer.from('ds')) },
      },
      preKeys: [raw(1), raw(2)],
      signedPreKeys: [raw(4), raw(5)],
    },
  };
  return { extract, noise, identity };
}

test('x25519Public matches the public half of generated key pairs', () => {
  for (let i = 0; i < 10; i++) {
    const k = kp();
    assert.ok(x25519Public(Buffer.from(k.private)).equals(Buffer.from(k.public)));
  }
});

test('import selects the matching Noise pair and maps Signal material', () => {
  const { extract, noise, identity } = fixture();
  const { creds, keys } = makeBrowserAuthImport(extract);

  assert.ok(Buffer.from(creds.noiseKey.private).equals(Buffer.from(noise.private)));
  assert.ok(Buffer.from(creds.noiseKey.public).equals(Buffer.from(noise.public)));
  assert.equal(creds.advSecretKey, 'adv-secret', 'recovery token must skip IVs used by the Noise pair');
  assert.equal(creds.registrationId, 4242);
  assert.equal(creds.signedPreKey.keyId, 5);
  const spkPub = Buffer.concat([Buffer.from([5]), Buffer.from(creds.signedPreKey.keyPair.public)]);
  assert.ok(Curve.verify(identity.public, spkPub, creds.signedPreKey.signature));
  assert.equal(creds.me?.id, '628111222333:7@s.whatsapp.net');
  assert.equal(creds.me?.lid, '99887766@lid');
  assert.equal(creds.registered, false);
  assert.ok(keys['pre-key-1'] && keys['pre-key-2']);
  assert.equal(keys['lid-mapping-628111222333'], '99887766');
  assert.equal(keys['lid-mapping-99887766_reverse'], '628111222333');
  // Rows are stored with BufferJSON like the DB auth state; the round trip must keep buffers.
  const back = JSON.parse(JSON.stringify(creds, BufferJSON.replacer), BufferJSON.reviver);
  assert.ok(Buffer.from(back.noiseKey.private).equals(Buffer.from(noise.private)));
});

test('import fails without a matching Noise pair or recovery token', () => {
  const other = kp();
  assert.throws(
    () => makeBrowserAuthImport(fixture({ publicKeyCandidates: [{ ivIndex: 0, value: b64(other.public) }] }).extract),
    /Noise/,
  );
  assert.throws(() => makeBrowserAuthImport(fixture({ recoveryTokenCandidates: [] }).extract), /recovery token/);
});
