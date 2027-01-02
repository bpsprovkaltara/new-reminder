import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { inviteUser } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { parseBody, text } from '#/server/body'

const inviteBody = z.object({
  botId: text.optional(),
})

export const Route = createFileRoute('/api/v1/users/$phone/activation-invite')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ request, params, context: { admin } }) => {
            const body = await parseBody(request, inviteBody)
            return jsonResponse({
              ok: true,
              queued: true,
              phone: await inviteUser(params.phone, admin.adminId, body.botId),
            })
          },
        },
        ANY: notFound,
      }),
  },
})
