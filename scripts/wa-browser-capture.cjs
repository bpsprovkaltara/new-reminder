// Runs under Node >= 22 on the machine whose Chrome can complete the WhatsApp passkey
// (Windows node.exe or macOS; global WebSocket, no dependencies).
// Opens Chrome with a throwaway profile on web.whatsapp.com, waits for the
// operator to log in by hand (QR + passkey), reads the linked-device keys inside the
// page over CDP, and re-reads them with Chrome still open until they pass the import's
// checks. Then it closes Chrome (without logging out) and deletes the profile.
// Status goes to stderr; key material never reaches the terminal.
//
// Usage: node wa-browser-capture.cjs <outFile | --stdout> [chromePath]
//   --stdout pipes the capture straight into `ssh host 'bun run wa:import-browser -- -'`.
'use strict';
const { spawn } = require('node:child_process');
const { createPrivateKey, createPublicKey } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const outFile = process.argv[2];
if (!outFile) {
  console.error('usage: node wa-browser-capture.cjs <outFile | --stdout> [chromePath]');
  process.exit(2);
}
const log = (msg) => console.error(msg);
const chromePath =
  process.argv[3] ||
  [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].find((p) => fs.existsSync(p));
if (!chromePath) {
  console.error('Chrome/Edge not found; pass its path as the second argument');
  process.exit(2);
}

const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;
// Signal stores fill in after the chat list appears; poll until the capture validates.
const SETTLE_MS = 5_000;
const CAPTURE_TIMEOUT_MS = 3 * 60 * 1000;
const port = 9300 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'nr-wa-profile-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Copied from WhiskeySockets/Baileys PR #2676 (extractWhatsAppWebAuthFromBrowser,
// commit bfaaafb), types stripped. Read-only: IndexedDB opened readonly, no network.
const EXTRACT = `(${async function extract() {
  const b64ToBytes = (v) => Uint8Array.from(atob(v), (c) => c.charCodeAt(0));
  const bytesToB64 = (v) => {
    const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const request = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
  const openDb = (name) => new Promise((res, rej) => {
    const req = indexedDB.open(name);
    req.onupgradeneeded = () => { req.transaction?.abort(); };
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error || new Error(`IndexedDB database not found: ${name}`));
  });
  const get = async (dbName, store, key) => { const db = await openDb(dbName); try { return await request(db.transaction(store, 'readonly').objectStore(store).get(key)); } finally { db.close(); } };
  const getAll = async (dbName, store) => { const db = await openDb(dbName); try { return await request(db.transaction(store, 'readonly').objectStore(store).getAll()); } finally { db.close(); } };
  const lsJson = (k) => { const v = localStorage.getItem(k); if (v === null) throw new Error(`localStorage is missing ${k}`); return JSON.parse(v); };
  const reqStr = (v, l) => { if (typeof v !== 'string' || !v.length) throw new Error(`missing ${l}`); return v; };
  const reqArr = (v, l) => { if (!Array.isArray(v) || !v.length) throw new Error(`missing ${l}`); return v; };
  const reqRec = (v, l) => { if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`missing ${l}`); return v; };
  const reqInt = (v, l) => { const n = Number(v); if (!Number.isSafeInteger(n)) throw new Error(`invalid ${l}`); return n; };
  const reqEnc = (v, l) => { const r = reqRec(v, l); if (!(r.value instanceof ArrayBuffer) && !ArrayBuffer.isView(r.value)) throw new Error(`${l} ciphertext`); if (!(r.encKey instanceof CryptoKey)) throw new Error(`${l} key`); return r; };
  const reqBuf = (v, l) => { const r = reqRec(v, l); if (typeof r.__b64 !== 'string' || !r.__b64.length) throw new Error(`missing ${l}`); return r; };

  const lastWidMd = reqStr(lsJson('last-wid-md'), 'last-wid-md');
  const waLid = reqStr(lsJson('WALid'), 'WALid');
  const salt = b64ToBytes(reqStr(lsJson('WAWebEncKeySalt'), 'WAWebEncKeySalt'));
  const noiseIvs = reqArr(lsJson('WANoiseInfoIv'), 'WANoiseInfoIv').map((iv, i) => reqStr(iv, `WANoiseInfoIv[${i}]`));
  const encNoise = reqRec(lsJson('WANoiseInfo'), 'WANoiseInfo');
  for (const f of ['privKey', 'pubKey', 'recoveryToken']) reqStr(encNoise[f], `WANoiseInfo.${f}`);
  const encKeyRec = await get('wawc_db_enc', 'keys', 1);
  if (!(encKeyRec?.key instanceof CryptoKey)) throw new Error('missing encrypted storage key');
  const noiseAesKey = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new Uint8Array([0]) }, encKeyRec.key, { name: 'AES-CBC', length: 128 }, false, ['decrypt']);
  const candidates = async (field) => {
    const enc = encNoise[field];
    if (!enc) return [];
    const out = [];
    await Promise.all(noiseIvs.map(async (iv, ivIndex) => {
      try { out.push({ ivIndex, value: bytesToB64(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: b64ToBytes(iv) }, noiseAesKey, b64ToBytes(enc))) }); } catch {}
    }));
    return out.sort((a, b) => a.ivIndex - b.ivIndex);
  };
  const reqCand = async (f) => { const c = await candidates(f); if (!c.length) throw new Error(`no decryptable WANoiseInfo.${f}`); return c; };
  const privateKeyCandidates = await reqCand('privKey');
  const publicKeyCandidates = await reqCand('pubKey');
  const recoveryTokenCandidates = await reqCand('recoveryToken');

  const metaRows = reqArr(await getAll('signal-storage', 'signal-meta-store'), 'signal meta records');
  const meta = Object.fromEntries(metaRows.map((r) => [r.key, r.value]));
  const decStatic = async (r) => bytesToB64(await crypto.subtle.decrypt({ name: 'AES-CTR', counter: new Uint8Array(16), length: 64 }, r.encKey, r.value));
  const mapBuffer = (v) => {
    if (v === null || v === undefined) return v;
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return { __b64: bytesToB64(v) };
    if (Array.isArray(v)) return v.map(mapBuffer);
    if (typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, c]) => !(c instanceof CryptoKey)).map(([k, c]) => [k, mapBuffer(c)]));
    return v;
  };
  const adv = reqRec(mapBuffer(meta.adv_signed_identity), 'adv signed identity');
  return {
    localStorage: { lastWidMd, waLid },
    noise: { privateKeyCandidates, publicKeyCandidates, recoveryTokenCandidates },
    signal: {
      registrationId: reqInt(meta.signal_reg_id, 'registration id'),
      nextPreKeyId: reqInt(meta.signal_next_pk_id, 'next pre-key id'),
      firstUnuploadedPreKeyId: reqInt(meta.signal_first_unupload_pk_id, 'first unuploaded pre-key id'),
      lastSignedPreKeyId: meta.signal_last_spk_id === undefined ? undefined : reqInt(meta.signal_last_spk_id, 'last signed pre-key id'),
      signedIdentityKey: {
        private: await decStatic(reqEnc(meta.signal_static_privkey, 'static private key')),
        public: await decStatic(reqEnc(meta.signal_static_pubkey, 'static public key')),
      },
      advSignedIdentity: {
        details: reqBuf(adv.details, 'adv details'),
        accountSignatureKey: reqBuf(adv.accountSignatureKey, 'adv account signature key'),
        accountSignature: reqBuf(adv.accountSignature, 'adv account signature'),
        deviceSignature: reqBuf(adv.deviceSignature, 'adv device signature'),
      },
      preKeys: reqArr((await getAll('signal-storage', 'prekey-store')).map(mapBuffer), 'pre-key records'),
      signedPreKeys: reqArr((await getAll('signal-storage', 'signed-prekey-store')).map(mapBuffer), 'signed pre-key records'),
    },
  };
}.toString()})()`;

// WhatsApp Web no longer decrypts WANoiseInfo with an IV from WANoiseInfoIv (the first 16 bytes
// came out wrong under every stored IV). Instead of guessing the IV, record what the page itself
// decrypts: this runs before WhatsApp's code on a reload and keeps small AES-CBC results in memory
// (never sent anywhere). A decrypt inside a Web Worker would not be seen.
const DECRYPT_HOOK = `(${function hook() {
  const orig = SubtleCrypto.prototype.decrypt;
  const b64 = (v) => {
    const u = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    let s = '';
    for (const x of u) s += String.fromCharCode(x);
    return btoa(s);
  };
  const seen = [];
  Object.defineProperty(window, '__nrDecrypts', { value: seen });
  SubtleCrypto.prototype.decrypt = async function decrypt(alg, key, data) {
    const out = await orig.call(this, alg, key, data);
    try {
      if (alg && alg.name === 'AES-CBC' && data.byteLength <= 64 && seen.length < 500) seen.push({ ct: b64(data), pt: b64(out) });
    } catch {}
    return out;
  };
}.toString()})()`;

// Plaintexts the page produced for the stored Noise ciphertexts; `seen` is ciphertext lengths only.
const HOOKED_NOISE = `(() => {
  const enc = JSON.parse(localStorage.getItem('WANoiseInfo') || '{}');
  const d = window.__nrDecrypts || [];
  // The page trial-decrypts each field under every stored IV; keep all distinct results.
  const pick = (f) => [...new Set(d.filter((x) => x.ct === enc[f]).map((x) => x.pt))];
  return { privKey: pick('privKey'), pubKey: pick('pubKey'), recoveryToken: pick('recoveryToken'), seen: d.map((x) => atob(x.ct).length) };
})()`;

const LOGGED_IN = `(() => !!(localStorage.getItem('last-wid-md') && localStorage.getItem('WANoiseInfo') && localStorage.getItem('WALid')))()`;

function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket error')); });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
  return { ready, send, close: () => ws.close() };
}

async function evaluate(page, expression) {
  const r = await page.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split('\n')[0] || 'page evaluation failed');
  return r.result.value;
}

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
/** X25519 public key from a raw private key (stdlib only). */
function x25519Public(priv) {
  // PKCS#8 DER: a JWK with an empty x is rejected by Node 24 (ERR_CRYPTO_INVALID_JWK).
  const key = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, priv]), format: 'der', type: 'pkcs8' });
  return Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url');
}

/** Same checks the import relies on; returns a reason string when the capture is unusable. */
function invalidReason(x) {
  if (!x?.signal?.preKeys?.length) return 'no pre-keys yet';
  if (!x.signal.signedPreKeys?.length) return 'no signed pre-key yet';
  if (!x.noise?.recoveryTokenCandidates?.length) return 'no recovery token yet';
  const pubs = (x.noise.publicKeyCandidates || []).map((c) => Buffer.from(c.value, 'base64'));
  for (const c of x.noise.privateKeyCandidates || []) {
    let derived;
    try { derived = x25519Public(Buffer.from(c.value, 'base64')); } catch { continue; }
    if (pubs.some((p) => p.equals(derived))) return null;
  }
  // Shape only (counts and byte lengths, never key bytes), to diagnose WhatsApp Web format changes.
  const lens = (cs) => (cs || []).map((c) => `${c.ivIndex}:${Buffer.from(c.value, 'base64').length}`).join(',');
  return `Noise key pair does not match yet [priv ${lens(x.noise.privateKeyCandidates)}; pub ${lens(x.noise.publicKeyCandidates)}; token ${lens(x.noise.recoveryTokenCandidates)}]`;
}

async function closeBrowser(page) {
  // Close WITHOUT logging out, so the linked device stays valid for Baileys.
  try {
    const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    const browser = cdp(version.webSocketDebuggerUrl);
    await browser.ready;
    await browser.send('Browser.close').catch(() => {});
  } catch {}
  page?.close();
}

async function main() {
  spawn(chromePath, [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    '--remote-debugging-address=127.0.0.1',
    '--no-first-run',
    '--no-default-browser-check',
    'https://web.whatsapp.com/',
  ], { stdio: 'ignore', detached: false });

  let targets = [];
  for (let i = 0; i < 60 && !targets.some((t) => t.type === 'page' && t.url.includes('web.whatsapp.com')); i++) {
    await sleep(1000);
    try { targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch {}
  }
  const target = targets.find((t) => t.type === 'page' && t.url.includes('web.whatsapp.com'));
  if (!target) throw new Error('WhatsApp Web tab did not appear');
  const page = cdp(target.webSocketDebuggerUrl);
  await page.ready;
  log('Chrome opened. Log in to WhatsApp Web in that window (QR + passkey). Do NOT log out.');

  try {
    const loginDeadline = Date.now() + LOGIN_TIMEOUT_MS;
    while (!(await evaluate(page, LOGGED_IN).catch(() => false))) {
      if (Date.now() > loginDeadline) throw new Error('login not completed within 10 minutes');
      await sleep(3000);
    }
    log('Login detected; reading keys (keep the window open)...');

    // Reload with the hook installed so WhatsApp decrypts its Noise keys where we can see it.
    await page.send('Page.enable');
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: DECRYPT_HOOK });
    await page.send('Page.reload');
    log('Reloaded WhatsApp Web to observe its key decryption (keep the window open)...');

    // Poll until the capture passes the same checks the import makes; the window stays
    // open meanwhile, so a slow key sync never costs a second device link.
    const captureDeadline = Date.now() + CAPTURE_TIMEOUT_MS;
    let extract;
    let reason = 'not read yet';
    while (Date.now() < captureDeadline) {
      await sleep(SETTLE_MS);
      try {
        extract = await evaluate(page, EXTRACT);
        const h = await evaluate(page, HOOKED_NOISE).catch(() => null);
        reason = invalidReason(extract);
        // Stored-IV candidates first (they pair once x25519Public works); the page's own decrypts are a fallback.
        if (reason && h?.privKey.length && h.pubKey.length) {
          extract.noise = {
            privateKeyCandidates: h.privKey.map((value, i) => ({ ivIndex: 100 + i, value })),
            publicKeyCandidates: h.pubKey.map((value, i) => ({ ivIndex: 200 + i, value })),
            // Fall back to the stored-IV token if the page has not decrypted it (yet).
            recoveryTokenCandidates: h.recoveryToken.length ? h.recoveryToken.map((value, i) => ({ ivIndex: 300 + i, value })) : extract.noise.recoveryTokenCandidates,
          };
        }
        reason = invalidReason(extract);
        if (reason && h) reason += ` (hook saw ${h.seen.length} AES-CBC decrypt(s), ciphertext bytes: ${h.seen.join(',') || '-'})`;
        if (!reason && !h?.recoveryToken?.length) log('  warning: recovery token not observed; using the stored-IV value');
      } catch (err) {
        reason = err.message;
      }
      if (!reason) break;
      log(`  waiting: ${reason}`);
    }
    if (reason) throw new Error(`capture still incomplete after 3 minutes (${reason}); remove this linked device on the phone and retry`);

    const json = JSON.stringify(extract);
    if (outFile === '--stdout') {
      await new Promise((res, rej) => process.stdout.write(json, (e) => (e ? rej(e) : res())));
    } else {
      fs.writeFileSync(outFile, json, { mode: 0o600 });
    }
    log(`Captured and verified: ${extract.signal.preKeys.length} pre-keys, ${extract.signal.signedPreKeys.length} signed pre-key(s).`);
  } finally {
    await closeBrowser(page);
  }
}

main()
  .then(() => 0, (err) => { log(`Capture failed: ${err.message}`); return 1; })
  .then(async (code) => {
    await sleep(3000);
    try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); log('Temporary Chrome profile deleted.'); }
    catch { log(`Could not delete profile ${profile}; delete it by hand.`); }
    process.exit(code);
  });
