import { createRequire } from 'node:module';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { SessionRecord } = createRequire(import.meta.url)('libsignal');

const PRIVATE_KEY = Buffer.from('private-key-bytes-that-must-stay!');

function addSession(record: any, id: number, closed = -1) {
  const session = SessionRecord.createEntry();
  session.registrationId = 1;
  session.currentRatchet = { ephemeralKeyPair: { privKey: PRIVATE_KEY }, rootKey: PRIVATE_KEY };
  session.indexInfo = { baseKey: Buffer.from([id]), baseKeyType: 1, closed, used: id, created: id };
  record.setSession(session);
  return session;
}

describe('libsignal session logging', () => {
  afterEach(() => vi.restoreAllMocks());

  it('never passes session state, which holds private keys, to the console', () => {
    const calls: unknown[][] = [];
    for (const method of ['info', 'warn', 'error', 'log'] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void calls.push(args));
    }

    const record = new SessionRecord();
    const session = addSession(record, 1);
    record.closeSession(session);
    record.closeSession(session);
    record.openSession(session);
    for (let id = 2; id <= 60; id++) addSession(record, id, id);
    record.removeOldSessions();

    expect(session.indexInfo.closed).toBe(-1);
    expect(record.getSessions().length).toBeLessThan(60);
    // One call each for close, already closed, open, and at least one removal.
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(calls.flat().filter((arg) => typeof arg !== 'string')).toEqual([]);
  });
});
