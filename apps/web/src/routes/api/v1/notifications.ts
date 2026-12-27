import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import {
  createNotification,
  listNotifications,
} from '@new-reminder/domain/services/notification-intake.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody } from '#/server/body'
import { notificationFields } from '#/server/notification-fields'
import { queryOf, rowLimit } from '#/server/query'
import { filteredJson } from '#/server/response'
import { notification } from '#/server/response-schemas'

const notificationPage = z.object({ items: z.array(notification), nextCursor: z.string().nullable() })

export const Route = createFileRoute('/api/v1/notifications')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ request, context: { auth } }) => {
            const { phone, status, take, cursor } = queryOf(request)
            const page = await listNotifications({ phone, status, take: rowLimit(take, 50, 200), cursor }, auth)
            return filteredJson(notificationPage, page)
          },
        },
        POST: {
          middleware: [access.write],
          handler: async ({ request, context: { auth } }) => {
            const body = await parseBody(request, notificationFields)
            const accepted = await createNotification(body, auth)
            // `deduplicated` is present only when true.
            return jsonResponse({ ok: true, ...accepted, deduplicated: accepted.deduplicated || undefined })
          },
        },
        ANY: notFound,
      }),
  },
})
