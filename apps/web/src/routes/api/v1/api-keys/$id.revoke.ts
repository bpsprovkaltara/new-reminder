import { createFileRoute } from '@tanstack/react-router'
import { revokeApiKey } from '@new-reminder/domain/services/api-key.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'

export const Route = createFileRoute('/api/v1/api-keys/$id/revoke')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        POST: {
          middleware: [access.adminWrite],
          handler: async ({ params, context: { admin } }) => {
            await revokeApiKey(params.id, admin.adminId)
            return jsonResponse({ ok: true })
          },
        },
        ANY: notFound,
      }),
  },
})
