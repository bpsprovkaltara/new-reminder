import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { getNotification } from '@new-reminder/domain/services/notification-intake.service'
import { access, notFound } from '#/server/access'
import { filteredJson } from '#/server/response'
import { notification } from '#/server/response-schemas'

const notificationDetail = z.object({ notification })

export const Route = createFileRoute('/api/v1/notifications/$id')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        GET: {
          middleware: [access.read],
          handler: async ({ params, context: { auth } }) =>
            filteredJson(notificationDetail, { notification: await getNotification(params.id, auth) }),
        },
        ANY: notFound,
      }),
  },
})
