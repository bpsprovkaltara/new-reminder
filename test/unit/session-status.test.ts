import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { deriveSessionState } from '../../src/modules/whatsapp/session-status';

const base = {
  isReady: false,
  hasQr: false,
  pairing: false,
  loggedOut: false,
  exhausted: false,
};

describe('deriveSessionState', () => {
  it('prefers exhausted and logged out over a ready-looking socket', () => {
    assert.equal(deriveSessionState({ ...base, exhausted: true, isReady: true }), 'exhausted');
    assert.equal(deriveSessionState({ ...base, loggedOut: true, hasQr: true }), 'logged_out');
  });

  it('covers ready, pairing, qr, and connecting', () => {
    assert.equal(deriveSessionState({ ...base, isReady: true }), 'ready');
    assert.equal(deriveSessionState({ ...base, pairing: true, hasQr: true }), 'pairing');
    assert.equal(deriveSessionState({ ...base, hasQr: true }), 'qr');
    assert.equal(deriveSessionState(base), 'connecting');
  });
});
