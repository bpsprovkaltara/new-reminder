import type { Queue } from 'bullmq';

export type QueueHealth =
  | {
      status: 'ok';
      waiting: number;
      active: number;
      delayed: number;
      failed: number;
      paused: number;
      /** Age of the oldest waiting job, or null when the queue is empty. */
      oldestWaitingAgeMs: number | null;
    }
  | { status: 'unknown' };

/**
 * Reads BullMQ job counts for one queue. A failed Redis read reports
 * `unknown`, never a silent zero (see queue-read.ts for the same contract
 * applied to reminder queue reads elsewhere).
 */
export async function readQueueHealth(queue: Queue): Promise<QueueHealth> {
  try {
    const counts = await queue.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed', 'paused');
    let oldestWaitingAgeMs: number | null = null;
    const oldest = await queue.getJobs(['waiting', 'prioritized'], 0, 0);
    const oldestJob = oldest[0];
    if (oldestJob && typeof oldestJob.timestamp === 'number') {
      oldestWaitingAgeMs = Math.max(0, Date.now() - oldestJob.timestamp);
    }
    return {
      status: 'ok',
      waiting: (counts.waiting ?? 0) + (counts.prioritized ?? 0),
      active: counts.active ?? 0,
      delayed: counts.delayed ?? 0,
      failed: counts.failed ?? 0,
      paused: counts.paused ?? 0,
      oldestWaitingAgeMs,
    };
  } catch {
    return { status: 'unknown' };
  }
}
