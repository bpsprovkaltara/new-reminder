import {
  initAuthCreds,
  BufferJSON,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from '@whiskeysockets/baileys';
import { waAuthGet, waAuthSet, waAuthDel } from '../../repositories/wa-auth.repository';

type KeyType = keyof SignalDataTypeMap;

async function writeData(sessionId: string, key: string, value: unknown): Promise<void> {
  await waAuthSet(sessionId, key, JSON.stringify(value, BufferJSON.replacer));
}

async function readData<T>(sessionId: string, key: string): Promise<T | null> {
  const raw = await waAuthGet(sessionId, key);
  if (!raw) return null;
  return JSON.parse(raw, BufferJSON.reviver) as T;
}

export async function useDBAuthState(sessionId: string): Promise<{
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
              value = proto.Message.AppStateSyncKeyData.fromObject(value as Record<string, unknown>) as unknown as SignalDataTypeMap[T];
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
