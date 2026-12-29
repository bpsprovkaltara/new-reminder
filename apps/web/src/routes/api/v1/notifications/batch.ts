import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { createNotificationBatch } from '@new-reminder/domain/services/notification-intake.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody } from '#/server/body'
import { notificationFields } from '#/server/notification-fields'

const notificationBatch = notificationFields
  .pick({ topic: true, priority: true, callbackUrl: true, sensitive: true })
  .extend({ items: z.array(notificationFields).optional() })

export const Route = createFileRoute('/api/v1/notifications/batch')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.write],
          handler: async ({ request, context: { auth } }) => {
            const body = await parseBody(request, notificationBatch)
            return jsonResponse({ ok: true, ...(await createNotificationBatch(body, auth)) })
          },
        },
        ANY: notFound,
      }),
  },
})
