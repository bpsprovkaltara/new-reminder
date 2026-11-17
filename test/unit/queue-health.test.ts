import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import { readQueueHealth } from '../../src/infra/queue-health';

function fakeQueue(overrides: {
  counts?: Record<string, number>;
  oldestJob?: { timestamp: number } | undefined;
  throwOnCounts?: boolean;
}) {
  return {
    getJobCounts: async () => {
      if (overrides.throwOnCounts) throw new Error('redis down');
      return overrides.counts ?? { waiting: 0, active: 0, delayed: 0, failed: 0, paused: 0 };
    },
    getJobs: async () => (overrides.oldestJob ? [overrides.oldestJob] : []),
  } as never;
}

describe('readQueueHealth', () => {
  it('reports ok with counts and oldest waiting age when Redis answers', async () => {
    const now = Date.now();
    const health = await readQueueHealth(
      fakeQueue({
        counts: { waiting: 3, active: 1, delayed: 0, failed: 2, paused: 0 },
        oldestJob: { timestamp: now - 5000 },
      }),
    );
    assert.equal(health.status, 'ok');
    if (health.status === 'ok') {
      assert.equal(health.waiting, 3);
      assert.equal(health.failed, 2);
      assert.ok(health.oldestWaitingAgeMs !== null && health.oldestWaitingAgeMs >= 5000);
    }
  });

  it('reports null oldest age when the queue is empty', async () => {
    const health = await readQueueHealth(fakeQueue({}));
    assert.equal(health.status, 'ok');
    if (health.status === 'ok') assert.equal(health.oldestWaitingAgeMs, null);
  });

  it('reports unknown, never a silent empty queue, when Redis read fails', async () => {
    const health = await readQueueHealth(fakeQueue({ throwOnCounts: true }));
    assert.deepEqual(health, { status: 'unknown' });
  });
});
