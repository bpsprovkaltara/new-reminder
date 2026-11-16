import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { queueReadStatus } from '../../src/web/queue-read';

describe('queueReadStatus', () => {
  it('does not treat a failed Redis read as zero', () => {
    assert.equal(queueReadStatus(true), 'unknown');
    assert.equal(queueReadStatus(false), 'ok');
  });
});
