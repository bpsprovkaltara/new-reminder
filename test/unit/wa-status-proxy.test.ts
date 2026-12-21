import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { dashboardWhatsappStatus, waStatusProxyCode } from '../../src/web/wa-status-proxy';

describe('waStatusProxyCode', () => {
  it('maps a non-ok upstream status to 502', () => {
    assert.equal(waStatusProxyCode(false), 502);
  });

  it('maps an ok upstream status to 200', () => {
    assert.equal(waStatusProxyCode(true), 200);
  });
});

describe('dashboardWhatsappStatus', () => {
  it('maps a ready snapshot to connected', () => {
    assert.equal(dashboardWhatsappStatus({ state: 'ready', isReady: true }), 'connected');
  });

  it('maps a closed snapshot to disconnected', () => {
    assert.equal(dashboardWhatsappStatus({ state: 'logged_out', isReady: false }), 'disconnected');
  });

  it('maps a missing snapshot to unreachable', () => {
    assert.equal(dashboardWhatsappStatus(null), 'unreachable');
  });
});
