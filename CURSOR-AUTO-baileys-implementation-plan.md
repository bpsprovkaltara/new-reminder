# Baileys Migration Implementation Plan

> **For Cursor Auto:** implement this plan task-by-task. Do not skip verification steps. Keep each task small, run the listed checks, and commit only if the user explicitly asks. Treat `new-reminder/FSD-baileys-migration.md` as the functional source of truth and `reminder/` as the source project to refactor.

**Goal:** Migrate the existing `reminder` WhatsApp attendance bot from `whatsapp-web.js` + Puppeteer to `@whiskeysockets/baileys` while preserving current business behavior, database schema, commands, scheduler semantics, health/metrics endpoints, and deployment ergonomics.

**Architecture:** Use an adapter-first migration. First replace the WhatsApp integration behind the existing `src/modules/whatsapp.js` interface, then adapt inbound message parsing and interactive payloads, then remove Puppeteer-specific runtime/deployment code. Only after Baileys parity is proven should larger folder restructuring happen.

**Tech Stack:** Node.js 20, CommonJS JavaScript, PostgreSQL via `pg`, `@whiskeysockets/baileys`, `qrcode-terminal`, `pino`, `node-cron`, `prom-client`, `@sentry/node`, native `node:test`.

---

## Cursor Auto Guardrails

- Work in `reminder/`, not in `new-reminder/`, when implementing code.
- Preserve CommonJS for the migration pass. Do not convert the project to TypeScript in the same pass.
- Do not rewrite business modules (`scheduler.js`, `handler.js`, `database.js`) wholesale. Change only the integration boundaries needed for Baileys.
- Keep exported function names stable where possible: `createClient`, `getClient`, `getIsReady`, `getAdminPhone`, `sendMessage`, `sendStatus`, `isRegisteredUser`.
- Treat Baileys interactive messages as best-effort. The reliable default path is text + numeric replies `1` to `4`.
- Never commit `.env`, `.wwebjs_auth/`, `.wwebjs_cache/`, `.baileys_auth/`, `auth_info_baileys/`, `data/`, or generated backups.
- If a verification step requires a live WhatsApp session, document the exact manual result instead of faking success.

## Current Project Facts

- Source project: `reminder/`
- Existing migration spec: `new-reminder/FSD-baileys-migration.md`
- Current WhatsApp dependency: `whatsapp-web.js` in `package.json`
- Current WhatsApp adapter: `src/modules/whatsapp.js`
- Current inbound router: `src/index.js` wires `client.on('message')` to `handler.handleMessage`
- Current message shape expected by handler:
  - `message.from`
  - `message.body`
  - `message.type`
  - `message.selectedButtonId`
  - `message.selectedRowId`
  - `message.getContact()`
  - `message.reply(text)`
- Current interactive helper: `src/utils/messageBody.js` imports `whatsapp-web.js/src/util/Constants`
- Current Puppeteer-specific boot code:
  - `src/index.js` removes `.wwebjs_auth` lock files
  - `src/index.js` monitors event loop blocking for Chromium noise
  - `Dockerfile` installs Chromium and sets Puppeteer env vars
  - `docker-compose.yml` mounts `.wwebjs_auth` and `.wwebjs_cache`

## Migration Strategy

Use a four-stage migration:

1. **Compatibility Stage:** introduce Baileys behind existing adapter exports and normalize inbound messages into the legacy handler shape.
2. **Parity Stage:** port QR, connection lifecycle, reconnect, outbound retry, `isRegisteredUser`, status stories, and interactive fallback.
3. **Cleanup Stage:** remove Puppeteer dependencies, Docker Chromium setup, `.wwebjs_*` references, and `whatsapp-web.js` internal imports.
4. **Hardening Stage:** add unit tests for pure helpers and smoke/manual checks for live WhatsApp behavior.

This avoids combining a library migration with a full architecture rewrite.

---

## Files To Modify

- Modify `reminder/package.json`
  - Replace `whatsapp-web.js` with `@whiskeysockets/baileys`
  - Add `@hapi/boom` if used for `DisconnectReason` status extraction
  - Keep `qrcode-terminal`
- Modify `reminder/package-lock.json`
  - Regenerate via `npm install`
- Modify `reminder/src/modules/whatsapp.js`
  - Replace `Client` / `LocalAuth` implementation with Baileys socket implementation
  - Preserve adapter exports
- Modify `reminder/src/index.js`
  - Remove Chromium lock cleanup and event-loop warning block
  - Replace `client.on('message')` wiring with adapter-level message callback registration
- Modify `reminder/src/utils/messageBody.js`
  - Remove `whatsapp-web.js` constants import
  - Support normalized legacy shape and Baileys-native payloads
- Modify `reminder/src/modules/scheduler.js`
  - Remove `List` import from `whatsapp-web.js/src/structures`
  - Send interactive reminder through `wa.sendInteractiveReminder` or text fallback
- Modify `reminder/src/modules/handler.js`
  - Remove `Buttons` import from `whatsapp-web.js/src/structures`
  - Send leave approval through WhatsApp adapter helper or text fallback
- Modify `reminder/Dockerfile`
  - Remove Chromium installation and Puppeteer env vars
  - Create Baileys auth directory
- Modify `reminder/docker-compose.yml`
  - Replace `.wwebjs_auth` and `.wwebjs_cache` mounts with `.baileys_auth`
  - Remove `shm_size` unless still needed for another reason
- Modify `reminder/.env.example`
  - Add `BAILEYS_AUTH_DIR=.baileys_auth`
  - Keep `USE_INTERACTIVE_REMINDERS`, with comment that text fallback is supported
- Modify `reminder/eslint.config.js`
  - Ignore `.baileys_auth/`**
  - Remove `.wwebjs_*` ignores after cleanup, or keep them temporarily during migration cleanup
- Optional create `reminder/test/wa-normalize.test.js`
  - Unit tests for message normalization and interactive payload extraction
- Optional create `reminder/test/messageBody.test.js`
  - Unit tests for `qr_1` to `1`, `leave_ok_<id>`, button/list/native response extraction

---

## Adapter Contract

Keep the rest of the app talking to a small WhatsApp boundary.

Required adapter exports:

```js
module.exports = {
  createClient,
  onReady,
  onMessage,
  getClient,
  getIsReady,
  getAdminPhone,
  sendMessage,
  sendStatus,
  sendInteractiveReminder,
  sendLeaveApproval,
  isRegisteredUser,
  shutdown,
};
```

`createClient()` should initialize Baileys and return the socket.

`onReady(callback)` should register callbacks that run once per successful Baileys `connection === 'open'`. Use this to preserve the existing `client.on('ready')` boot behavior in `src/index.js`.

`onMessage(callback)` should register callbacks that receive a normalized message object compatible with `handler.handleMessage`.

Normalized inbound message object:

```js
{
  id: 'baileys-message-id',
  from: '628123456789@s.whatsapp.net',
  body: '1',
  type: 'text',
  selectedButtonId: null,
  selectedRowId: null,
  raw: baileysMessage,
  getContact: async () => ({
    number: '628123456789',
    id: { user: '628123456789' },
  }),
  reply: async (text) => sendMessage('628123456789', text, { quoted: baileysMessage }),
}
```

JID rules:

- Individual JID: `<phone>@s.whatsapp.net`
- Group JID: `<id>@g.us`
- Story JID: `status@broadcast`
- Normalize inbound phone from `remoteJid` with `jidDecode` when possible, otherwise split before `@`.
- Keep group and `status@broadcast` filtering in `handler.handleMessage` as a second safety layer.

Baileys API references checked:

- `useMultiFileAuthState(authDir)` for auth state.
- `makeWASocket({ auth, logger, printQRInTerminal })` for socket creation.
- `sock.ev.on('connection.update', ...)` for QR, open, and close lifecycle.
- `sock.ev.on('creds.update', saveCreds)` for credential persistence.
- `sock.ev.on('messages.upsert', ({ messages, type }) => ...)` for inbound messages; process only `type === 'notify'`.
- `sock.sendMessage(jid, { text })` for text.
- `sock.sendMessage('status@broadcast', content, { statusJidList, backgroundColor, font })` for stories.
- `sock.onWhatsApp(jid)` or `sock.onWhatsApp(...jids)` for registered-number checks, depending on installed Baileys signature. Verify against the installed version during implementation.

---

## Task 1: Dependency Swap And Install

**Files:**

- Modify: `reminder/package.json`
- Modify: `reminder/package-lock.json`
- **Step 1: Update dependencies**

Change dependencies:

```json
{
  "dependencies": {
    "@hapi/boom": "latest",
    "@sentry/node": "^10.49.0",
    "@whiskeysockets/baileys": "latest",
    "dotenv": "^17.4.2",
    "node-cron": "^4.2.1",
    "pg": "^8.13.1",
    "pino": "^10.3.1",
    "prom-client": "^15.1.3",
    "qrcode-terminal": "^0.12.0"
  }
}
```

- **Step 2: Install**

Run:

```bash
cd /Users/fachri/Development/Projects/reminder
npm install
```

Expected:

- `package-lock.json` updates.
- `npm ls @whiskeysockets/baileys` shows an installed version.
- `npm ls whatsapp-web.js` fails or shows no dependency.
- **Step 3: Verify baseline scripts still exist**

Run:

```bash
npm run lint
```

Expected before implementation:

- It may fail because code still imports `whatsapp-web.js`. That failure is acceptable at this step.
- Record the exact failing imports so Task 2 and Task 4 remove them.

---

## Task 2: Implement Baileys WhatsApp Adapter

**Files:**

- Modify: `reminder/src/modules/whatsapp.js`
- Modify: `reminder/src/config/env.js`
- Modify: `reminder/.env.example`
- Optional test: `reminder/test/wa-normalize.test.js`
- **Step 1: Add Baileys env config**

In `src/config/env.js`, add:

```js
BAILEYS_AUTH_DIR: process.env.BAILEYS_AUTH_DIR || '.baileys_auth',
BAILEYS_PRINT_QR_IN_TERMINAL: process.env.BAILEYS_PRINT_QR_IN_TERMINAL !== 'false',
```

In `.env.example`, add:

```dotenv
BAILEYS_AUTH_DIR=.baileys_auth
BAILEYS_PRINT_QR_IN_TERMINAL=true
```

- **Step 2: Replace `whatsapp.js` imports**

Use these imports:

```js
const path = require('path');
const qrcode = require('qrcode-terminal');
const makeWASocket = require('@whiskeysockets/baileys').default;
const {
  DisconnectReason,
  jidDecode,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const pino = require('pino');
const defaults = require('../config/defaults');
const time = require('../config/time');
const env = require('../config/env');
const logger = require('../logger');
const metrics = require('../metrics');
```

- **Step 3: Preserve reconnect constants and state**

Keep:

```js
let sock = null;
let isReady = false;
let adminPhone = null;
let reconnectAttempts = 0;
const MAX_RECONNECT_ATTEMPTS = 8;
const BASE_RECONNECT_MS = 15000;
let reconnectTimer = null;
let reconnectBusy = false;
let saveCredsRef = null;
const readyCallbacks = new Set();
const messageCallbacks = new Set();
```

- **Step 4: Implement auth directory resolution**

```js
function getAuthDir() {
  return path.resolve(__dirname, '..', '..', env.BAILEYS_AUTH_DIR || '.baileys_auth');
}
```

- **Step 5: Implement `createClient` as async-safe initialization**

`createClient()` may remain a normal function that starts an async connect in the background, but it must expose the socket once available. Recommended:

```js
function createClient() {
  void connectSocket();
  return {
    on: () => {
      throw new Error('Use wa.onMessage(callback) with Baileys adapter');
    },
  };
}
```

Then implement `connectSocket()`:

```js
async function connectSocket() {
  const { state, saveCreds } = await useMultiFileAuthState(getAuthDir());
  saveCredsRef = saveCreds;

  const baileysLogger = pino({ level: env.LOG_LEVEL || 'info' });

  sock = makeWASocket({
    auth: {
      creds: state.creds,
      keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
    },
    logger: baileysLogger,
    printQRInTerminal: false,
    browser: ['Reminder BPS Kaltara', 'Chrome', '1.0.0'],
  });

  setupEventHandlers(sock);
  return sock;
}
```

- **Step 6: Implement connection events**

Handle:

- `qr`: print QR with `qrcode-terminal` when enabled.
- `connection === 'open'`: set ready, reset reconnect flags, infer bot/admin phone, call `notifyAdmins('BOT_STARTED')`, then run every registered `readyCallbacks` callback.
- `connection === 'close'`: set not ready, notify `BOT_STOPPED` if previously ready, do not reconnect on `DisconnectReason.loggedOut`, otherwise call `scheduleReconnect()`.

Use status extraction:

```js
function getDisconnectStatusCode(error) {
  return error instanceof Boom
    ? error.output?.statusCode
    : error?.output?.statusCode;
}
```

- **Step 7: Implement credentials event**

```js
sock.ev.on('creds.update', saveCredsRef);
```

- **Step 8: Implement inbound message event**

Process only new notifications:

```js
sock.ev.on('messages.upsert', async ({ messages, type }) => {
  if (type !== 'notify') return;
  for (const m of messages) {
    if (m.key?.fromMe) continue;
    const normalized = normalizeIncomingMessage(m);
    for (const callback of messageCallbacks) {
      await callback(normalized);
    }
  }
});
```

- **Step 9: Implement normalized message helpers**

Required helpers:

```js
function phoneToJid(phone) {
  if (!phone) return phone;
  if (phone.includes('@')) return phone;
  return `${phone}@s.whatsapp.net`;
}

function jidToPhone(jid) {
  if (!jid) return '';
  const decoded = jidDecode(jid);
  const user = decoded?.user || jid.split('@')[0];
  return user.startsWith('0') ? `62${user.slice(1)}` : user;
}
```

Extract text:

```js
function extractTextFromBaileysMessage(m) {
  const msg = m.message || {};
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    ''
  ).trim();
}
```

Extract interactive IDs:

```js
function extractInteractiveIdFromBaileysMessage(m) {
  const msg = m.message || {};
  return (
    msg.buttonsResponseMessage?.selectedButtonId ||
    msg.listResponseMessage?.singleSelectReply?.selectedRowId ||
    msg.templateButtonReplyMessage?.selectedId ||
    msg.interactiveResponseMessage?.nativeFlowResponseMessage?.name ||
    null
  );
}
```

If `nativeFlowResponseMessage.paramsJson` contains a JSON object with an id, parse it and prefer the id over `name`.

- **Step 10: Implement outbound text with retry**

`sendMessage(phone, content, options = {})` should:

- return `null` when socket is not ready.
- convert phone to JID using `phoneToJid`.
- support existing string content by sending `{ text: content }`.
- pass through Baileys content objects when `content` is already an object.
- support quoted reply when `options.quoted` is a Baileys message.
- retry `env.SEND_MESSAGE_MAX_RETRIES` with `env.SEND_MESSAGE_RETRY_BASE_MS * attempt`.
- increment `metrics.messagesFailed.inc({ stage: 'send' })` after all retries fail.
- **Step 11: Implement `sendStatus`**

Fetch recipients from active users:

```js
const db = require('../db/database');
const users = await db.getAllActiveUsers();
const statusJidList = users
  .filter((u) => u.phone && u.phone !== defaults.BOT_PHONE)
  .map((u) => phoneToJid(u.phone));
```

Send:

```js
await sock.sendMessage(
  'status@broadcast',
  { text },
  {
    statusJidList,
    backgroundColor: '#1f2937',
    font: 0,
  }
);
```

- **Step 12: Implement `isRegisteredUser`**

Use `sock.onWhatsApp` with a normalized JID.

Expected behavior:

- Return `true` when Baileys confirms the number exists.
- Return `false` when Baileys confirms it does not exist.
- Return `null` on socket not ready or API error, preserving current caller behavior.
- **Step 13: Add adapter message registration**

```js
function onReady(callback) {
  readyCallbacks.add(callback);
  return () => readyCallbacks.delete(callback);
}

function onMessage(callback) {
  messageCallbacks.add(callback);
  return () => messageCallbacks.delete(callback);
}
```

- **Step 14: Add graceful shutdown**

```js
async function shutdown() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectBusy = false;
  isReady = false;
  if (sock?.end) sock.end(undefined);
}
```

- **Step 15: Run verification**

Run:

```bash
npm run lint
node --test
```

Expected:

- Lint failures should not reference `src/modules/whatsapp.js`.
- Tests pass if tests exist.

---

## Task 3: Rewire Application Boot

**Files:**

- Modify: `reminder/src/index.js`
- **Step 1: Remove Chromium lock cleanup**

Delete the block that imports `fs` and `path` only for `.wwebjs_auth` lock cleanup. If `path` is no longer used elsewhere in `index.js`, remove that import too.

- **Step 2: Remove Chromium event-loop warning block**

Delete the `setInterval` that warns when delay is over 50ms. The scheduler catch-up stays in `scheduler.js`; this debug monitor was Puppeteer-specific.

- **Step 3: Replace message wiring**

Replace:

```js
const client = wa.createClient();

client.on('message', async (msg) => {
  try {
    await handler.handleMessage(msg);
  } catch (err) {
    metrics.handlerErrors.inc();
    console.error('[Handler] Error:', err.message);
  }
});
```

With:

```js
wa.createClient();

wa.onMessage(async (msg) => {
  try {
    await handler.handleMessage(msg);
  } catch (err) {
    metrics.handlerErrors.inc();
    console.error('[Handler] Error:', err.message);
  }
});
```

- **Step 4: Replace ready wiring without moving business logic**

Replace the existing `client.on('ready', async () => { ... })` block with `wa.onReady(async () => { ... })`.

Keep the body of the existing ready block in `index.js` unchanged:

- register `PRIMARY_ADMIN`
- register `BOT_PHONE`
- register authenticated WhatsApp phone as admin
- call `scheduler.startScheduler()`
- print simulated time details when `time.isSimulated()`

Do not move this business bootstrapping into `whatsapp.js`.

- **Step 5: Preserve shutdown flow**

On `SIGINT` / `SIGTERM`, call:

```js
scheduler.stopScheduler();
await wa.shutdown();
```

Then close the HTTP server and database pool if current code already does so.

- **Step 6: Remove old `client.initialize()` call**

Delete:

```js
client.initialize();
```

Baileys connection starts from `wa.createClient()`.

- **Step 7: Verify boot without WhatsApp login**

Run:

```bash
node src/index.js --help
```

Expected:

- Help text prints.
- No `.wwebjs_auth` cleanup output appears.

Run:

```bash
npm run lint
```

Expected:

- No lint errors from `index.js`.

---

## Task 4: Remove whatsapp-web.js Internal Imports From Message Helpers

**Files:**

- Modify: `reminder/src/utils/messageBody.js`
- Optional test: `reminder/test/messageBody.test.js`
- **Step 1: Replace type-constant dependency**

Remove:

```js
const { MessageTypes } = require('whatsapp-web.js/src/util/Constants');
```

Implement type checks with string literals and structural checks:

```js
function getInteractivePayload(message) {
  try {
    if (message.selectedButtonId) return String(message.selectedButtonId).trim();
    if (message.selectedRowId) return String(message.selectedRowId).trim();

    const raw = message.raw?.message || {};
    return (
      raw.buttonsResponseMessage?.selectedButtonId ||
      raw.listResponseMessage?.singleSelectReply?.selectedRowId ||
      raw.templateButtonReplyMessage?.selectedId ||
      parseNativeFlowId(raw.interactiveResponseMessage?.nativeFlowResponseMessage) ||
      null
    );
  } catch {
    return null;
  }
}
```

- **Step 2: Add native flow parsing helper**

```js
function parseNativeFlowId(nativeFlow) {
  if (!nativeFlow) return null;
  if (nativeFlow.paramsJson) {
    try {
      const parsed = JSON.parse(nativeFlow.paramsJson);
      return parsed.id || parsed.button_id || parsed.response_json?.id || nativeFlow.name || null;
    } catch {
      return nativeFlow.name || null;
    }
  }
  return nativeFlow.name || null;
}
```

- **Step 3: Preserve quick reply mapping**

Keep:

```js
function mapQuickReplyId(id) {
  if (!id) return null;
  const m = /^qr_([1-4])$/.exec(id);
  if (m) return m[1];
  return id;
}
```

- **Step 4: Add tests**

Create `test/messageBody.test.js`:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractBody, getInteractivePayload, mapQuickReplyId } = require('../src/utils/messageBody');

test('maps quick reply row ids to numeric replies', () => {
  assert.equal(mapQuickReplyId('qr_1'), '1');
  assert.equal(mapQuickReplyId('qr_4'), '4');
  assert.equal(mapQuickReplyId('leave_ok_12'), 'leave_ok_12');
});

test('extracts normalized selected button id', () => {
  const msg = { selectedButtonId: 'leave_ok_7', body: '' };
  assert.equal(getInteractivePayload(msg), 'leave_ok_7');
  assert.equal(extractBody(msg), 'leave_ok_7');
});

test('extracts normalized selected row id and maps quick reply', () => {
  const msg = { selectedRowId: 'qr_2', body: '' };
  assert.equal(getInteractivePayload(msg), 'qr_2');
  assert.equal(extractBody(msg), '2');
});

test('falls back to text body', () => {
  assert.equal(extractBody({ body: '  #help  ' }), '#help');
});
```

- **Step 5: Verify**

Run:

```bash
node --test test/messageBody.test.js
npm run lint
```

Expected:

- Message body tests pass.
- No imports from `whatsapp-web.js` remain in `src/utils/messageBody.js`.

---

## Task 5: Port Initial Reminder Interactive Path

**Files:**

- Modify: `reminder/src/modules/scheduler.js`
- Modify: `reminder/src/modules/whatsapp.js`
- **Step 1: Remove `List` import**

Delete:

```js
const { List } = require('whatsapp-web.js/src/structures');
```

- **Step 2: Add adapter helper**

In `whatsapp.js`, implement:

```js
async function sendInteractiveReminder(phone, message, type) {
  const footer = '_Atau ketik angka 1-4 · #rekapmingguan untuk rekap mingguan_';
  const payload = {
    text: message,
    footer,
    buttons: [
      { buttonId: 'qr_1', buttonText: { displayText: '1 · Sudah absen' }, type: 1 },
      { buttonId: 'qr_2', buttonText: { displayText: '2 · Ingatkan nanti' }, type: 1 },
      { buttonId: 'qr_3', buttonText: { displayText: '3 · Cuti' }, type: 1 },
      { buttonId: 'qr_4', buttonText: { displayText: '4 · Perjadin' }, type: 1 },
    ],
    headerType: 1,
  };

  const sent = await sendMessage(phone, payload);
  if (sent) return sent;

  logger.warn({ phone, type }, '[WhatsApp] interactive reminder failed, falling back to text');
  return sendMessage(phone, message);
}
```

If installed Baileys no longer accepts this button payload, keep the function but make it send text directly. Reliability is more important than preserving interactive UI.

- **Step 3: Use helper in scheduler**

Replace the `new List(...)` construction with:

```js
let sent;
if (env.USE_INTERACTIVE_REMINDERS) {
  sent = await wa.sendInteractiveReminder(phone, message, type);
} else {
  sent = await wa.sendMessage(phone, message);
}
```

Keep:

```js
metrics.remindersSent.inc({ kind: 'initial_' + type });
```

Only increment after the send attempt returns non-null if you want stricter metrics. If preserving existing behavior matters more, keep current increment behavior.

- **Step 4: Verify**

Run:

```bash
npm run lint
node --test
```

Expected:

- No `List` import remains.
- Scheduler still exports the same functions.

---

## Task 6: Port Leave Approval Buttons With Text Fallback

**Files:**

- Modify: `reminder/src/modules/handler.js`
- Modify: `reminder/src/modules/whatsapp.js`
- **Step 1: Remove `Buttons` import**

Delete:

```js
const { Buttons } = require('whatsapp-web.js/src/structures');
```

- **Step 2: Find leave approval notification code**

Search in `handler.js` for:

```js
notifyLeaveRequestAdmins
leave_ok_
leave_no_
Buttons
```

- **Step 3: Add adapter helper**

In `whatsapp.js`, implement:

```js
async function sendLeaveApproval(phone, text, leaveId) {
  const payload = {
    text,
    footer: 'Pilih aksi atau balas dengan kode yang tersedia.',
    buttons: [
      { buttonId: `leave_ok_${leaveId}`, buttonText: { displayText: 'Setujui' }, type: 1 },
      { buttonId: `leave_no_${leaveId}`, buttonText: { displayText: 'Tolak' }, type: 1 },
    ],
    headerType: 1,
  };

  const sent = await sendMessage(phone, payload);
  if (sent) return sent;

  const fallback = `${text}\n\nBalas:\nleave_ok_${leaveId} untuk setujui\nleave_no_${leaveId} untuk tolak`;
  return sendMessage(phone, fallback);
}
```

- **Step 4: Replace direct button construction**

In `handler.js`, replace direct `new Buttons(...)` send calls with:

```js
await wa.sendLeaveApproval(adminPhone, approvalText, leaveId);
```

Ensure the fallback text preserves `leave_ok_<id>` and `leave_no_<id>` so existing `handleMessage` routing still works.

- **Step 5: Verify**

Run:

```bash
npm run lint
```

Expected:

- No import from `whatsapp-web.js/src/structures` remains in `handler.js`.
- `leave_ok_<id>` and `leave_no_<id>` are still parsed by `handleMessage`.

---

## Task 7: Preserve Scheduler And Auto-Resend Semantics

**Files:**

- Modify only if needed: `reminder/src/modules/scheduler.js`
- Modify only if needed: `reminder/src/modules/autoResendDb.js`
- **Step 1: Do not remove catch-up**

Keep `getMinutesSinceLastCheck(currentTime)` unchanged unless a failing test proves a bug. Even without Chromium, it protects restart and event-loop stalls.

- **Step 2: Keep setInterval main loop**

Keep:

```js
const interval = time.speedMultiplier > 1
  ? Math.max(1000, Math.floor(60000 / time.speedMultiplier))
  : 60000;
```

- **Step 3: Keep stagger**

Keep:

```js
const delay = i * 500;
```

- **Step 4: Keep DB-backed auto-resend**

No migration from `auto_resend_state` to memory. Baileys reconnects must not lose follow-up chains.

- **Step 5: Add optional test for catch-up**

If extracting `getMinutesSinceLastCheck` is low-risk, export it only under a test namespace:

```js
module.exports._test = { getMinutesSinceLastCheck };
```

Then test:

```js
const test = require('node:test');
const assert = require('node:assert/strict');
const scheduler = require('../src/modules/scheduler');

test('scheduler catch-up returns skipped minutes up to current minute', () => {
  const { getMinutesSinceLastCheck } = scheduler._test;
  getMinutesSinceLastCheck('07:25');
  assert.deepEqual(getMinutesSinceLastCheck('07:28'), ['07:26', '07:27', '07:28']);
});
```

Only do this if the export does not create circular import issues.

- **Step 6: Verify simulation command still starts**

Run:

```bash
node src/index.js --time 07:24 --date 2026-04-22 --speed 60
```

Expected:

- App boots to DB connection attempt.
- If DB is unavailable, failure should be a DB connection error, not a Baileys import error or Puppeteer error.

---

## Task 8: Deployment Cleanup

**Files:**

- Modify: `reminder/Dockerfile`
- Modify: `reminder/docker-compose.yml`
- Modify: `reminder/eslint.config.js`
- Modify: `reminder/README.md`
- Modify: `reminder/CLAUDE.md` if it remains project guidance
- **Step 1: Simplify Dockerfile**

Remove:

```dockerfile
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
RUN ... chromium ...
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
```

Keep:

```dockerfile
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    dumb-init \
    postgresql-client
```

Create:

```dockerfile
RUN mkdir -p data .baileys_auth
```

- **Step 2: Update compose volumes**

Replace:

```yaml
- ./.wwebjs_auth:/app/.wwebjs_auth
- ./.wwebjs_cache:/app/.wwebjs_cache
```

With:

```yaml
- ./.baileys_auth:/app/.baileys_auth
```

Remove:

```yaml
shm_size: '512mb'
```

- **Step 3: Add auth env to compose**

Add:

```yaml
- BAILEYS_AUTH_DIR=.baileys_auth
```

- **Step 4: Update lint ignores**

In `eslint.config.js`, ignore:

```js
'.baileys_auth/**',
```

Remove `.wwebjs_auth/**` and `.wwebjs_cache/**` after all references are gone.

- **Step 5: Update docs**

Update docs to say:

- WhatsApp library is Baileys.
- Auth session directory is `.baileys_auth/`.
- First deploy requires scanning QR again because `.wwebjs_auth/` cannot be reused.
- Chromium is no longer installed or required.
- Health, metrics, scheduler, PostgreSQL, and commands remain unchanged.
- **Step 6: Verify Docker build**

Run:

```bash
docker compose build reminder-bot
```

Expected:

- Build succeeds without installing Chromium.
- Image size is smaller than before, or at minimum no Chromium package appears in build logs.

---

## Task 9: Full Static Verification

**Files:**

- No planned edits unless verification fails.
- **Step 1: Search for removed dependency**

Run:

```bash
rg "whatsapp-web\\.js|wwebjs|PUPPETEER|Chromium|puppeteer|\\.wwebjs" .
```

Expected allowed references:

- Historical notes in migration docs only, if those docs intentionally mention the old stack.

Expected disallowed references:

- Runtime imports.
- Docker runtime config.
- Active README instructions saying current runtime uses Puppeteer.
- **Step 2: Run lint**

Run:

```bash
npm run lint
```

Expected:

- Passes.
- **Step 3: Run tests**

Run:

```bash
node --test
```

Expected:

- Passes.
- **Step 4: Inspect package tree**

Run:

```bash
npm ls @whiskeysockets/baileys
npm ls whatsapp-web.js
```

Expected:

- Baileys installed.
- `whatsapp-web.js` absent.

---

## Task 10: Live Smoke Test Checklist

**Files:**

- No code edits unless a smoke test fails.
- **Step 1: Start local services**

Run:

```bash
docker compose up -d postgres
npm start
```

Expected:

- App prints QR code if `.baileys_auth/` is empty.
- After scanning QR, connection becomes open.
- Admin receives `BOT_STARTED`.
- **Step 2: Health endpoint**

Run:

```bash
curl http://localhost:3000/health
```

Expected:

```json
{
  "status": "healthy",
  "whatsapp": "connected"
}
```

Additional fields may be present.

- **Step 3: Registration flow**

From a non-registered number:

1. Send any text.
2. Expect `REGISTRATION_WELCOME`.
3. Send a valid name.
4. Expect successful registration and default schedule.

- **Step 4: User command flow**

Send:

```text
#help
#status
#jadwal
```

Expected:

- Replies match current behavior.
- No rate limit false positive on normal use.
- **Step 5: Reminder simulation**

Run:

```bash
node src/index.js --time 07:24 --date 2026-04-22 --speed 60
```

Expected:

- At simulated `07:25`, eligible users receive morning reminder.
- If interactive send fails, text reminder is sent.
- Reply `1` records attendance and stops auto-resend.
- **Step 6: Auto-resend**

With one test user and `max_followups=1`:

1. Trigger morning reminder.
2. Do not reply.
3. Wait 5 simulated minutes.

Expected:

- Follow-up message is sent.
- `auto_resend_state` row is cleared or advanced according to `max_followups`.
- **Step 7: Leave approval**

With `LEAVE_APPROVAL_REQUIRED=true`:

1. User sends `#izin 2026-04-23 Sakit`.
2. Admin receives approval message.
3. Admin selects button or sends `leave_ok_<id>`.

Expected:

- Leave status becomes `approved`.
- User receives approval notification.
- Reminder for approved leave date is skipped.
- **Step 8: Status story**

At default reminder time:

Expected:

- `sendStatus` posts a WhatsApp story to `status@broadcast` with active user JIDs in `statusJidList`.
- If Baileys/WA rejects story send, failure is logged and does not block reminders.
- **Step 9: Reconnect**

Temporarily disconnect network or restart the process without deleting `.baileys_auth/`.

Expected:

- No QR is required when credentials are valid.
- Reconnect backoff runs.
- Admin receives `BOT_RECONNECTED` after recovery.

---

## Task 11: Post-Migration Refactor Boundary

**Files:**

- No code edits unless all previous tasks pass.

Only after Baileys parity is verified, decide whether to proceed with folder restructuring from the FSD.

Recommended next refactor sequence:

1. Extract `src/infra/wa/parse.js` from `src/modules/whatsapp.js`.
2. Extract `src/infra/wa/send.js` from outbound helpers.
3. Extract command files from `src/modules/handler.js` one command group at a time.
4. Split DB operations from `src/db/database.js` into repositories only when tests cover the moved behavior.
5. Consider TypeScript migration as a separate branch after runtime behavior is stable.

Do not combine this refactor with the Baileys migration unless the user explicitly asks for a full rewrite.

---

## Acceptance Criteria

- `npm run lint` passes.
- `node --test` passes.
- `npm ls whatsapp-web.js` confirms the old dependency is absent.
- Runtime code has no `whatsapp-web.js` imports.
- Docker build succeeds without Chromium.
- First Baileys login prints QR and persists session in `.baileys_auth/`.
- Restart reuses `.baileys_auth/` without QR when credentials are valid.
- Incoming text, quick replies, list/button replies, and leave approval IDs reach `handler.handleMessage`.
- Initial reminders, follow-ups, status story, registration, leave approval, weekly recap command, admin commands, health, metrics, backup, and holiday sync retain existing behavior.

## Risk Register

- **Baileys interactive payload instability:** default to text + numeric replies. Keep IDs stable when buttons work.
- **Status story API differences:** implement as best-effort with `statusJidList`; never let status failure block reminders.
- **Session incompatibility:** `.wwebjs_auth/` cannot migrate to Baileys; first deploy requires QR scan.
- **Inbound history replay:** process only `messages.upsert` with `type === 'notify'`, ignore `fromMe`, and consider boot timestamp filtering if old messages appear.
- **Scheduler double-start:** preserve existing guard `schedulerRunning`; do not start scheduler from both `index.js` and `connection.update`.
- **Metrics drift:** decide whether counters represent attempted sends or successful sends. Keep existing semantics unless user requests stricter metrics.

## Self-Review Checklist For Cursor Auto

- Every runtime reference to `whatsapp-web.js` was removed.
- Every Puppeteer/Chromium deployment reference was removed or marked historical.
- All old business commands still route through `handler.handleMessage`.
- All adapter helpers return `null` rather than throwing on recoverable send failures.
- Live smoke tests clearly separate automated success from steps requiring QR/manual WhatsApp interaction.
- No unrelated TypeScript rewrite, DB schema rewrite, or folder architecture rewrite was mixed into the migration.

