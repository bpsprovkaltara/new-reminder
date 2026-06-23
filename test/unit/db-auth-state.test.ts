import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// Minimal in-memory mock of the wa-auth repository
// ---------------------------------------------------------------------------
const store = new Map<string, string>();

function storeKey(sessionId: string, key: string): string {
  return `${sessionId}::${key}`;
}

async function waAuthGet(sessionId: string, key: string): Promise<string | null> {
  return store.get(storeKey(sessionId, key)) ?? null;
}

async function waAuthSet(sessionId: string, key: string, data: string): Promise<void> {
  store.set(storeKey(sessionId, key), data);
}

async function waAuthDel(sessionId: string, key: string): Promise<void> {
  store.delete(storeKey(sessionId, key));
}

// ---------------------------------------------------------------------------
// Inline re-implementation of the DB auth helpers using the mock store
// (mirrors src/adapters/messaging/db-auth-state.ts logic without real imports)
// ---------------------------------------------------------------------------
import {
  initAuthCreds,
  BufferJSON,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';

type KeyType = keyof SignalDataTypeMap;

async function writeData(sessionId: string, key: string, value: unknown): Promise<void> {
  await waAuthSet(sessionId, key, JSON.stringify(value, BufferJSON.replacer));
}

async function readData<T>(sessionId: string, key: string): Promise<T | null> {
  const raw = await waAuthGet(sessionId, key);
  if (!raw) return null;
  return JSON.parse(raw, BufferJSON.reviver) as T;
}

async function buildAuthState(sessionId: string): Promise<{
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
}> {
  const creds: AuthenticationCreds =
    (await readData<AuthenticationCreds>(sessionId, 'creds')) ?? initAuthCreds();

  const state: AuthenticationState = {
    creds,
    keys: {
      get: async <T extends KeyType>(type: T, ids: string[]): Promise<{ [id: string]: SignalDataTypeMap[T] }> => {
        const result: { [id: string]: SignalDataTypeMap[T] } = {};
        await Promise.all(
          ids.map(async (id) => {
            let value = await readData<SignalDataTypeMap[T]>(sessionId, `${type}-${id}`);
            if (value !== null && type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value) as unknown as SignalDataTypeMap[T];
            }
            if (value !== null) {
              result[id] = value;
            }
          }),
        );
        return result;
      },
      set: async (data: { [category: string]: { [id: string]: unknown } }) => {
        await Promise.all(
          Object.entries(data).map(async ([category, ids]) => {
            await Promise.all(
              Object.entries(ids).map(async ([id, value]) => {
                if (value === null || value === undefined) {
                  await waAuthDel(sessionId, `${category}-${id}`);
                } else {
                  await writeData(sessionId, `${category}-${id}`, value);
                }
              }),
            );
          }),
        );
      },
    },
  };

  const saveCreds = async (): Promise<void> => {
    await writeData(sessionId, 'creds', state.creds);
  };

  return { state, saveCreds };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('creds round-trip: save then reload produces equal creds', async () => {
  store.clear();
  const sessionId = 'test-session';
  const { state: s1, saveCreds } = await buildAuthState(sessionId);
  // Mutate something to verify it's persisted
  s1.creds.advSecretKey = 'test-secret-key-value';
  await saveCreds();

  const { state: s2 } = await buildAuthState(sessionId);
  assert.equal(s2.creds.advSecretKey, 'test-secret-key-value');
});

test('signal key with Buffer value round-trips intact', async () => {
  store.clear();
  const sessionId = 'test-buf';
  const { state } = await buildAuthState(sessionId);

  const buf = Buffer.from([1, 2, 3, 4, 5]);
  // Use pre-key type which stores Buffer values
  await state.keys.set({ 'pre-key': { '1': { keyPair: { public: buf, private: buf } } as unknown } });

  const result = await state.keys.get('pre-key', ['1']);
  const retrieved = (result['1'] as unknown as { keyPair: { public: Buffer } }).keyPair.public;
  assert.ok(Buffer.isBuffer(retrieved), 'retrieved value should be a Buffer');
  assert.deepEqual(retrieved, buf);
});

test('keys.set with null deletes the key', async () => {
  store.clear();
  const sessionId = 'test-del';
  const { state } = await buildAuthState(sessionId);

  await state.keys.set({ 'pre-key': { '99': { some: 'value' } } });
  let r = await state.keys.get('pre-key', ['99']);
  assert.ok(r['99'] !== undefined, 'should exist before delete');

  await state.keys.set({ 'pre-key': { '99': null } });
  r = await state.keys.get('pre-key', ['99']);
  assert.equal(r['99'], undefined, 'should be deleted');
});
