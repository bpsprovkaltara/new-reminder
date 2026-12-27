import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getOverview } from '@new-reminder/domain/services/overview.service'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const overview = z.object({
  date: z.string(),
  stats: z.object({
    totalUsers: z.number(),
    activeUsers: z.number(),
    onLeaveToday: z.number(),
    completionSummary: z.array(
      z.object({ reminderId: z.string(), title: z.string(), count: z.number() }),
    ),
  }),
  activeReminders: z.array(
    z.object({ id: z.string(), title: z.string(), time: z.string(), target: z.string() }),
  ),
  inactiveReminderCount: z.number(),
  totalReminders: z.number(),
  deliveryCounts: z.record(z.string(), z.number()),
  recentFailures: z.array(
    z.object({
      id: z.string(),
      phone: z.string(),
      date: z.string(),
      reminderId: z.string(),
      status: z.string(),
      lastError: z.string().nullable(),
      skipReason: z.string().nullable(),
      updatedAt: z.string(),
    }),
  ),
  blastStats: z.record(z.string(), z.number()),
  ops: z.object({
    reachoutBlockedCount: z.number(),
    reachoutRestrictedToday: z.number(),
    outboundQueueDepth: z.number(),
    queueRead: z.enum(['ok', 'unknown']),
    queueCounts: z.object({
      waiting: z.number(),
      active: z.number(),
      delayed: z.number(),
      failed: z.number(),
    }),
  }),
})

export const Route = createFileRoute('/api/v1/overview')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => filteredJson(overview, await getOverview()),
        },
        ANY: notFound,
      }),
  },
})
