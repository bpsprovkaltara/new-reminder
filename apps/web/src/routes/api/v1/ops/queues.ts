import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getCurrentDate } from '@new-reminder/domain/config/time'
import * as db from '@new-reminder/domain/db/database'
import { readQueueHealth } from '@new-reminder/domain/infra/queue-health'
import {
  getNotificationQueue,
  getWebhookQueue,
} from '@new-reminder/domain/queues/notification-queue'
import { getReminderQueue } from '@new-reminder/domain/queues/reminder-queue'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

/** A failed Redis read is `unknown`, never an empty queue. */
const queueHealth = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    waiting: z.number(),
    active: z.number(),
    delayed: z.number(),
    failed: z.number(),
    paused: z.number(),
    oldestWaitingAgeMs: z.number().nullable(),
  }),
  z.object({ status: z.literal('unknown') }),
])

const queues = z.object({
  queues: z.object({
    reminderOutbound: queueHealth,
    notificationOutbound: queueHealth,
    notificationWebhook: queueHealth,
  }),
  notificationStatusCountsToday: z.record(z.string(), z.number()),
  recentNotificationFailures: z.array(
    z.object({
      id: z.string(),
      phone: z.string(),
      status: z.string(),
      callbackStatus: z.string().nullable(),
      callbackAttempts: z.number(),
      lastError: z.string().nullable(),
      updatedAt: z.string(),
    }),
  ),
})

const DAY_MS = 24 * 60 * 60 * 1000

export const Route = createFileRoute('/api/v1/ops/queues')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => {
            const startOfDay = new Date(`${getCurrentDate()}T00:00:00.000Z`)
            const endOfDay = new Date(startOfDay.getTime() + DAY_MS)
            const [reminderOutbound, notificationOutbound, notificationWebhook, counts, failures] =
              await Promise.all([
                readQueueHealth(getReminderQueue()),
                readQueueHealth(getNotificationQueue()),
                readQueueHealth(getWebhookQueue()),
                db.countNotificationsByDateStatus(startOfDay, endOfDay).catch(() => []),
                db.listRecentNotificationFailures(20).catch(() => []),
              ])
            return filteredJson(queues, {
              queues: { reminderOutbound, notificationOutbound, notificationWebhook },
              notificationStatusCountsToday: Object.fromEntries(
                counts.map(({ status, count }) => [status, count]),
              ),
              recentNotificationFailures: failures.map((failure) => ({
                ...failure,
                updatedAt: failure.updatedAt.toISOString(),
              })),
            })
          },
        },
        ANY: notFound,
      }),
  },
})
