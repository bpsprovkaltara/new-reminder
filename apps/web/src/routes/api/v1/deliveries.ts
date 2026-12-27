import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import * as db from '@new-reminder/domain/db/database'
import { mapDeliveryOut } from '@new-reminder/domain/web/mappers'
import type { DeliveryStatus } from '@new-reminder/shared'
import { access, notFound } from '#/server/access'
import { queryOf, rowLimit } from '#/server/query'
import { filteredJson } from '#/server/response'

const deliveries = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      phone: z.string(),
      date: z.string(),
      reminderId: z.string(),
      kind: z.enum(['INITIAL', 'FOLLOWUP']),
      followupSeq: z.number().nullable(),
      slotTime: z.string(),
      status: z.enum(['QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED']),
      botId: z.string().nullable(),
      botName: z.string().nullable(),
      bullJobId: z.string().nullable(),
      lastError: z.string().nullable(),
      skipReason: z.string().nullable(),
      sentAt: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
  nextCursor: z.string().nullable(),
})

export const Route = createFileRoute('/api/v1/deliveries')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request }) => {
            const { take, cursor, status, date, dateFrom, dateTo, reminderId, phone, botId } = queryOf(request)
            const { items, nextCursor } = await db.listDeliveriesPaged(
              { date, dateFrom, dateTo, reminderId, phone, botId, status: status as DeliveryStatus | undefined },
              rowLimit(take, 50, 200),
              cursor,
            )
            return filteredJson(deliveries, { items: items.map(mapDeliveryOut), nextCursor })
          },
        },
        ANY: notFound,
      }),
  },
})
