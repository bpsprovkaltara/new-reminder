import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { waStatusProxyCode } from '../../src/web/wa-status-proxy';

describe('waStatusProxyCode', () => {
  it('maps a non-ok upstream status to 502', () => {
    assert.equal(waStatusProxyCode(false), 502);
  });

  it('maps an ok upstream status to 200', () => {
    assert.equal(waStatusProxyCode(true), 200);
  });
});
