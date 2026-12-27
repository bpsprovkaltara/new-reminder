import { createFileRoute } from '@tanstack/react-router'
import { updateApiKey } from '@new-reminder/domain/services/api-key.service'
import { jsonResponse } from '@new-reminder/domain/web/http'
import { access, notFound } from '#/server/access'
import { apiKeyFields } from '#/server/api-key-fields'
import { parseBody } from '#/server/body'

export const Route = createFileRoute('/api/v1/api-keys/$id')({
  server: {
    handlers: ({ createHandlers }) =>
      createHandlers({
        PATCH: {
          middleware: [access.adminWrite],
          handler: async ({ request, params, context: { admin } }) => {
            const body = await parseBody(request, apiKeyFields)
            return jsonResponse({ ok: true, key: await updateApiKey(params.id, body, admin.adminId) })
          },
        },
        ANY: notFound,
      }),
  },
})
