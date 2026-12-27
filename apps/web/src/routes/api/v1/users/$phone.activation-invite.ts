import { createFileRoute } from '@tanstack/react-router'
import { inviteUser } from '@new-reminder/domain/services/user.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/users/$phone/activation-invite')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) =>
            jsonResponse({ ok: true, queued: true, phone: await inviteUser(params.phone, admin.adminId) }),
        },
        ANY: notFound,
      }),
  },
})
