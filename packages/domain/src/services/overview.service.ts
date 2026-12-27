import { getCurrentDate } from '../config/time';
import * as db from '../db/database';
import { listReachOutBlocks } from '../infra/reachout-suppression';
import { metrics } from '../metrics';
import { getReminderQueue } from '../queues/reminder-queue';
import { mapDeliveryFailureOut, PERSONAL_REMINDER_MASKED_TITLE } from '../web/mappers';
import { queueReadStatus } from '../web/queue-read';

/** Totals of the blast_total counter by result. */
async function readBlastStats(): Promise<Record<string, number>> {
  try {
    const { values } = await metrics.blastTotal.get();
    return Object.fromEntries(values.map(({ labels, value }) => [String(labels.result ?? 'unknown'), value]));
  } catch {
    return {};
  }
}

/** Today at a glance, for the dashboard's first page. A failed Redis read never fails the page. */
export async function getOverview() {
  const date = getCurrentDate();
  const [stats, definitions, deliveries, failures, reachoutRestrictedToday, reachoutBlocks, queue] = await Promise.all([
    db.getUserStatsForDate(date),
    db.listReminderDefinitions(true),
    db.countDeliveriesByDateStatus(date),
    db.listRecentDeliveryFailures(20),
    db.countDeliveriesByDateSkipReason(date, 'reachout_restricted'),
    listReachOutBlocks().catch(() => []),
    getReminderQueue()
      .getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed', 'paused')
      .then((counts) => ({ counts, failed: false }))
      .catch(() => ({ counts: {} as Record<string, number>, failed: true })),
  ]);
  const active = definitions.filter((d) => d.isActive);
  const queueCounts = {
    waiting: (queue.counts.waiting ?? 0) + (queue.counts.prioritized ?? 0),
    active: queue.counts.active ?? 0,
    delayed: queue.counts.delayed ?? 0,
    failed: queue.counts.failed ?? 0,
  };
  return {
    date,
    stats,
    activeReminders: active.map((d) => ({
      id: d.id,
      title: d.scope === 'personal' ? PERSONAL_REMINDER_MASKED_TITLE : d.title,
      time: d.time,
      target: d.target,
    })),
    inactiveReminderCount: definitions.length - active.length,
    totalReminders: definitions.length,
    deliveryCounts: Object.fromEntries(deliveries.map(({ status, count }) => [status, count])),
    recentFailures: failures.map(mapDeliveryFailureOut),
    blastStats: await readBlastStats(),
    ops: {
      reachoutBlockedCount: reachoutBlocks.length,
      reachoutRestrictedToday,
      outboundQueueDepth: queueCounts.waiting + queueCounts.active + queueCounts.delayed,
      queueRead: queueReadStatus(queue.failed),
      queueCounts,
    },
  };
}
