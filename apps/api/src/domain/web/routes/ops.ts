import type { FastifyInstance } from 'fastify';

import * as db from '../../db/database';
import { getCurrentDate } from '../../config/time';
import { getReminderQueue } from '../../queues/reminder-queue';
import { getNotificationQueue, getWebhookQueue } from '../../queues/notification-queue';
import { readQueueHealth } from '../../infra/queue-health';
import {
  clearReachOut,
  listReachOutBlocks,
} from '../../infra/reachout-suppression';
import { env } from '../../config/env';
import { metrics } from '../../metrics';
import { mapAuditLogOut, mapReminderOut, PERSONAL_REMINDER_MASKED_TITLE } from '../mappers';
import {
  auditLogsResponseSchema,
  opsQueuesResponseSchema,
  overviewResponseSchema,
  reachOutBlocksResponseSchema,
  scheduleTodayResponseSchema,
  statusResponseSchema,
} from '../response-schemas';
import { requireReadHook, requireWriteHook, type WebRequest } from '../auth';
import { queueReadStatus } from '../queue-read';

/** Read blast_total Prometheus counter values into a simple summary object. */
async function readBlastStats(): Promise<Record<string, number>> {
  try {
    const metricObject = await metrics.blastTotal.get();
    const result: Record<string, number> = {};
    for (const v of metricObject.values) {
      const label = (v.labels as Record<string, string>)?.result ?? 'unknown';
      result[label] = v.value;
    }
    return result;
  } catch {
    return {};
  }
}

export async function registerOpsRoutes(app: FastifyInstance): Promise<void> {
  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireReadHook);

      scope.get('/schedule/today', { schema: { response: { 200: scheduleTodayResponseSchema } } }, async (_req, reply) => {
        const date = getCurrentDate();
        const defs = await db.listReminderDefinitions(false);
        reply.send({ date, reminders: defs.map((d) => mapReminderOut(d)) });
      });

      scope.get('/audit-logs', { schema: { response: { 200: auditLogsResponseSchema, 403: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind === 'apiKey') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const logs = await db.listAdminAuditRecent(100);
        reply.send({ logs: logs.map((l) => mapAuditLogOut(l as never)) });
      });

      scope.get('/overview', { schema: { response: { 200: overviewResponseSchema } } }, async (_req, reply) => {
        const date = getCurrentDate();
        const [
          stats,
          allDefs,
          counts,
          failures,
          reachoutRestrictedCount,
          reachoutBlocks,
          queueCounts,
        ] = await Promise.all([
          db.getUserStatsForDate(date),
          db.listReminderDefinitions(true),
          db.countDeliveriesByDateStatus(date),
          db.listRecentDeliveryFailures(20),
          db.countDeliveriesByDateSkipReason(date, 'reachout_restricted'),
          listReachOutBlocks().catch(() => []),
          getReminderQueue()
            .getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed', 'paused')
            .then((counts) => ({ counts, failed: false }))
            .catch(() => ({
              counts: { waiting: 0, prioritized: 0, active: 0, delayed: 0, failed: 0, paused: 0 },
              failed: true,
            })),
        ]);
        const activeList = allDefs.filter((d) => d.isActive);
        const deliveryCounts: Record<string, number> = {};
        for (const row of counts) {
          deliveryCounts[row.status] = row.count;
        }
        const jobCounts = queueCounts.counts;
        const waitingCount = (jobCounts.waiting ?? 0) + (jobCounts.prioritized ?? 0);
        const outboundQueueDepth =
          waitingCount +
          (jobCounts.active ?? 0) +
          (jobCounts.delayed ?? 0);
        reply.send({
          date,
          stats,
          activeReminders: activeList.map((d) => ({
            id: d.id,
            title: d.scope === 'personal' ? PERSONAL_REMINDER_MASKED_TITLE : d.title,
            time: d.time,
            target: d.target,
          })),
        inactiveReminderCount: allDefs.filter((d) => !d.isActive).length,
          totalReminders: allDefs.length,
          deliveryCounts,
          recentFailures: failures.map((f) => ({
            id: f.id,
            phone: f.phone,
            date: f.date,
            reminderId: f.reminderId,
            status: f.status,
            lastError: f.lastError,
            skipReason: f.skipReason,
            updatedAt: f.updatedAt,
          })),
          blastStats: await readBlastStats(),
          ops: {
            reachoutBlockedCount: reachoutBlocks.length,
            reachoutRestrictedToday: reachoutRestrictedCount,
            outboundQueueDepth,
            queueRead: queueReadStatus(queueCounts.failed),
            queueCounts: {
              waiting: waitingCount,
              active: jobCounts.active ?? 0,
              delayed: jobCounts.delayed ?? 0,
              failed: jobCounts.failed ?? 0,
            },
          },
        });
      });

      scope.get('/ops/queues', { schema: { response: { 200: opsQueuesResponseSchema } } }, async (_req, reply) => {
        const date = getCurrentDate();
        const startOfDay = new Date(`${date}T00:00:00.000Z`);
        const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
        const [reminderOutbound, notificationOutbound, notificationWebhook, notificationCounts, notificationFailures] =
          await Promise.all([
            readQueueHealth(getReminderQueue()),
            readQueueHealth(getNotificationQueue()),
            readQueueHealth(getWebhookQueue()),
            db.countNotificationsByDateStatus(startOfDay, endOfDay).catch(() => []),
            db.listRecentNotificationFailures(20).catch(() => []),
          ]);
        const notificationStatusCountsToday: Record<string, number> = {};
        for (const row of notificationCounts) {
          notificationStatusCountsToday[row.status] = row.count;
        }
        reply.send({
          queues: { reminderOutbound, notificationOutbound, notificationWebhook },
          notificationStatusCountsToday,
          recentNotificationFailures: notificationFailures.map((f) => ({
            id: f.id,
            phone: f.phone,
            status: f.status,
            callbackStatus: f.callbackStatus,
            callbackAttempts: f.callbackAttempts,
            lastError: f.lastError,
            updatedAt: f.updatedAt.toISOString(),
          })),
        });
      });

      scope.get('/ops/reachout-blocks', { schema: { response: { 200: reachOutBlocksResponseSchema, 403: { type: 'object', properties: { error: { type: 'string' } }, additionalProperties: false } } } }, async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const blocks = await listReachOutBlocks();
        reply.send({
          blocks: blocks.map((b) => ({
            phone: b.phone,
            ttlMs: b.ttlMs,
            expiresAt:
              b.ttlMs > 0 ? new Date(Date.now() + b.ttlMs).toISOString() : null,
          })),
        });
      });

      scope.get('/status', { schema: { response: { 200: statusResponseSchema } } }, async (_req, reply) => {
        try {
          const res = await fetch(`${env.WORKER_HEALTH_URL}/health`, {
            signal: AbortSignal.timeout(3000),
          });
          const body = (await res.json()) as {
            whatsapp?: string;
            reconnectAttempts?: number;
            adminPhone?: string | null;
            pairing?: {
              enabled?: boolean;
              phone?: string | null;
              code?: string | null;
              generatedAt?: string | null;
            };
          };
          reply.send({
            whatsapp: body.whatsapp ?? 'unknown',
            reconnectAttempts: body.reconnectAttempts ?? 0,
            adminPhone: body.adminPhone ?? null,
            pairing: {
              enabled: body.pairing?.enabled ?? false,
              phone: body.pairing?.phone ?? null,
              code: body.pairing?.code ?? null,
              generatedAt: body.pairing?.generatedAt ?? null,
            },
          });
        } catch {
          reply.send({
            whatsapp: 'unreachable',
            reconnectAttempts: 0,
            adminPhone: null,
            pairing: {
              enabled: false,
              phone: null,
              code: null,
              generatedAt: null,
            },
          });
        }
      });
    },
    { prefix: '/api/v1' },
  );

  await app.register(
    async (scope) => {
      scope.addHook('preHandler', requireWriteHook);

      scope.delete('/ops/reachout-blocks/:phone', async (req, reply) => {
        const r = req as WebRequest;
        if (r.webAuth?.kind !== 'admin') {
          reply.code(403).send({ error: 'forbidden' });
          return;
        }
        const { phone } = req.params as { phone: string };
        const normalized = phone.trim();
        if (!normalized) {
          reply.code(400).send({ error: 'phone_required' });
          return;
        }
        await clearReachOut(normalized);
        await db.writeAdminAudit({
          actorAdminId: r.webAuth.adminId,
          action: 'reachout_block_clear',
          targetType: 'phone',
          targetId: normalized,
          metadata: {},
        });
        reply.send({ ok: true });
      });
    },
    { prefix: '/api/v1' },
  );
}
