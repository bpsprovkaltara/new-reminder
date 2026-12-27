import { createFileRoute } from '@tanstack/react-router'
import { removeParticipant } from '@new-reminder/domain/services/reminder-definition.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/reminders/$id/participants/$phone')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        DELETE: {
          middleware: [access.write],
          handler: async ({ params, context: { auth } }) => {
            await removeParticipant(params.id, params.phone, auth)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
