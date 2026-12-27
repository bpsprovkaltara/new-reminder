import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getCurrentDate } from '@new-reminder/domain/config/time'
import * as db from '@new-reminder/domain/db/database'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'

const completions = z.object({
  date: z.string(),
  sent: z.number(),
  completed: z.number(),
  completionRate: z.number().nullable(),
  byReminder: z.array(
    z.object({ reminderId: z.string(), title: z.string(), completions: z.number() }),
  ),
})

export const Route = createFileRoute('/api/v1/analytics/completions')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async () => {
            const date = getCurrentDate()
            const [{ completionSummary }, deliveries] = await Promise.all([
              db.getUserStatsForDate(date),
              db.countDeliveriesByDateStatus(date),
            ])
            const sent = deliveries.find(({ status }) => status === 'SENT')?.count ?? 0
            const completed = completionSummary.reduce((total, { count }) => total + count, 0)
            return filteredJson(completions, {
              date,
              sent,
              completed,
              completionRate: sent > 0 ? completed / sent : null,
              byReminder: completionSummary.map(({ reminderId, title, count }) => ({
                reminderId,
                title,
                completions: count,
              })),
            })
          },
        },
        ANY: notFound,
      }),
  },
})
